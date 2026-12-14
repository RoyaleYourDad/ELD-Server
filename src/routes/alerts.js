'use strict';

// Trucks Guard alerts. Previously split between server.js (write + read) and
// routes/alerts-extra.js (ack + stats); one router now owns the surface.
//
//   POST /api/trucks-guard/alerts          extension only (Origin allowlist)
//   GET  /api/trucks-guard/alerts          admin
//   POST /api/trucks-guard/alerts/:id/ack  admin
//   GET  /api/trucks-guard/stats           admin
//
// The write route is unauthenticated but Origin-gated: missing/empty Origin is
// allowed (non-browser clients), as are the listed ELD dashboard hosts and
// callers presenting `x-eld-client: trucks-guard` (plus `x-alert-secret` when
// ELD_ALERT_SECRET is set); anything else gets 403. It touches disk, so it is
// rate limited. It accepts no credentials and no truck data, and never echoes
// anything back. The client IP is derived here, never trusted from the body.

const crypto = require('crypto');
const express = require('express');
const bus = require('../core/events');
const alertsStore = require('../core/alerts-store');
const deviceStore = require('../core/device-store');
const activity = require('../core/device-activity');
const metrics = require('../core/metrics');
const { requireDeviceOrLegacy, bodyVerify, bodyGuard } = require('../middleware/device-auth');
const { audit, requireServerAdminApi } = require('../spine');

// The extension's content-script POST is a CORS-simple, no-cors text/plain
// request, so it carries no custom header and cannot be preflighted: the
// Origin header (set by the browser and not forgeable from page JS) is the
// effective CSRF control. Non-browser clients send no Origin. A page on any
// other origin is refused. Browser callers that *can* preflight may instead
// present the x-eld-client header (plus x-alert-secret if ELD_ALERT_SECRET is
// set); that header path is why the secret stays optional.
const TG_CLIENT_HEADER = 'x-eld-client';
const TG_CLIENT_VALUE = 'trucks-guard';
const TG_ALERT_SECRET = process.env.ELD_ALERT_SECRET || '';
const TG_ALLOWED_ORIGIN_HOSTS = new Set([
  'dash.rtelogs.com',
  'dash.eld-portal.com',
  'app.rtelogs.com',
  'fortex-de3.us',
  'beta.fortex-de3.us',
  'beta.zmseld.com',
]);

function tgSecretMatches(given) {
  if (!TG_ALERT_SECRET) return true;
  if (typeof given !== 'string' || !given) return false;
  const a = Buffer.from(given);
  const b = Buffer.from(TG_ALERT_SECRET);
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

function tgOriginAllowed(origin) {
  if (typeof origin !== 'string' || !origin.trim()) return true; // curl/CLI
  try {
    const host = new URL(origin).hostname.toLowerCase();
    return TG_ALLOWED_ORIGIN_HOSTS.has(host);
  } catch {
    return false;
  }
}

function tgClientAllowed(req) {
  if (tgOriginAllowed(req.get('origin'))) return true;
  if (req.get(TG_CLIENT_HEADER) !== TG_CLIENT_VALUE) return false;
  return tgSecretMatches(req.get('x-alert-secret'));
}

// Persistence, rotation, ids, acks and the shared 20/min/IP limiter all live in
// alerts-store.js. Metrics are counted here by watching the store's limiter.
function alertRateLimited(ip) {
  const limited = alertsStore.alertRateLimited(ip);
  if (limited) metrics.countRateLimit('trucksGuardAlerts');
  return limited;
}

function tgString(value, max) {
  return typeof value === 'string' ? value.trim().slice(0, max) : null;
}

// Accept both application/json (tests/admin scripts) and text/plain (the
// extension's CORS-simple fire-and-forget POST, which must not preflight).
// The verify hook binds the device signature to the exact bytes received.
const tgBodyParser = [
  express.json({ limit: '16kb', verify: bodyVerify }),
  express.text({ type: 'text/plain', limit: '16kb', verify: bodyVerify }),
  bodyGuard,
];

const router = express.Router();

router.post('/api/trucks-guard/alerts', requireDeviceOrLegacy, tgBodyParser, (req, res) => {
  if (!tgClientAllowed(req)) {
    return res.status(403).json({ ok: false, error: 'Forbidden.' });
  }

  const ip = req.ip || (req.socket && req.socket.remoteAddress) || 'unknown';
  if (alertRateLimited(ip)) {
    return res.status(429).json({ ok: false, error: 'Too many alerts. Slow down.' });
  }

  let body = req.body;
  if (typeof body === 'string') {
    try {
      body = JSON.parse(body);
    } catch {
      return res.status(400).json({ ok: false, error: 'Invalid JSON body.' });
    }
  }
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    return res.status(400).json({ ok: false, error: 'Body must be a JSON object.' });
  }

  const email = tgString(body.email, 254);
  const host = tgString(body.host, 100);
  const route = tgString(body.route, 2048);
  const company = tgString(body.company, 64);
  const reason = tgString(body.reason, 64);
  const timestamp = tgString(body.timestamp, 40);

  if (email === null || host === null || route === null || company === null || reason === null) {
    return res.status(400).json({ ok: false, error: 'email, host, route, company and reason must be strings.' });
  }
  if (!reason) {
    return res.status(400).json({ ok: false, error: 'reason is required.' });
  }

  try {
    alertsStore.appendAlert({ email, host, route, company, reason, clientTimestamp: timestamp, ip });
  } catch (err) {
    console.error(`[server] trucks-guard alert write failed: ${err.message}`);
    return res.status(500).json({ ok: false, error: 'Could not record alert.' });
  }

  // Never echo anything back.
  res.json({ ok: true });
  audit(req, { action: 'guard.alert', target: company || email || 'trucks-guard', summary: { reason } });
  if (req.device) {
    // The alert carries the portal account that was signed in when the guarded
    // action was attempted: fold it into the device's identity timeline too.
    deviceStore.recordIdentity(req.device.deviceId, { portal: 'rtelogs', email, ip });
    activity.append({
      deviceId: req.device.deviceId,
      kind: 'alert',
      portal: 'rtelogs',
      email,
      detail: { reason, company: company || null },
    });
  }
  try {
    bus.emit('guard.alert', { email, reason, company });
  } catch {}
});

router.get('/api/trucks-guard/alerts', requireServerAdminApi, (req, res) => {
  // Rotation-aware read (live file + `.1`), newest first. Optional
  // limit/offset (limit default 200, max 1000), clamped so an out-of-range
  // value never turns a previously-successful read into an error.
  const q = req.query || {};
  const rawLimit = Number(q.limit);
  const limit = Number.isFinite(rawLimit) && rawLimit > 0
    ? Math.min(1000, Math.floor(rawLimit))
    : alertsStore.GET_LIMIT;
  const rawOffset = Number(q.offset);
  const offset = Number.isFinite(rawOffset) && rawOffset > 0 ? Math.floor(rawOffset) : 0;
  const page = alertsStore.readAlertsPage({ limit, offset });
  res.json({ ok: true, count: page.alerts.length, alerts: page.alerts, total: page.total, offset: page.offset });
});

router.post('/api/trucks-guard/alerts/:id/ack', requireServerAdminApi, (req, res) => {
  const r = alertsStore.ack(req.params.id, { by: `admin:${req.ip || 'unknown'}` });
  if (!r) return res.status(404).json({ ok: false, error: 'Unknown alert id.' });
  res.json({ ok: true, id: r.id, ackedAt: r.ackedAt });
});

router.get('/api/trucks-guard/stats', requireServerAdminApi, (req, res) => {
  res.json(alertsStore.stats());
});

module.exports = router;
