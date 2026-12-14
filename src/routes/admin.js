'use strict';


const express = require('express');
const crypto = require('crypto');
const bus = require('../core/events');
const store = require('../core/store');
const deviceStore = require('../core/device-store');
const activity = require('../core/device-activity');
const { requireAdminOrDevice, jsonBody } = require('../middleware/device-auth');
const {
  ADMIN_COOKIE,
  adminStore,
  currentAdminToken,
  clientIp,
  userAgentOf,
  auditActor,
  audit,
  isAdminAuthed,
  requireServerAdminApi,
} = require('../spine');

function safeEqual(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string') return false;
  const ha = crypto.createHash('sha256').update(a).digest();
  const hb = crypto.createHash('sha256').update(b).digest();
  return crypto.timingSafeEqual(ha, hb);
}

function readLabel(raw) {
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim().slice(0, adminStore.MAX_LABEL_CHARS);
  return trimmed || null;
}

function loginMeta(req) {
  return {
    ip: clientIp(req),
    userAgent: userAgentOf(req),
    label: readLabel(req.body && req.body.label),
  };
}

function directoryHasEmail(email) {
  const employees = store.get().employees || [];
  return employees.some(
    (e) => e && (e.email === email || e.zmsEmail === email),
  );
}

function peerAddress(req) {
  return String((req.socket && req.socket.remoteAddress) || '');
}

function isLoopback(address) {
  return address === '::1' || address === '127.0.0.1' || address === '::ffff:127.0.0.1';
}

function setSessionCookie(res, token) {
  const secure = !!(res.req && res.req.secure);
  res.setHeader(
    'Set-Cookie',
    `${ADMIN_COOKIE}=${encodeURIComponent(token)}; Path=/; HttpOnly; SameSite=Strict${secure ? '; Secure' : ''}`
  );
}

const router = express.Router();

router.get('/api/admin/status', (req, res) => {
  const ip = clientIp(req);
  const corrupt = adminStore.isCorrupt();
  res.json({
    ok: true,
    hasPassword: adminStore.hasPassword(),
    corrupt: corrupt || undefined,
    error: corrupt ? adminStore.corruptError() : undefined,
    lockout: adminStore.isLockedOut(ip) ? { until: adminStore.lockoutUntilEpoch(ip) } : undefined,
  });
});

router.post('/api/admin/setup', async (req, res) => {
  const setupToken = process.env.ELD_SETUP_TOKEN;
  if (setupToken) {
    if (!req.body || !safeEqual(req.body.setupToken, setupToken)) {
      return res.status(403).json({
        ok: false,
        error: 'Setup requires the configured setup token (ELD_SETUP_TOKEN).',
      });
    }
  } else if (!adminStore.hasPassword() && !isLoopback(peerAddress(req))) {
    return res.status(403).json({
      ok: false,
      error: 'First-time setup must be done from the machine running the server (localhost), or set ELD_SETUP_TOKEN.',
    });
  }
  const password = req.body && req.body.password;
  const r = await adminStore.setPassword(password);
  if (!r.ok) return res.status(400).json({ ok: false, error: r.error });
  const v = await adminStore.verifyPassword(password, loginMeta(req));
  if (!v.ok) {
    return res.status(201).json({
      ok: true,
      loggedIn: false,
      error: v.error || 'Password set, but this browser was not signed in. Please sign in.',
    });
  }
  setSessionCookie(res, v.token);
  audit(req, { action: 'admin.setup', target: 'password', outcome: 'ok' });
  res.json({ ok: true, loggedIn: true });
});

router.post('/api/admin/login', async (req, res) => {
  const password = req.body && req.body.password;
  const v = await adminStore.verifyPassword(password, loginMeta(req));
  if (v.ok) {
    setSessionCookie(res, v.token);
    const actor = `session:${adminStore.shortId(v.token)}`;
    audit(req, { action: 'admin.login', target: actor, outcome: 'ok' });
    try { bus.emit('admin.login', { actor }); } catch {}
    return res.json({ ok: true });
  }
  if (v.locked) {
    audit(req, { action: 'admin.lockout', target: 'login', outcome: 'locked' });
    try { bus.emit('admin.lockout', { reason: 'login', retryAfter: v.retryAfter }); } catch {}
    return res.status(401).json({ ok: false, error: 'Too many attempts.', retryAfter: v.retryAfter });
  }
  if (v.error) {
    return res.status(400).json({ ok: false, error: v.error });
  }
  return res.status(401).json({
    ok: false,
    error: 'Wrong password.',
    attemptsLeft: v.attemptsLeft,
  });
});

router.post('/api/admin/extension-token', async (req, res) => {
  const password = req.body && req.body.password;
  const v = await adminStore.verifyPassword(password, loginMeta(req));
  if (v.ok) {
    const actor = `session:${adminStore.shortId(v.token)}`;
    audit(req, { action: 'admin.extension-token', target: actor, outcome: 'ok' });
    return res.json({ ok: true, token: v.token });
  }
  if (v.locked) {
    audit(req, { action: 'admin.lockout', target: 'extension-token', outcome: 'locked' });
    return res.status(401).json({ ok: false, error: 'Too many attempts.', retryAfter: v.retryAfter });
  }
  if (v.error) {
    return res.status(400).json({ ok: false, error: v.error });
  }
  return res.status(401).json({ ok: false, error: 'Wrong password.', attemptsLeft: v.attemptsLeft });
});

router.post('/api/admin/logout', (req, res) => {
  const token = currentAdminToken(req) || (req.get && req.get('x-admin-token'));
  const actor = auditActor(req);
  if (token) adminStore.dropToken(token);
  res.setHeader('Set-Cookie', `${ADMIN_COOKIE}=; Path=/; HttpOnly; SameSite=Strict; Max-Age=0`);
  res.json({ ok: true });
  audit(req, { action: 'admin.logout', target: actor, actor, outcome: 'ok' });
});

router.get('/api/admin/sessions', requireAdminOrDevice, (req, res) => {
  const sessions = adminStore.listSessions(req.adminToken);
  res.json({ ok: true, sessions, max: adminStore.MAX_TOKENS });
});

router.delete('/api/admin/sessions/:id', requireAdminOrDevice, (req, res) => {
  const r = adminStore.revokeSession(req.params.id, req.adminToken);
  if (r.ok) {
    audit(req, { action: 'admin.session-revoke', target: `session:${r.removed}`, outcome: 'ok' });
    return res.json({ ok: true, removed: r.removed });
  }
  if (r.code === 'self') {
    return res.status(409).json({ ok: false, error: 'Cannot revoke your own session. Use logout.' });
  }
  if (r.code === 'ambiguous') {
    return res.status(400).json({ ok: false, error: 'Session id prefix is ambiguous; use more characters.' });
  }
  return res.status(404).json({ ok: false, error: 'Session not found.' });
});

router.post('/api/admin/change-password', requireAdminOrDevice, ...jsonBody('64kb'), async (req, res) => {
  if (!adminStore.hasPassword()) {
    return res.status(400).json({ ok: false, error: 'No password set yet.' });
  }
  const ip = clientIp(req);
  if (adminStore.isLockedOut(ip)) {
    return res.status(401).json({ ok: false, error: 'Too many attempts.', retryAfter: adminStore.lockoutRemainingSec(ip) });
  }
  if (!isAdminAuthed(req) && !req.device) {
    return res.status(401).json({ ok: false, error: 'Not logged in.' });
  }
  const body = req.body || {};
  const r = await adminStore.changePassword(body.currentPassword, body.newPassword, loginMeta(req));
  if (r.ok) {
    setSessionCookie(res, r.token);
    audit(req, { action: 'admin.change-password', target: 'password', outcome: 'ok' });
    return res.json({ ok: true });
  }
  if (r.locked) {
    audit(req, { action: 'admin.lockout', target: 'change-password', outcome: 'locked' });
    try { bus.emit('admin.lockout', { reason: 'change-password', retryAfter: r.retryAfter }); } catch {}
    return res.status(401).json({ ok: false, error: 'Too many attempts.', retryAfter: r.retryAfter });
  }
  return res.status(400).json({
    ok: false,
    error: r.error || 'Could not change the password.',
    attemptsLeft: r.attemptsLeft,
  });
});


router.get('/api/admin/enroll/pending', requireServerAdminApi, (req, res) => {
  res.json(deviceStore.listPending());
});

router.post('/api/admin/enroll/approve', requireServerAdminApi, ...jsonBody('64kb'), (req, res) => {
  const body = req.body || {};
  const requestId = typeof body.requestId === 'string' ? body.requestId.trim() : '';
  if (!requestId) {
    return res.status(400).json({ ok: false, error: 'requestId is required.' });
  }

  const result = deviceStore.approve(requestId, { label: body.label });
  if (!result.ok) {
    if (result.code === 'NOT_FOUND') {
      return res.status(404).json({ ok: false, error: 'Enrollment request not found.' });
    }
    if (result.code === 'EXPIRED') {
      return res.status(410).json({ ok: false, error: 'Enrollment request expired.' });
    }
    if (result.code === 'ALREADY_APPROVED') {
      return res.status(409).json({ ok: false, error: 'Enrollment request is already approved.', deviceId: result.deviceId });
    }
    return res.status(409).json({ ok: false, error: 'Enrollment request cannot be approved.' });
  }

  audit(req, { action: 'device.approve', target: result.deviceId });
  res.json({ deviceId: result.deviceId, code: result.code });
});

router.post('/api/admin/enroll/approve-bulk', requireServerAdminApi, ...jsonBody('256kb'), (req, res) => {
  const raw = req.body && Array.isArray(req.body.requestIds) ? req.body.requestIds : null;
  if (!raw) {
    return res.status(400).json({ ok: false, error: 'requestIds must be an array.' });
  }

  const ids = [...new Set(
    raw
      .filter((value) => typeof value === 'string' && value.trim())
      .map((value) => value.trim())
  )].slice(0, 500);
  if (!ids.length) {
    return res.status(400).json({ ok: false, error: 'requestIds is empty.' });
  }

  const approved = [];
  const failed = [];
  for (const requestId of ids) {
    const result = deviceStore.approve(requestId, {});
    if (!result.ok) {
      failed.push({ requestId, code: result.code || 'ERROR' });
      continue;
    }
    approved.push({ requestId, deviceId: result.deviceId });
    audit(req, { action: 'device.approve', target: result.deviceId });
  }

  res.json({ ok: true, approved, failed });
});

router.post('/api/admin/enroll/deny', requireServerAdminApi, ...jsonBody('64kb'), (req, res) => {
  const body = req.body || {};
  const requestId = typeof body.requestId === 'string' ? body.requestId.trim() : '';
  if (!requestId) {
    return res.status(400).json({ ok: false, error: 'requestId is required.' });
  }
  const result = deviceStore.deny(requestId);
  if (!result.ok) {
    if (result.code === 'NOT_FOUND') {
      return res.status(404).json({ ok: false, error: 'Enrollment request not found.' });
    }
    return res.status(409).json({ ok: false, error: 'Enrollment request cannot be denied.' });
  }
  audit(req, { action: 'device.deny', target: requestId });
  res.json({ ok: true });
});

router.get('/api/admin/devices', requireServerAdminApi, (req, res) => {
  res.json(deviceStore.listDevices());
});

router.get('/api/admin/devices/:deviceId/activity', requireServerAdminApi, (req, res) => {
  const deviceId = typeof req.params.deviceId === 'string' ? req.params.deviceId.trim() : '';
  const device = deviceStore.getDevice(deviceId);
  if (!device || device.revokedAt) {
    return res.status(404).json({ ok: false, error: 'Device not found or revoked.' });
  }
  const limitRaw = Number.parseInt(req.query.limit, 10);
  const limit = Number.isFinite(limitRaw) ? Math.min(Math.max(limitRaw, 1), 1000) : 400;
  res.json({ ok: true, entries: activity.forDevice(deviceId, { limit }) });
});

router.post('/api/admin/devices/revoke', requireServerAdminApi, ...jsonBody('64kb'), (req, res) => {
  const body = req.body || {};
  const deviceId = typeof body.deviceId === 'string' ? body.deviceId.trim() : '';
  if (!deviceId) {
    return res.status(400).json({ ok: false, error: 'deviceId is required.' });
  }
  const result = deviceStore.revoke(deviceId);
  if (!result.ok) {
    return res.status(404).json({ ok: false, error: 'Device not found.' });
  }
  audit(req, { action: 'device.revoke', target: deviceId });
  res.json({ ok: true });
});

router.get('/api/admin/verify', (req, res) => {
  if (!isAdminAuthed(req)) return res.status(401).json({ ok: false, error: 'Not logged in.' });
  res.json({ ok: true });
});

module.exports = router;
