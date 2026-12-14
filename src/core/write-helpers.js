'use strict';


const store = require('./store');
const configHistory = require('./config-history');
const auditStore = require('./audit-store');
const bus = require('./events');
const adminStore = require('./admin-store');

const ADMIN_COOKIE = 'admin_token';


function currentAdminToken(req) {
  const cookies = (req && req.headers && req.headers.cookie) || '';
  const pair = cookies
    .split(';')
    .map((c) => c.trim())
    .find((c) => c.startsWith(ADMIN_COOKIE + '='));
  if (!pair) return null;
  try {
    return decodeURIComponent(pair.slice(ADMIN_COOKIE.length + 1));
  } catch {
    return null;
  }
}

function adminTokenOf(req) {
  if (req && req.adminToken) return req.adminToken;
  const headerToken = req && req.get && req.get('x-admin-token');
  if (headerToken) return headerToken;
  return currentAdminToken(req);
}

function clientIp(req) {
  return ((req && req.ip) || (req && req.socket && req.socket.remoteAddress) || 'unknown').slice(0, 64);
}

function userAgentOf(req) {
  const ua = req && req.get && req.get('user-agent');
  return typeof ua === 'string' ? ua.slice(0, 300) : null;
}

function auditActor(req) {
  const token = adminTokenOf(req);
  if (token && adminStore.isKnownToken(token)) return `session:${adminStore.shortId(token)}`;
  return 'anonymous';
}


function audit(req, { action, target = null, summary = null, revision = null, outcome = 'ok', actor = null } = {}) {
  auditStore.log({
    at: new Date().toISOString(),
    actor: actor || auditActor(req),
    ip: clientIp(req),
    ua: userAgentOf(req),
    action,
    target: target == null ? null : String(target),
    summary,
    revision,
    outcome,
  });
}


function saveWithHistory(patch, { actor = null, action = 'save' } = {}) {
  const saved = store.save({ ...store.get(), ...patch });
  try {
    configHistory.snapshot(saved, { actor: actor || 'anonymous', action });
  } catch {
  }
  return saved;
}

function writeConfig(req, { action, target = null, summary = null, section = null, outcome = 'ok' } = {}, patch) {
  const actor = auditActor(req);
  const saved = saveWithHistory(patch, { actor, action });
  auditStore.log({
    at: new Date().toISOString(),
    actor,
    ip: clientIp(req),
    ua: userAgentOf(req),
    action,
    target: target == null ? null : String(target),
    summary,
    revision: saved.revision,
    outcome,
  });
  try {
    bus.emit('config.changed', { revision: saved.revision, action, section, actor });
  } catch {
  }
  return saved;
}

function makeWriter({
  store: storeDep = store,
  configHistory: historyDep = configHistory,
  auditStore: auditDep = auditStore,
  bus: busDep = bus,
} = {}) {
  return function writer(req, meta = {}, patch = {}) {
    const actor = auditActor(req);
    const saved = storeDep.save({ ...storeDep.get(), ...patch });
    try {
      historyDep.snapshot(saved, { actor, action: meta.action || 'save' });
    } catch {}
    auditDep.log({
      at: new Date().toISOString(),
      actor,
      ip: clientIp(req),
      ua: userAgentOf(req),
      action: meta.action,
      target: meta.target == null ? null : String(meta.target),
      summary: meta.summary == null ? null : meta.summary,
      revision: saved.revision,
      outcome: meta.outcome || 'ok',
    });
    try {
      busDep.emit('config.changed', {
        revision: saved.revision,
        action: meta.action,
        section: meta.section == null ? null : meta.section,
        actor,
      });
    } catch {}
    return saved;
  };
}

module.exports = {
  ADMIN_COOKIE,
  currentAdminToken,
  adminTokenOf,
  clientIp,
  userAgentOf,
  auditActor,
  audit,
  saveWithHistory,
  writeConfig,
  makeWriter,
};
