'use strict';

// Unified backup: one JSON file with config + marks + index meta + counters.
//
// REGISTRY TOKENS ARE NEVER BACKED UP (they are credentials). Files record
// `tokensExcluded: true` so a reader knows the absence is intentional.
//
// Files: data/backups/backup-<ISO>.json   (newest 10 kept)
//
// restore() validates the shape and returns a PLAN by default. It only applies
// when called with { confirm: true }, and even then it delegates the actual
// writes to a callback supplied by the caller (this module never edits stores).

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const store = require('./store');
const marks = require('./marks-store');
const audit = require('./audit-store');

const { DATA_DIR } = require('./paths');
const BACKUP_DIR = path.join(DATA_DIR, 'backups');
const MAX_BACKUPS = 10;
const APP = 'eld-tools-config-server';

const INDEX_FILE = path.join(DATA_DIR, 'drivers-index.json');
const ALERTS_FILES = [
  path.join(DATA_DIR, 'trucks-guard-alerts.jsonl'),
  path.join(DATA_DIR, 'trucks-guard-alerts.jsonl.1'),
];

function ensureDir() {
  if (!fs.existsSync(BACKUP_DIR)) fs.mkdirSync(BACKUP_DIR, { recursive: true });
}

function readJson(file) {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch {
    return null;
  }
}

function countJsonLines(file) {
  let raw;
  try {
    raw = fs.readFileSync(file, 'utf8');
  } catch {
    return 0;
  }
  let n = 0;
  for (const line of raw.split('\n')) {
    if (!line.trim()) continue;
    try {
      const parsed = JSON.parse(line);
      if (parsed && typeof parsed === 'object') n += 1;
    } catch {}
  }
  return n;
}

function perEmailMarks() {
  const raw = marks.load();
  const out = {};
  for (const [email, bucket] of Object.entries(raw)) {
    if (email === '$meta') continue;
    if (!bucket || typeof bucket !== 'object') continue;
    out[email] = {
      marks: bucket.marks || {},
      revision: Number.isFinite(bucket.revision) ? bucket.revision : 0,
      updatedAt: bucket.updatedAt || null,
      // Per-bucket audit timeline. Captured so a restore does not silently
      // wipe every employee's activity history.
      history: Array.isArray(bucket.history) ? bucket.history : [],
    };
  }
  return out;
}

function checksumOf(value) {
  try {
    return crypto.createHash('sha256').update(JSON.stringify(value)).digest('hex').slice(0, 32);
  } catch {
    return null;
  }
}

function isoNameStamp(date = new Date()) {
  return date.toISOString().replace(/[:.]/g, '-');
}

/** Create a backup file. Returns { ok, name, bytes, at } or { ok:false }. */
function create() {
  try {
    ensureDir();
    const at = new Date().toISOString();
    const config = store.get();
    const idx = readJson(INDEX_FILE);
    const guardAlertCount = ALERTS_FILES.reduce((n, f) => n + countJsonLines(f), 0);
    let auditCount = 0;
    try {
      const stats = audit.stats();
      auditCount = stats.total;
    } catch {}

    const payload = {
      at,
      app: APP,
      version: '0.2.0',
      config,
      marks: perEmailMarks(),
      indexMeta: (idx && idx.meta) || null,
      guardAlertCount,
      auditCount,
      tokensExcluded: true,
      checksum: null,
    };
    payload.checksum = checksumOf({ ...payload, checksum: undefined });

    const name = `backup-${isoNameStamp()}.json`;
    const file = path.join(BACKUP_DIR, name);
    const tmp = `${file}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(payload, null, 2), 'utf8');
    fs.renameSync(tmp, file);

    prune();
    return {
      ok: true,
      name,
      bytes: fs.statSync(file).size,
      at,
      excluded: { tokens: true },
    };
  } catch (err) {
    return { ok: false, error: `Backup failed: ${err.message}` };
  }
}

function backupFiles() {
  let names;
  try {
    names = fs.readdirSync(BACKUP_DIR).filter((n) => /^backup-.*\.json$/.test(n));
  } catch {
    return [];
  }
  return names
    .map((name) => {
      const file = path.join(BACKUP_DIR, name);
      try {
        const st = fs.statSync(file);
        return { name, bytes: st.size, modifiedAt: st.mtime.toISOString() };
      } catch {
        return null;
      }
    })
    .filter(Boolean)
    .sort((a, b) => (Date.parse(b.modifiedAt) || 0) - (Date.parse(a.modifiedAt) || 0));
}

function prune() {
  const files = backupFiles();
  if (files.length <= MAX_BACKUPS) return;
  for (const f of files.slice(MAX_BACKUPS)) {
    try { fs.unlinkSync(path.join(BACKUP_DIR, f.name)); } catch {}
  }
}

/** List backups, newest first. */
function list() {
  return backupFiles();
}

/** Reject for sure-unsafe names before touching the filesystem. */
function safeName(name) {
  if (typeof name !== 'string') return null;
  if (!/^backup-[A-Za-z0-9_.-]+\.json$/.test(name)) return null;
  if (name.includes('..') || name.includes('/') || name.includes('\\')) return null;
  return name;
}

function readBackup(name) {
  const safe = safeName(name);
  if (!safe) return { ok: false, error: 'Invalid backup name.' };
  const file = path.join(BACKUP_DIR, safe);
  try {
    const parsed = JSON.parse(fs.readFileSync(file, 'utf8'));
    return { ok: true, name: safe, backup: parsed };
  } catch (err) {
    if (err && err.code === 'ENOENT') return { ok: false, error: 'Backup not found.', notFound: true };
    return { ok: false, error: 'Backup is unreadable or corrupt.' };
  }
}

/**
 * Validate the shape of a backup payload. Never throws.
 * Returns { ok, errors, summary }.
 */
function validate(backup) {
  const errors = [];
  if (!backup || typeof backup !== 'object' || Array.isArray(backup)) {
    return { ok: false, errors: ['Backup must be a JSON object.'] };
  }
  // Integrity: every backup this server writes carries a checksum. Require it
  // and verify it, so stripping the field (to bypass detection) fails rather
  // than silently restoring tampered contents.
  if (typeof backup.checksum !== 'string' || !backup.checksum) {
    errors.push('Backup is missing its integrity checksum.');
  } else {
    const actual = checksumOf({ ...backup, checksum: undefined });
    if (actual !== backup.checksum) {
      errors.push('Backup checksum does not match its contents.');
    }
  }
  if (!backup.config || typeof backup.config !== 'object' || Array.isArray(backup.config)) {
    errors.push('config must be an object.');
  } else if (!Array.isArray(backup.config.employees) || !Array.isArray(backup.config.managers)) {
    errors.push('config.employees and config.managers must be arrays.');
  }
  if (backup.marks != null) {
    if (typeof backup.marks !== 'object' || Array.isArray(backup.marks)) {
      errors.push('marks must be an object keyed by email.');
    } else {
      for (const [email, bucket] of Object.entries(backup.marks)) {
        if (!bucket || typeof bucket !== 'object' || Array.isArray(bucket)) {
          errors.push(`marks["${email}"] must be an object.`);
          break;
        }
        if (bucket.marks != null && (typeof bucket.marks !== 'object' || Array.isArray(bucket.marks))) {
          errors.push(`marks["${email}"].marks must be an object.`);
          break;
        }
        if (bucket.history != null && !Array.isArray(bucket.history)) {
          errors.push(`marks["${email}"].history must be an array.`);
          break;
        }
      }
    }
  }
  const summary = {
    at: typeof backup.at === 'string' ? backup.at : null,
    employees: backup.config && Array.isArray(backup.config.employees) ? backup.config.employees.length : null,
    managers: backup.config && Array.isArray(backup.config.managers) ? backup.config.managers.length : null,
    marksBuckets: backup.marks && typeof backup.marks === 'object' ? Object.keys(backup.marks).length : 0,
    guardAlertCount: Number.isFinite(backup.guardAlertCount) ? backup.guardAlertCount : null,
    auditCount: Number.isFinite(backup.auditCount) ? backup.auditCount : null,
    tokensExcluded: backup.tokensExcluded === true,
  };
  return { ok: errors.length === 0, errors, summary };
}

/**
 * Persist an untrusted bundle (e.g. one the admin downloaded earlier) into
 * BACKUP_DIR so it can be restored and listed like a server-created backup.
 * Validation is the caller's job; this only names and writes the file.
 */
function importBundle(bundle) {
  try {
    ensureDir();
    const at =
      typeof bundle.at === 'string' && !Number.isNaN(Date.parse(bundle.at))
        ? new Date(bundle.at)
        : new Date();
    const base = `backup-${isoNameStamp(at)}`;
    let name = `${base}.json`;
    for (let n = 1; fs.existsSync(path.join(BACKUP_DIR, name)); n += 1) {
      name = `${base}-imported-${n}.json`;
    }
    const file = path.join(BACKUP_DIR, name);
    const tmp = `${file}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(bundle, null, 2), 'utf8');
    fs.renameSync(tmp, file);
    prune();
    return { ok: true, name, bytes: fs.statSync(file).size };
  } catch (err) {
    return { ok: false, error: `Import failed: ${err.message}` };
  }
}

/**
 * Restore a backup.
 *
 *   restore(name, { confirm, apply })
 *
 * Default (confirm falsy): returns the validation + plan, writes nothing.
 * With { confirm: true } and an `apply` callback, calls
 *   await apply({ config, marks })          // caller performs the real writes
 * and reports what was applied.
 *
 * Never applies automatically: without `apply` it returns an error stating that
 * an integration callback is required.
 */
async function restore(name, { confirm = false, apply = null } = {}) {
  const read = readBackup(name);
  if (!read.ok) {
    return {
      ok: false,
      error: read.error,
      ...(read.notFound ? { notFound: true } : {}),
    };
  }
  const v = validate(read.backup);
  const plan = {
    name: read.name,
    dryRun: confirm !== true,
    valid: v.ok,
    errors: v.errors,
    summary: v.summary,
    actions: v.ok
      ? [
          'replace config (bumps revision via store.save)',
          'restore marks buckets per email',
        ]
      : [],
  };
  if (!v.ok) {
    return { ok: false, error: 'Backup failed validation.', plan };
  }
  if (confirm !== true) return { ok: true, plan };

  if (typeof apply !== 'function') {
    return {
      ok: false,
      error: 'No apply callback supplied; refusing to write. Pass { apply } from the integration step.',
      plan: { ...plan, dryRun: false },
    };
  }

  try {
    const applied = await apply({
      config: read.backup.config,
      marks: read.backup.marks || {},
      backup: read.backup,
    });
    // `applied` stays the callback's own result (the existing module contract:
    // callers/tests read `applied.wrote`). `appliedOk` is the additive boolean
    // the route can rely on without inspecting the callback's return shape.
    return {
      ok: true,
      applied: applied === undefined ? null : applied,
      appliedOk: true,
      plan: { ...plan, dryRun: false },
    };
  } catch (err) {
    return { ok: false, error: `Restore failed: ${(err && err.message) || err}`, plan: { ...plan, dryRun: false } };
  }
}

module.exports = {
  APP,
  DATA_DIR,
  BACKUP_DIR,
  MAX_BACKUPS,
  create,
  list,
  restore,
  validate,
  readBackup,
  importBundle,
  safeName,
  prune,
  perEmailMarks,
};
