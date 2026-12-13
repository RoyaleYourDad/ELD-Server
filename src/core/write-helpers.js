'use strict';

// Shared write spine for the config server.
//
// Before this module existed, server.js had a private `touch()` and each
// additive router (employees-extra, config-extra, marks-extra) rolled its own
// store.save() call. Those local writers skipped config-history snapshots, the
// audit log and the SSE bus, so some admin writes were invisible to the spine.
//
// Everything that writes configuration now goes through ONE place:
//
//   saveWithHistory(patch, { actor, action })
//       store.save + config-history snapshot. Used by server.js's legacy
//       touch(patch, actor) so its signature and return value stay identical.
//
//   writeConfig(req, { action, target, summary, section, outcome }, patch)
//       saveWithHistory + audit entry + `config.changed` SSE event. Used by
//       every route that owns a real config write.
//
//   audit(req, entry)
//       Audit-only helper for admin actions that do not touch config (logout,
//       registry prefer/delete, marks pruning, ...).
//
// `auditActor(req)` is exported here and is the ONLY actor implementation:
// a valid session token (cookie or x-admin-token header) -> `session:<8 chars>`,
// otherwise `anonymous`. The legacy, unenforced x-admin-key header is NEVER
// trusted as an identity.

const store = require('./store');
const configHistory = require('./config-history');
const auditStore = require('./audit-store');
const bus = require('./events');
const adminStore = require('./admin-store');

const ADMIN_COOKIE = 'admin_token';

// ---------------------------------------------------------------- request meta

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

// The valid session token on this request, if any (cookie or header). Does not
// authenticate; callers that need auth already ran isValidToken.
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

// Audit identity: a LIVE session's short id, or 'anonymous'. Never includes the
// full token and never derives an actor from the legacy x-admin-key header.
// Uses the read-only token check: resolving an actor for an audit entry must
// not itself touch lastSeenAt / rewrite admin.json.
function auditActor(req) {
  const token = adminTokenOf(req);
  if (token && adminStore.isKnownToken(token)) return `session:${adminStore.shortId(token)}`;
  return 'anonymous';
}

// ---------------------------------------------------------------- audit helper

/** Fire-and-forget audit entry. Never throws. */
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

// ---------------------------------------------------------------- config writes

/**
 * Save a config patch and record a revision snapshot.
 *
 * `actor` is optional so server.js's legacy one-arg touch() keeps working; the
 * history row falls back to 'anonymous'. Returns the saved config (identical
 * shape to store.save()).
 */
function saveWithHistory(patch, { actor = null, action = 'save' } = {}) {
  const saved = store.save({ ...store.get(), ...patch });
  try {
    configHistory.snapshot(saved, { actor: actor || 'anonymous', action });
  } catch {
    // History is best-effort; the write itself already succeeded.
  }
  return saved;
}

/**
 * Full config write: save + snapshot + audit + `config.changed` event.
 * Returns the saved config.
 */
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
    // Publishing must never break the write it describes.
  }
  return saved;
}

/**
 * Dependency-injected writer factory, for callers/tests that want to supply
 * their own store/history/audit/bus. Production uses writeConfig above.
 */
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
