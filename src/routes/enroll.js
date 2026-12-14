'use strict';

// Device enrollment (public half).
//
//   POST /api/enroll/start   { publicKeyJwk, label } -> 201 { requestId, code, expiresAt }
//   GET  /api/enroll/status?requestId=...            -> { status, deviceId? }
//
// `requestId` is the extension-held secret; the short `code` is what the admin
// matches in the console. Both routes are rate limited.

const express = require('express');
const deviceStore = require('../core/device-store');
const metrics = require('../core/metrics');
const { createRateLimiter } = require('../core/rate-limit');
const { clientIp, userAgentOf } = require('../spine');

// Auto-enrollment means a freshly imaged room can start many installs at once,
// often behind one NAT address. The pending-request cap is the real guard; this
// limiter only stops a flood.
const startRateLimited = createRateLimiter({
  limit: 60,
  windowMs: 60_000,
  maxKeys: 10_000,
  onLimit: () => metrics.countRateLimit('enrollStart'),
});

const statusRateLimited = createRateLimiter({
  limit: 120,
  windowMs: 60_000,
  maxKeys: 10_000,
  onLimit: () => metrics.countRateLimit('enrollStatus'),
});

const router = express.Router();

router.post('/api/enroll/start', (req, res) => {
  const ip = clientIp(req);
  if (startRateLimited(ip)) {
    return res.status(429).json({ ok: false, error: 'Too many enrollment attempts. Slow down.' });
  }

  const body = req.body || {};
  const result = deviceStore.startEnrollment({
    publicKeyJwk: body.publicKeyJwk,
    label: body.label,
    userAgent: userAgentOf(req),
    ip,
  });
  if (!result.ok) {
    return res.status(400).json({ ok: false, error: result.error });
  }

  const payload = {
    ok: true,
    requestId: result.requestId,
    code: result.code,
    expiresAt: result.expiresAt,
  };
  if (result.reused) payload.reused = true;
  if (result.alreadyApproved) {
    payload.alreadyApproved = true;
    payload.deviceId = result.deviceId;
  }
  return res.status(201).json(payload);
});

router.get('/api/enroll/status', (req, res) => {
  const ip = clientIp(req);
  if (statusRateLimited(ip)) {
    return res.status(429).json({ ok: false, error: 'Too many status requests. Slow down.' });
  }

  const requestId = req.query && typeof req.query.requestId === 'string' ? req.query.requestId : '';
  if (!requestId) {
    return res.status(400).json({ ok: false, error: 'requestId is required.' });
  }

  const result = deviceStore.statusOf(requestId);
  if (!result.ok) {
    return res.status(404).json({ ok: false, error: 'Unknown enrollment request.' });
  }

  const payload = { ok: true, status: result.status };
  if (result.deviceId) payload.deviceId = result.deviceId;
  return res.json(payload);
});

module.exports = router;
