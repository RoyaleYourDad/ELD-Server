'use strict';

// Ops / integrity surface: metrics, jobs, backups, search, people overview,
// storage stats and a read-only token probe.
//
//   GET    /api/metrics   GET /api/jobs   POST /api/jobs/:name/run
//   POST   /api/backup    GET /api/backups
//   GET    /api/backups/:name   DELETE /api/backups/:name
//   POST   /api/backups/:name/restore   POST /api/backups/import
//   GET    /api/search    GET /api/people/:email/overview
//   GET    /api/storage   POST /api/registry/test/:email
//
// A plain router now: authentication, audit and the event bus come from the
// spine, so this file no longer needs a factory or injected write helpers.
// probeToken is exported separately so a test can drive it directly.

const express = require('express');
const fs = require('fs');
const path = require('path');

const bus = require('../core/events');
const store = require('../core/store');
const registry = require('../core/registry-store');
const marks = require('../core/marks-store');
const audit = require('../core/audit-store');
const metrics = require('../core/metrics');
const jobs = require('../core/jobs');
const backup = require('../core/backup');
const search = require('../core/search');
const crawler = require('../core/index-crawler');
const writeHelpers = require('../core/write-helpers');
const alertsStore = require('../core/alerts-store');
const { DATA_DIR } = require('../core/paths');
const { requireAdminOrDevice, jsonBody } = require('../middleware/device-auth');
// Same full-config validation the live import/restore routes use. A backup is
// untrusted input: backup.validate() only checks the envelope (and an optional
// checksum), so applying its payload verbatim could write arbitrary shapes.
const { validateConfig } = require('./config');

const audit_ = writeHelpers.audit;
const router = express.Router();
// Reuse the alerts store's constants instead of duplicating them, so the
// storage report can never drift from the store's actual rotation threshold.
const ALERTS_FILE = alertsStore.ALERTS_FILE;
const ALERTS_ROTATED = alertsStore.ALERTS_ROTATED_FILE;
const ALERTS_MAX_BYTES = alertsStore.ALERTS_MAX_BYTES;
const ROTATION_NEAR_RATIO = 0.8;
const TOKEN_PROBE_TIMEOUT_MS = 10000;

function readLines(file) {
  let raw;
  try {
    raw = fs.readFileSync(file, 'utf8');
  } catch {
    return [];
  }
  const out = [];
  for (const line of raw.split('\n')) {
    if (!line.trim()) continue;
    try {
      const parsed = JSON.parse(line);
      if (parsed && typeof parsed === 'object') out.push(parsed);
    } catch {}
  }
  return out;
}

function fileStats(file) {
  try {
    const st = fs.statSync(file);
    return { file: path.basename(file), bytes: st.size, exists: true, lastModified: st.mtime.toISOString() };
  } catch {
    return { file: path.basename(file), bytes: 0, exists: false, lastModified: null };
  }
}

function safeReadDir(dir) {
  try {
    return fs.readdirSync(dir, { withFileTypes: true });
  } catch {
    return [];
  }
}

function driverIndexMatches(email, name) {
  let idx;
  try {
    idx = JSON.parse(fs.readFileSync(crawler.INDEX_FILE, 'utf8'));
  } catch {
    return [];
  }
  const companies = Array.isArray(idx && idx.companies) ? idx.companies : [];
  const needleEmail = (email || '').toLowerCase();
  const needleName = (name || '').toLowerCase();
  const out = [];
  for (const company of companies) {
    const dr = Array.isArray(company && company.dr) ? company.dr : [];
    for (const d of dr) {
      if (!Array.isArray(d)) continue;
      const uid = d[0];
      const full = `${d[1] || ''} ${d[2] || ''}`.trim();
      const username = d[3] || '';
      const matches =
        (needleName && full.toLowerCase() === needleName) ||
        (needleEmail && username.toLowerCase() === needleEmail);
      if (matches) {
        out.push({ uid: uid || null, name: full || null, username: username || null, company: company.n || null });
      }
    }
  }
  return out.slice(0, 20);
}

/**
 * One cheap getcompanies call with one stored token. Mirrors index-crawler's
 * URL + auth header construction. Never returns the token.
 */
async function probeToken(email, fetchImpl) {
  const entry = registry.get(email);
  if (!entry || !entry.token) return { status: 404, body: { ok: false, error: 'No token for that email.' } };

  const impl = typeof fetchImpl === 'function' ? fetchImpl : fetch;
  const url = `${crawler.API_BASE}/api/dashboards/v3/getcompanies?isActive=true`;
  const headers = crawler.authHeaders(entry.token, null);
  const signal = typeof AbortSignal !== 'undefined' && AbortSignal.timeout
    ? AbortSignal.timeout(TOKEN_PROBE_TIMEOUT_MS)
    : undefined;

  let res;
  try {
    res = await impl(url, { headers, signal });
  } catch (err) {
    const aborted = err && (err.name === 'AbortError' || err.name === 'TimeoutError');
    return {
      status: aborted ? 504 : 502,
      body: {
        ok: false,
        status: null,
        unauthorized: false,
        companies: 0,
        error: aborted ? 'Rtelogs did not answer within 10s.' : 'Could not reach Rtelogs.',
      },
    };
  }

  const status = Number(res.status) || 0;
  const unauthorized = status === 401 || status === 403;

  let companies = 0;
  if (!unauthorized && res.ok) {
    try {
      const payload = await res.json();
      const list = (payload && payload.companies) || [];
      companies = Array.isArray(list) ? list.length : 0;
    } catch {
      companies = 0;
    }
  }

  return {
    status: 200,
    body: {
      ok: !unauthorized && status >= 200 && status < 300,
      status,
      unauthorized,
      companies,
    },
  };
}

// Tests may swap this to drive probeToken without network access.
let fetchImpl;

// Emit on the shared in-process bus.
const emit = (req, event, data) => {
  try {
    bus.emit(event, data);
  } catch {}
};

const writeAudit = (req, entry) => {
  try {
    audit_(req, entry);
  } catch {}
};

// Real restore writer: replace config through the shared history-aware
// writer (so a restore records a config-history snapshot, exactly like every
// other config write), then restore each employee's marks bucket.
// Returns { configRevision, marks: [...] }.
//
// Everything is validated BEFORE the first write: a backup is untrusted input
// and backup.validate() only checks the envelope. Validating up front means a
// malformed payload cannot leave config replaced but marks half-applied.
const applyRestore = async (plan, req) => {
  const rawConfig = plan.config && typeof plan.config === 'object' ? plan.config : {};
  const candidate = {
    ...rawConfig,
    // Normalize absent sections so older backups (which predate a section)
    // still restore instead of failing the validator outright.
    employees: Array.isArray(rawConfig.employees) ? rawConfig.employees : [],
    managers: Array.isArray(rawConfig.managers) ? rawConfig.managers : [],
    templates:
      rawConfig.templates && typeof rawConfig.templates === 'object' && !Array.isArray(rawConfig.templates)
        ? rawConfig.templates
        : {},
  };
  const configCheck = validateConfig(candidate);
  if (!configCheck.ok) {
    throw new Error(`Backup config failed validation: ${configCheck.errors.join('; ')}`);
  }

  // Validate every marks bucket we are about to write. Invalid buckets abort
  // the whole restore rather than being silently skipped.
  const marksPlan = [];
  for (const [email, bucket] of Object.entries(plan.marks || {})) {
    if (!bucket || typeof bucket !== 'object') continue;
    if (!registry.EMAIL_RE.test(email)) continue;
    const checked = marks.validateMarks(bucket.marks || {});
    if (!checked.ok) {
      throw new Error(`Backup marks for ${email} failed validation: ${checked.error}`);
    }
    marksPlan.push({ email, bucket, marks: checked.marks });
  }

  const saved = writeHelpers.saveWithHistory(configCheck.value, {
    actor: writeHelpers.auditActor(req),
    action: 'backup.restore',
  });

  const marksApplied = [];
  const historyLimitations = [];
  for (const { email, bucket, marks: validMarks } of marksPlan) {
    const result = marks.restore(email, validMarks, {
      by: 'admin',
      actorDetail: 'backup restore',
    });

    // marks.restore() (=> putMarks) has no history parameter: it appends one
    // 'admin' entry to whatever timeline already exists. To honour the
    // captured history we re-inject it AFTER the restore, keeping the fresh
    // restore entry as the newest item. Failure is reported, not swallowed.
    let historyRestored = false;
    if (Array.isArray(bucket.history) && bucket.history.length) {
      try {
        const full = marks.load();
        const live = full[String(email).toLowerCase()];
        if (live) {
          const fresh = live.history[live.history.length - 1] || null;
          const merged = bucket.history
            .filter((h) => h && typeof h === 'object')
            .concat(fresh ? [fresh] : []);
          live.history = merged.slice(-marks.MAX_HISTORY);
          marks.save(full);
          historyRestored = true;
        }
      } catch {
        historyRestored = false;
      }
      if (!historyRestored) historyLimitations.push(email);
    }

    marksApplied.push({
      email,
      revision: result.revision,
      markCount: result.markCount,
      historyRestored,
    });
    emit(req, 'marks.pushed', {
      email,
      revision: result.revision,
      markCount: result.markCount,
      delta: null,
    });
  }

  emit(req, 'config.changed', {
    revision: saved ? saved.revision : null,
    action: 'backup.restore',
    section: 'config',
  });

  return {
    configRevision: saved ? saved.revision : null,
    marks: marksApplied,
    // Emails whose captured history could not be re-injected. Empty when
    // every bucket's timeline was preserved.
    historyLimitations,
  };
};

// ---- metrics ------------------------------------------------------------
router.get('/api/metrics', requireAdminOrDevice, (req, res) => {
  res.json(metrics.snapshot());
});

// ---- jobs ---------------------------------------------------------------
router.get('/api/jobs', requireAdminOrDevice, (req, res) => {
  res.json({ ok: true, jobs: jobs.status() });
});

router.post('/api/jobs/:name/run', requireAdminOrDevice, async (req, res) => {
  const name = String(req.params.name || '');
  const result = await jobs.runNow(name);
  if (result && result.code === 'NOT_FOUND') {
    return res.status(404).json({ ok: false, error: 'Unknown job.' });
  }
  if (result && result.code === 'ALREADY_RUNNING') {
    return res.status(409).json({ ok: false, error: 'Job is already running.' });
  }
  if (!result || !result.ok) {
    // A failed run is an operation failure: 500 with the same text that used
    // to live only at `result.error`, plus the full result for detail.
    return res.status(500).json({
      ok: false,
      error: (result && result.error) || 'Job failed.',
      result,
    });
  }
  res.json({ ok: true, result });
});

// ---- backups ------------------------------------------------------------
router.post('/api/backup', requireAdminOrDevice, (req, res) => {
  const created = backup.create();
  if (!created.ok) return res.status(500).json(created);
  writeAudit(req, {
    action: 'backup.create',
    target: created.name || null,
    summary: { bytes: created.bytes || 0, tokensExcluded: true },
  });
  res.json({ ok: true, ...created });
});

router.get('/api/backups', requireAdminOrDevice, (req, res) => {
  const files = backup.list();
  res.json({
    ok: true,
    count: files.length,
    max: backup.MAX_BACKUPS,
    backups: files,
    tokensExcluded: true,
  });
});

router.get('/api/backups/:name', requireAdminOrDevice, (req, res) => {
  const name = String(req.params.name || '');
  if (!backup.safeName(name)) {
    return res.status(400).json({ ok: false, error: 'Invalid backup name.' });
  }
  const read = backup.readBackup(name);
  if (!read.ok) {
    if (read.notFound) return res.status(404).json({ ok: false, error: 'Backup not found.' });
    return res.status(400).json({ ok: false, error: read.error });
  }
  let size = null;
  let modified = null;
  try {
    const st = fs.statSync(path.join(backup.BACKUP_DIR, read.name));
    size = st.size;
    modified = st.mtime.toISOString();
  } catch {}
  res.json({
    ok: true,
    backup: { file: read.name, size, modified, bundle: read.backup },
  });
});

router.delete('/api/backups/:name', requireAdminOrDevice, (req, res) => {
  const name = String(req.params.name || '');
  if (!backup.safeName(name)) {
    return res.status(400).json({ ok: false, error: 'Invalid backup name.' });
  }
  try {
    fs.unlinkSync(path.join(backup.BACKUP_DIR, name));
  } catch (err) {
    if (err && err.code === 'ENOENT') {
      return res.status(404).json({ ok: false, error: 'Backup not found.' });
    }
    return res.status(500).json({ ok: false, error: `Could not delete backup: ${(err && err.message) || err}` });
  }
  writeAudit(req, { action: 'backup.delete', target: name, summary: { removed: 1 } });
  res.json({ ok: true, removed: name });
});

router.post('/api/backups/:name/restore', requireAdminOrDevice, ...jsonBody('64kb'), async (req, res) => {
  const body = req.body || {};
  const confirm = body.confirm === true;
  const apply = confirm ? (plan) => applyRestore(plan, req) : null;
  const result = await backup.restore(req.params.name, { confirm, apply });
  if (result.notFound) return res.status(404).json(result);
  if (!result.ok) {
    // Invalid bundle or a failed write is a 400 by contract; a missing apply
    // can no longer happen here because the route always supplies one.
    return res.status(400).json(result);
  }
  if (result.appliedOk) {
    writeAudit(req, {
      action: 'backup.restore',
      target: result.plan && result.plan.name ? result.plan.name : req.params.name,
      summary: {
        configRevision: result.applied ? result.applied.configRevision : null,
        marks: result.applied ? result.applied.marks.length : 0,
        historyLimitations: result.applied ? result.applied.historyLimitations : [],
      },
      revision: result.applied ? result.applied.configRevision : null,
    });
  }
  res.json(result);
});

// Restore from a file the admin downloaded earlier (or any bundle they hold).
// Same contract as /restore: no confirm = dry-run plan, confirm = apply.
router.post('/api/backups/import', requireAdminOrDevice, ...jsonBody('5mb'), async (req, res) => {
  const body = req.body || {};
  const bundle = body.bundle;
  const confirm = body.confirm === true;
  const v = backup.validate(bundle);
  const plan = {
    name: 'Uploaded backup',
    dryRun: confirm !== true,
    valid: v.ok,
    errors: v.errors,
    summary: v.summary,
    actions: v.ok
      ? [
          'save the file into the backup list',
          'replace config (bumps revision via store.save)',
          'restore marks buckets per email',
        ]
      : [],
  };
  if (!v.ok) {
    return res.status(400).json({ ok: false, error: 'Backup failed validation.', plan });
  }
  if (!confirm) return res.json({ ok: true, plan });

  let applied;
  try {
    applied = await applyRestore(
      { config: bundle.config, marks: bundle.marks || {}, backup: bundle },
      req,
    );
  } catch (err) {
    return res.status(400).json({
      ok: false,
      error: (err && err.message) || 'Restore failed.',
      plan: { ...plan, dryRun: false },
    });
  }

  const saved = backup.importBundle(bundle);
  writeAudit(req, {
    action: 'backup.import',
    target: saved.ok ? saved.name : null,
    summary: {
      configRevision: applied.configRevision,
      marks: applied.marks.length,
      historyLimitations: applied.historyLimitations,
      saved: saved.ok === true,
    },
    revision: applied.configRevision,
  });
  res.json({
    ok: true,
    applied,
    saved: saved.ok ? { name: saved.name, bytes: saved.bytes } : null,
    plan: { ...plan, dryRun: false },
  });
});

// ---- search -------------------------------------------------------------
router.get('/api/search', requireAdminOrDevice, (req, res) => {
  const q = typeof req.query.q === 'string' ? req.query.q : '';
  if (!q.trim()) {
    return res.status(400).json({ ok: false, error: 'q is required.' });
  }
  const limit = req.query.limit;
  const groups = search.search(q, { limit });
  res.json({
    ok: true,
    q,
    limit: Math.max(1, Math.min(search.MAX_LIMIT, Math.floor(Number(limit) || search.DEFAULT_LIMIT))),
    ...groups,
  });
});

// ---- people overview ----------------------------------------------------
router.get('/api/people/:email/overview', requireAdminOrDevice, (req, res) => {
  const email = String(req.params.email || '').toLowerCase();
  if (!registry.EMAIL_RE.test(email)) {
    return res.status(400).json({ ok: false, error: 'Invalid email.' });
  }

  const c = store.get();
  const employee = (c.employees || []).find((e) => e && typeof e.email === 'string' && e.email.toLowerCase() === email) || null;

  const entry = registry.get(email);
  const token = entry
    ? {
        registered: true,
        masked: registry.maskToken(entry.token),
        host: entry.host || '',
        updatedAt: entry.updatedAt || null,
        stale: registry.isStale(entry),
      }
    : { registered: false, masked: null, host: null, updatedAt: null, stale: false };

  const bucket = marks.getBucket(email);
  let marksSummary = { drivers: 0, items: 0, alarms: 0, lastMarkAt: null, revision: 0 };
  if (bucket) {
    const counts = marks.countBucket(bucket.marks || {});
    let alarms = 0;
    let lastMarkAt = null;
    for (const driverBucket of Object.values(bucket.marks || {})) {
      if (!driverBucket || typeof driverBucket !== 'object') continue;
      const at = driverBucket.__meta && driverBucket.__meta.at;
      if (Number.isFinite(at) && (!lastMarkAt || at > lastMarkAt)) lastMarkAt = at;
      for (const [itemId, val] of Object.entries(driverBucket)) {
        if (itemId === '__meta') continue;
        const state = typeof val === 'string' ? val : val && val.s;
        if (state === 'alarm') alarms += 1;
      }
    }
    marksSummary = {
      drivers: counts.driverCount,
      items: counts.markCount,
      alarms,
      lastMarkAt: lastMarkAt ? new Date(lastMarkAt).toISOString() : bucket.updatedAt || null,
      revision: Number.isFinite(bucket.revision) ? bucket.revision : 0,
    };
  }

  const alerts = readLines(ALERTS_ROTATED).concat(readLines(ALERTS_FILE))
    .filter((a) => a && typeof a.email === 'string' && a.email.toLowerCase() === email);

  const auditEntries = audit.read({ limit: 500, target: email });

  res.json({
    ok: true,
    email,
    employee,
    token,
    marks: marksSummary,
    alerts: {
      count: alerts.length,
      lastAt: alerts.length ? alerts.map((a) => a.at).filter(Boolean).sort().pop() || null : null,
    },
    audit: {
      count: auditEntries.length,
      lastAt: auditEntries.length ? auditEntries[0].at || null : null,
    },
    driverIndexMatches: driverIndexMatches(email, employee && employee.name),
  });
});

// ---- storage ------------------------------------------------------------
router.get('/api/storage', requireAdminOrDevice, (req, res) => {
  const rows = [];
  let totalBytes = 0;

  // Top-level files plus one level of subdirectories (snapshots, backups).
  const walk = (dir, depth) => {
    for (const entry of safeReadDir(dir)) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        if (depth > 0) walk(full, depth - 1);
      } else if (entry.isFile()) {
        const st = fileStats(full);
        const rel = path.relative(DATA_DIR, full).split(path.sep).join('/');
        rows.push({ ...st, file: rel });
        totalBytes += st.bytes;
      }
    }
  };
  walk(DATA_DIR, 1);

  // Make sure known-but-absent files are reported too.
  for (const known of ['config.json', 'location-marks.json', 'token-registry.json', 'drivers-index.json', 'index-status.json', 'audit.jsonl', 'trucks-guard-alerts.jsonl', 'config-history.jsonl']) {
    if (!rows.some((r) => r.file === known)) rows.push(fileStats(path.join(DATA_DIR, known)));
  }
  rows.sort((a, b) => b.bytes - a.bytes);

  let alertBytes = 0;
  try {
    alertBytes = fs.statSync(ALERTS_FILE).size;
  } catch {}
  const alertRotationNear = alertBytes > ALERTS_MAX_BYTES * ROTATION_NEAR_RATIO;

  res.json({ ok: true, files: rows, totalBytes, alertRotationNear, thresholds: { alertMaxBytes: ALERTS_MAX_BYTES, alertBytes } });
});

// ---- token probe --------------------------------------------------------
router.post('/api/registry/test/:email', requireAdminOrDevice, ...jsonBody('64kb'), async (req, res) => {
  const email = String(req.params.email || '').toLowerCase();
  if (!registry.EMAIL_RE.test(email)) {
    return res.status(400).json({ ok: false, error: 'Invalid email.' });
  }
  const body = req.body || {};
  const probe = await probeToken(email, fetchImpl);
  // Explicit opt-in: never mark stale by default (preserves the read-only
  // probe contract). With { markStale: true } an unauthorized probe marks the
  // registry entry stale and emits registry.stale.
  let staleMarked = false;
  if (body.markStale === true && probe.body && probe.body.unauthorized === true) {
    const marked = registry.markStale(email);
    if (marked) {
      staleMarked = true;
      emit(req, 'registry.stale', { email });
    }
  }
  res.status(probe.status).json({ ...probe.body, staleMarked });
});

module.exports = router;
module.exports.probeToken = probeToken;
