'use strict';

// Device-reported portal identity.
//
//   POST /api/device/identity   { portal, email, name? }
//
// An approved device tells the server which portal account is signed in on
// that machine right now ('rtelogs' or 'zms'). A PC is never bound to an
// employee: this report IS the actor attribution, so the console can show
// "this hour this person was on this PC and did this". The extension sends it
// on identity change and as an hourly heartbeat; the email is read from the
// portal page itself, so it is identity-by-page, not a credential — the device
// signature is what authenticates the request.

const express = require('express');
const deviceStore = require('../core/device-store');
const activity = require('../core/device-activity');
const metrics = require('../core/metrics');
const { createRateLimiter } = require('../core/rate-limit');
const { requireDevice, jsonBody } = require('../middleware/device-auth');
const { clientIp } = require('../spine');

const identityRateLimited = createRateLimiter({
  limit: 30,
  windowMs: 60_000,
  maxKeys: 10_000,
  onLimit: () => metrics.countRateLimit('deviceIdentity'),
});

const router = express.Router();

router.post('/api/device/identity', requireDevice, ...jsonBody('16kb'), (req, res) => {
  const ip = clientIp(req);
  if (identityRateLimited(ip)) {
    return res.status(429).json({ ok: false, error: 'Too many identity reports. Slow down.' });
  }

  const body = req.body || {};
  const portal = typeof body.portal === 'string' ? body.portal.trim().toLowerCase() : '';
  if (portal !== 'rtelogs' && portal !== 'zms') {
    return res.status(400).json({ ok: false, error: 'portal must be "rtelogs" or "zms".' });
  }
  const email = typeof body.email === 'string' ? body.email.trim().toLowerCase() : '';
  if (!email || email.length > 254 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
    return res.status(400).json({ ok: false, error: 'A valid portal account email is required.' });
  }
  const name =
    typeof body.name === 'string' && body.name.trim() ? body.name.trim().slice(0, 120) : null;

  const result = deviceStore.recordIdentity(req.device.deviceId, { portal, email, name, ip });
  if (!result.ok) {
    return res.status(400).json({ ok: false, error: `Invalid identity report (${result.code}).` });
  }

  activity.append({
    deviceId: req.device.deviceId,
    kind: 'identity',
    portal,
    email,
    name,
  });

  return res.json({ ok: true });
});

module.exports = router;
