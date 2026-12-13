'use strict';

// Config lifecycle and the extension's pull surface.
//
//   GET  /api/config               OPEN - extension pulls hourly (ETag)
//   GET  /api/export               OPEN - full config snapshot
//   POST /api/import               admin
//   POST /api/reset                admin
//   GET  /api/config/history       admin
//   GET  /api/config/snapshot/:rev admin
//   POST /api/config/restore/:rev  admin
//
// The history/snapshot/restore trio used to live in routes/config-extra.js; it
// is the same resource, so it lives here.
//
// Restore goes through store.save() - the same path every other write uses - so
// the revision bumps exactly like a normal write, and the shared writer records
// the history snapshot, the audit entry and the config.changed event.

const express = require('express');
const store = require('../core/store');
const history = require('../core/config-history');
const { validateEmployee, validateManager, validateTemplatesBundle } = require('../core/validate');
const { requireDevice, requireAdminOrDevice, jsonBody } = require('../middleware/device-auth');
const { writeHelpers, auditActor, audit, requireServerAdminApi, touch, countsOf, diffCounts } = require('../spine');

const state = () => store.get();

/** Validate a full config object. Returns { ok, value?, errors }. */
function validateConfig(input) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) {
    return { ok: false, errors: ['Snapshot must be a config object.'] };
  }
  const errors = [];

  if (!Array.isArray(input.employees)) errors.push('employees must be an array.');
  if (!Array.isArray(input.managers)) errors.push('managers must be an array.');
  if (!input.templates || typeof input.templates !== 'object' || Array.isArray(input.templates)) {
    errors.push('templates must be an object.');
  }
  if (errors.length) return { ok: false, errors };

  const employees = [];
  const seenOp = new Set();
  const seenEmail = new Set();
  const seenZmsEmail = new Set();
  const seenInternal = new Set();
  input.employees.forEach((raw, i) => {
    const r = validateEmployee(raw);
    if (!r.ok) {
      errors.push(`employees[${i}]: ${r.error}`);
      return;
    }
    if (seenOp.has(r.value.operatorId)) {
      errors.push(`employees[${i}]: duplicate operatorId ${r.value.operatorId}`);
      return;
    }
    if (r.value.email && seenEmail.has(r.value.email)) {
      errors.push(`employees[${i}]: duplicate email ${r.value.email}`);
      return;
    }
    if (r.value.zmsEmail && seenZmsEmail.has(r.value.zmsEmail)) {
      errors.push(`employees[${i}]: duplicate zmsEmail ${r.value.zmsEmail}`);
      return;
    }
    if (r.value.internalId && seenInternal.has(r.value.internalId)) {
      errors.push(`employees[${i}]: duplicate internalId ${r.value.internalId}`);
      return;
    }
    seenOp.add(r.value.operatorId);
    if (r.value.email) seenEmail.add(r.value.email);
    if (r.value.zmsEmail) seenZmsEmail.add(r.value.zmsEmail);
    if (r.value.internalId) seenInternal.add(r.value.internalId);
    employees.push(r.value);
  });

  const managers = [];
  const seenManagers = new Set();
  input.managers.forEach((raw, i) => {
    const r = validateManager(raw);
    if (!r.ok) {
      errors.push(`managers[${i}]: ${r.error}`);
      return;
    }
    if (seenManagers.has(r.value.email)) {
      errors.push(`managers[${i}]: duplicate email ${r.value.email}`);
      return;
    }
    seenManagers.add(r.value.email);
    managers.push(r.value);
  });

  const t = validateTemplatesBundle(input.templates);
  if (!t.ok) errors.push(`templates: ${t.error}`);

  if (errors.length) return { ok: false, errors };

  const current = state();
  return {
    ok: true,
    value: {
      employees,
      managers,
      templates: { ...current.templates, ...t.value },
    },
  };
}

function parseRevision(raw) {
  const n = Number(raw);
  if (!Number.isFinite(n) || n < 0 || !Number.isInteger(n)) return null;
  return n;
}

const router = express.Router();

// ---------------------------------------------------------------- pull surface

router.get('/api/config', requireDevice, (req, res) => {
  const c = state();
  const etag = store.etag();
  res.set('etag', etag);
  res.set('cache-control', 'no-store');

  if (req.get('if-none-match') === etag) {
    res.status(304).end();
    return;
  }

  res.json({
    ok: true,
    schema: c.schema,
    revision: c.revision,
    updatedAt: c.updatedAt,
    employees: c.employees,
    managers: c.managers,
    templates: c.templates,
  });
});

// Full directory export: admin-only. It carries every employee's name, email,
// operator/internal ID and the template bundle; no extension/console consumer
// needs it without a session.
router.get('/api/export', requireServerAdminApi, (req, res) => {
  const c = state();
  res.json({
    ok: true,
    app: 'eld-tools-config-server',
    exportedAt: new Date().toISOString(),
    revision: c.revision,
    employees: c.employees,
    managers: c.managers,
    templates: c.templates,
  });
});

// ---------------------------------------------------------------- import / reset

router.post('/api/import', requireAdminOrDevice, ...jsonBody('5mb'), (req, res) => {
  const body = req.body;
  if (!body || typeof body !== 'object') {
    return res.status(400).json({ ok: false, error: 'Body must be a JSON object.' });
  }

  // Two accepted shapes:
  //   extension export: { app, exportedAt, settings: { templates: [...], ... } }
  //   server format:    { employees: [...], managers: [...], templates: {...} }
  const isExtensionExport = body.settings && typeof body.settings === 'object';
  const settings = isExtensionExport ? body.settings : body;
  const bundle = isExtensionExport ? settings : body.templates;

  const c = state();
  const next = { ...c };

  if (Array.isArray(body.employees)) {
    next.employees = [];
    for (const raw of body.employees) {
      const r = validateEmployee(raw);
      if (!r.ok) return res.status(400).json({ ok: false, error: `employees: ${r.error}` });
      next.employees.push(r.value);
    }
  }

  if (Array.isArray(body.managers)) {
    next.managers = [];
    for (const raw of body.managers) {
      const r = validateManager(raw);
      if (!r.ok) return res.status(400).json({ ok: false, error: `managers: ${r.error}` });
      next.managers.push(r.value);
    }
  }

  if (bundle !== undefined && bundle !== null) {
    if (typeof bundle !== 'object' || Array.isArray(bundle)) {
      return res.status(400).json({ ok: false, error: 'templates must be an object.' });
    }
    const r = validateTemplatesBundle(bundle);
    if (!r.ok) return res.status(400).json({ ok: false, error: `templates: ${r.error}` });
    next.templates = { ...c.templates, ...r.value };
  }

  const before = countsOf(state());
  const saved = touch(next, auditActor(req));
  res.json({ ok: true, revision: saved.revision, counts: countsOf(saved) });
  audit(req, {
    action: 'config.import',
    target: 'config',
    summary: {
      ...diffCounts(before, countsOf(saved)),
      counts: countsOf(saved),
    },
    revision: saved.revision,
  });
});

router.post('/api/reset', requireAdminOrDevice, (req, res) => {
  const fresh = store.reset();
  try {
    history.snapshot(fresh, { actor: auditActor(req), action: 'reset' });
  } catch {}
  res.json({ ok: true, revision: fresh.revision, message: 'Config reset to empty.' });
  audit(req, { action: 'config.reset', target: 'config', summary: { reset: true }, revision: fresh.revision });
});

// ---------------------------------------------------------------- history

router.get('/api/config/history', requireServerAdminApi, (req, res) => {
  const limit = Math.max(1, Math.min(500, Math.floor(Number(req.query.limit) || 50)));
  res.json({ ok: true, revisions: history.list(limit) });
});

router.get('/api/config/snapshot/:revision', requireServerAdminApi, (req, res) => {
  const revision = parseRevision(req.params.revision);
  if (revision === null) {
    return res.status(400).json({ ok: false, error: 'revision must be a non-negative integer.' });
  }
  const snapshot = history.readSnapshot(revision);
  if (!snapshot) {
    return res.status(404).json({ ok: false, error: 'Snapshot not found (it may have been pruned).' });
  }
  res.json({ ok: true, revision, snapshot });
});

router.post('/api/config/restore/:revision', requireServerAdminApi, (req, res) => {
  const revision = parseRevision(req.params.revision);
  if (revision === null) {
    return res.status(400).json({ ok: false, error: 'revision must be a non-negative integer.' });
  }
  const snapshot = history.readSnapshot(revision);
  if (!snapshot) {
    return res.status(404).json({ ok: false, error: 'Snapshot not found (it may have been pruned).' });
  }

  const v = validateConfig(snapshot);
  if (!v.ok) {
    return res.status(400).json({
      ok: false,
      error: 'Snapshot failed validation (refusing to restore).',
      errors: v.errors,
    });
  }

  // Normal store save path: bumps the revision exactly like any write. The
  // actor comes from the SESSION, never the body.
  const saved = writeHelpers.writeConfig(
    req,
    { action: 'restore', target: `revision:${revision}`, section: 'config', summary: { restoredFrom: revision } },
    v.value
  );

  res.json({
    ok: true,
    restoredFrom: revision,
    revision: saved.revision,
    updatedAt: saved.updatedAt,
    counts: history.countsOf(saved),
  });
});

module.exports = router;
module.exports.validateConfig = validateConfig;
