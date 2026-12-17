'use strict';


const crypto = require('crypto');
const express = require('express');
const bus = require('../core/events');
const registry = require('../core/registry-store');
const deviceStore = require('../core/device-store');
const activity = require('../core/device-activity');
const crawler = require('../core/index-crawler');
const store = require('../core/store');
const metrics = require('../core/metrics');
const { createRateLimiter } = require('../core/rate-limit');
const { requireDevice, jsonBody } = require('../middleware/device-auth');
const { audit, requireServerAdminApi } = require('../spine');

function secretMatches(req) {
  const expected = process.env.ELD_HANDOFF_SECRET;
  if (!expected) return true;
  const supplied = req.get('x-handoff-secret');
  if (typeof supplied !== 'string' || supplied.length === 0) return false;
  const a = Buffer.from(supplied, 'utf8');
  const b = Buffer.from(String(expected), 'utf8');
  if (a.length !== b.length) return false;
  try {
    return crypto.timingSafeEqual(a, b);
  } catch {
    return false;
  }
}

function isConfiguredEmployee(email) {
  const config = store.get();
  const employees = config && Array.isArray(config.employees) ? config.employees : [];
  const target = String(email).toLowerCase();
  return employees.some(
    (e) =>
      e &&
      ((typeof e.email === 'string' && e.email.toLowerCase() === target) ||
        (typeof e.zmsEmail === 'string' && e.zmsEmail.toLowerCase() === target)),
  );
}

async function probeToken(token) {
  if (String(process.env.ELD_HANDOFF_TRUST || '') === '1') return { ok: true };
  try {
    const res = await fetch(
      `${crawler.API_BASE}/api/dashboards/v3/getcompanies?isActive=true`,
      {
        headers: crawler.authHeaders(token, null),
        signal: AbortSignal.timeout(10_000),
      },
    );
    if (res.status >= 200 && res.status < 300) return { ok: true };
    return { rejected: true };
  } catch {
    return { networkError: true };
  }
}

const handoffRateLimited = createRateLimiter({
  limit: 30,
  windowMs: 60_000,
  maxKeys: 10_000,
  onLimit: () => metrics.countRateLimit('handoff'),
});

// Page loads and short-lived service-worker restarts used to re-handoff the
// same token every minute. Collapse identical repeats per device and stop
// re-probing Rtelogs when the saved token was already verified recently.
// Slightly below the 10-minute extension handoff alarm so normal ticks are
// accepted even with small timer jitter.
const HANDOFF_DEDUPE_MS = 9 * 60 * 1000;
const TOKEN_REPROBE_MS = 24 * 60 * 60 * 1000;

let firstTokenSeen = registry.hasAnyToken();

const router = express.Router();

router.post('/api/registry/handoff', requireDevice, ...jsonBody('64kb'), async (req, res) => {
  if (!secretMatches(req)) {
    return res.status(403).json({ ok: false, error: 'Forbidden.' });
  }
  const ip = req.ip || (req.socket && req.socket.remoteAddress) || 'unknown';
  if (handoffRateLimited(ip)) {
    return res.status(429).json({ ok: false, error: 'Too many handoff requests. Slow down.' });
  }
  const body = req.body || {};
  const email = typeof body.email === 'string' ? body.email.trim().toLowerCase() : '';
  const token = typeof body.token === 'string' ? body.token.trim() : '';
  const host = typeof body.host === 'string' ? body.host.trim() : '';

  if (!registry.EMAIL_RE.test(email) || email.length > 254) {
    return res.status(400).json({ ok: false, error: 'Invalid email.' });
  }
  if (token.length < 16 || token.length > 512) {
    return res.status(400).json({ ok: false, error: 'Invalid token length.' });
  }
  if (host.length > 100) {
    return res.status(400).json({ ok: false, error: 'Host too long.' });
  }

  if (!isConfiguredEmployee(email)) {
    return res.status(404).json({ ok: false, error: 'Unknown employee email.' });
  }

  const deviceRecord = req.device ? deviceStore.getDevice(req.device.deviceId) : null;
  const reported = deviceRecord && deviceRecord.identities && deviceRecord.identities.rtelogs;
  if (reported && String(reported.email || '').trim().toLowerCase() !== email) {
    return res.status(403).json({
      ok: false,
      code: 'IDENTITY_MISMATCH',
      error: `This device last reported ${reported.email} for Rtelogs; refusing a handoff for ${email}.`,
    });
  }

  const now = Date.now();
  const existingEntry = registry.get(email);
  const sameToken = !!(existingEntry && existingEntry.token === token);
  const tokenFresh = sameToken && !existingEntry.staleAt;
  const tokenAtMs = Date.parse((existingEntry && existingEntry.updatedAt) || '') || 0;
  const reportedAtMs = Date.parse((reported && reported.at) || '') || 0;
  const duplicate =
    tokenFresh &&
    now - tokenAtMs < HANDOFF_DEDUPE_MS &&
    now - reportedAtMs < HANDOFF_DEDUPE_MS;
  if (duplicate) {
    return res.json({ ok: true, deduped: true });
  }

  const needProbe = !(tokenFresh && now - tokenAtMs < TOKEN_REPROBE_MS);
  if (needProbe) {
    const probe = await probeToken(token);
    if (probe.networkError) {
      return res.status(502).json({ ok: false, error: 'Token verification unavailable.' });
    }
    if (!probe.ok) {
      return res.status(400).json({ ok: false, error: 'token rejected' });
    }
  }

  const hadToken = registry.hasAnyToken();

  registry.upsert({ email, token, host });
  if (req.device) {
    deviceStore.recordIdentity(req.device.deviceId, { portal: 'rtelogs', email });
  }
  res.json({ ok: true });

  try {
    bus.emit('registry.handoff', { email, host, firstEver: !hadToken });
  } catch {}
  audit(req, { action: 'registry.handoff', target: email });
  if (req.device) {
    activity.append({
      deviceId: req.device.deviceId,
      kind: 'handoff',
      portal: 'rtelogs',
      email,
      detail: { host: host || null },
    });
  }

  const gapClosed = !hadToken || firstTokenSeen === false;
  if (gapClosed) {
    firstTokenSeen = true;
    try {
      console.log('[server] registry gained its first token - kicking an index build');
      crawler.build();
    } catch {}
  }
});

router.get('/api/registry/list', requireServerAdminApi, (req, res) => {
  res.json({ ok: true, tokens: registry.list(), preferredEmail: registry.preferredEmail() });
});

router.post('/api/registry/prefer', requireServerAdminApi, ...jsonBody('64kb'), (req, res) => {
  const email = req.body ? req.body.email : undefined;
  if (email != null && typeof email !== 'string') {
    return res.status(400).json({ ok: false, error: 'email must be a string or null.' });
  }
  const r = registry.prefer(email === undefined || email === '' ? null : email);
  if (!r.ok) {
    audit(req, { action: 'registry.prefer', target: email, outcome: 'rejected' });
    return res.status(400).json({ ok: false, error: r.error });
  }
  if (r.preferredEmail) crawler.build();
  res.json({ ok: true, preferredEmail: r.preferredEmail });
  audit(req, {
    action: 'registry.prefer',
    target: r.preferredEmail == null ? null : r.preferredEmail,
    summary: { preferredEmail: r.preferredEmail },
  });
});

router.delete('/api/registry/:email', requireServerAdminApi, (req, res) => {
  const r = registry.removeEmail(req.params.email);
  if (!r.ok) {
    audit(req, { action: 'registry.delete', target: req.params.email, outcome: 'not_found' });
    return res.status(404).json({ ok: false, error: r.error });
  }
  res.json({ ok: true, removed: r.removed });
  audit(req, { action: 'registry.delete', target: req.params.email, summary: { removed: r.removed } });
});

module.exports = router;
