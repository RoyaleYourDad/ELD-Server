'use strict';

// Rtelogs token registry: the extension hands off its bearer token, and admins
// pick which account the driver-index crawler uses.
//
//   POST   /api/registry/handoff        OPEN - no auth, no passwords
//   GET    /api/registry/list           admin
//   POST   /api/registry/prefer         admin
//   DELETE /api/registry/:email         admin
//
// The handoff route is unauthenticated and writes to disk, so it is rate
// limited. It never echoes the token back.

const crypto = require('crypto');
const express = require('express');
const bus = require('../core/events');
const registry = require('../core/registry-store');
const activity = require('../core/device-activity');
const crawler = require('../core/index-crawler');
const store = require('../core/store');
const metrics = require('../core/metrics');
const { createRateLimiter } = require('../core/rate-limit');
const { requireDevice, jsonBody } = require('../middleware/device-auth');
const { audit, requireServerAdminApi } = require('../spine');

// Constant-time check of the optional deployment-wide handoff secret. When
// ELD_HANDOFF_SECRET is unset the route keeps its legacy open behaviour.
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

// A handoff is only allowed for an employee already configured on this server.
// The token proves the account is live; the config row proves it is ours.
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

// One live probe against Rtelogs before the token is written. A token that
// cannot be proven here never reaches the registry.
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

// 30 requests / minute / IP is far above what any real install needs (one POST
// per SW wake, ~2/hour) and far below disk-stress levels.
const handoffRateLimited = createRateLimiter({
  limit: 30,
  windowMs: 60_000,
  maxKeys: 10_000,
  onLimit: () => metrics.countRateLimit('handoff'),
});

// Seeded from the persisted registry: a restart with tokens already present
// must NOT look like the empty -> non-empty transition (no spurious kick).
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

  // Only emails that exist on this server's employee list may create a bucket;
  // anything else is a 404 so junk buckets cannot be seeded.
  if (!isConfiguredEmployee(email)) {
    return res.status(404).json({ ok: false, error: 'Unknown employee email.' });
  }

  // Prove the token before it can touch disk. Nothing is stored on failure.
  const probe = await probeToken(token);
  if (probe.networkError) {
    return res.status(502).json({ ok: false, error: 'Token verification unavailable.' });
  }
  if (!probe.ok) {
    return res.status(400).json({ ok: false, error: 'token rejected' });
  }

  // FIRST-TOKEN KICK: when the registry transitions empty -> non-empty, kick an
  // immediate index build so the very first login produces a usable index
  // within seconds instead of waiting up to 6 h for the next tick.
  const hadToken = registry.hasAnyToken();

  // Upsert per email (newest updatedAt wins); the store caps buckets at 100.
  registry.upsert({ email, token, host });
  // Never echo the token back.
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
  // Picking a specific account changes which token the crawler should use -
  // kick a build so the switch takes effect now instead of at the next tick.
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
