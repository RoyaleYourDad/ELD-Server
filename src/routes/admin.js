'use strict';


const express = require('express');
const bus = require('../core/events');
const store = require('../core/store');
const { jsonBody } = require('../middleware/access');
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

function setSessionCookie(res, token) {
  const req = res.req;
  const secure = !!(req && (req.secure && (Boolean(process.env.ELD_TRUST_PROXY) || req.socket && req.socket.encrypted)));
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
  const password = req.body && req.body.password;
  const r = await adminStore.setPassword(password);
  if (!r.ok) return res.status(r.conflict ? 409 : 400).json({ ok: false, error: r.error });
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

router.get('/api/admin/sessions', requireServerAdminApi, (req, res) => {
  const sessions = adminStore.listSessions(req.adminToken);
  res.json({ ok: true, sessions, max: adminStore.MAX_TOKENS });
});

router.delete('/api/admin/sessions/:id', requireServerAdminApi, (req, res) => {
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

router.post('/api/admin/change-password', requireServerAdminApi, ...jsonBody('64kb'), async (req, res) => {
  if (!adminStore.hasPassword()) {
    return res.status(400).json({ ok: false, error: 'No password set yet.' });
  }
  const ip = clientIp(req);
  if (adminStore.isLockedOut(ip)) {
    return res.status(401).json({ ok: false, error: 'Too many attempts.', retryAfter: adminStore.lockoutRemainingSec(ip) });
  }
  if (!isAdminAuthed(req)) {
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


router.get('/api/admin/verify', (req, res) => {
  if (!isAdminAuthed(req)) return res.status(401).json({ ok: false, error: 'Not logged in.' });
  res.json({ ok: true });
});

module.exports = router;
