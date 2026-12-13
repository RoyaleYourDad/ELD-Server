'use strict';

// The write spine: authentication, actor resolution, audit framing and the
// two shapes of config write. Everything the routers need to guard a route or
// record what happened lives here, so no router has to receive these as
// injected arguments any more.

const adminStore = require('./core/admin-store');
const writeHelpers = require('./core/write-helpers');
const bus = require('./core/events');

const { ADMIN_COOKIE, currentAdminToken, adminTokenOf, clientIp, userAgentOf, auditActor } = writeHelpers;

/** Fire-and-forget audit entry. Never throws. */
const audit = writeHelpers.audit;

function isAdminAuthed(req) {
  // Cookie session OR x-admin-token header (extension admin page).
  const meta = { ip: clientIp(req), userAgent: userAgentOf(req) };
  const headerToken = req.get && req.get('x-admin-token');
  if (headerToken && adminStore.isValidToken(headerToken, meta)) {
    req.adminToken = headerToken;
    return true;
  }
  const token = currentAdminToken(req);
  if (token && adminStore.isValidToken(token, meta)) {
    req.adminToken = token;
    return true;
  }
  return false;
}

// Write-API gate. Reads stay open so the extension keeps working with no login.
// Used as real middleware: `router.put(path, requireServerAdminApi, handler)`.
function requireServerAdminApi(req, res, next) {
  if (!adminStore.hasPassword()) {
    res.status(503).json({ ok: false, error: 'No admin password set. Call POST /api/admin/setup first.' });
    return;
  }
  if (!isAdminAuthed(req)) {
    res.status(401).json({ ok: false, error: 'Admin authentication required.' });
    return;
  }
  next();
}

// Save a config patch through the shared writer (store + history snapshot).
// Also publishes `config.changed`, so the manager/template/employee routes that
// use touch() are visible to the admin console's live stream. (These routes
// used to bypass writeConfig, so their writes never reached SSE clients.)
function touch(patch, actor = null) {
  const saved = writeHelpers.saveWithHistory(patch, { actor, action: 'save' });
  try {
    bus.emit('config.changed', { revision: saved.revision, action: 'save', section: 'config', actor });
  } catch {
    // Publishing must never break the write it describes.
  }
  return saved;
}

function countsOf(c) {
  return {
    employees: c.employees.length,
    managers: c.managers.length,
    templates: c.templates.templates.length,
    buttons: c.templates.dropdownButtons.length,
  };
}

// Cheap before/after diff for config writes: counts only, never payloads.
function diffCounts(before, after) {
  const a = before || {};
  const b = after || {};
  return {
    added: {
      employees: Math.max(0, b.employees - a.employees),
      managers: Math.max(0, b.managers - a.managers),
      templates: Math.max(0, b.templates - a.templates),
      buttons: Math.max(0, b.buttons - a.buttons),
    },
    removed: {
      employees: Math.max(0, a.employees - b.employees),
      managers: Math.max(0, a.managers - b.managers),
      templates: Math.max(0, a.templates - b.templates),
      buttons: Math.max(0, a.buttons - b.buttons),
    },
  };
}

module.exports = {
  ADMIN_COOKIE,
  adminStore,
  writeHelpers,
  currentAdminToken,
  adminTokenOf,
  clientIp,
  userAgentOf,
  auditActor,
  audit,
  isAdminAuthed,
  requireServerAdminApi,
  touch,
  countsOf,
  diffCounts,
};
