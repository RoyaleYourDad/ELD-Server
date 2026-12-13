'use strict';

// Config revision history + full snapshots.
//
// Every config write can record a history line and a full snapshot:
//
//   data/config-history.jsonl                 one JSON object per line
//   data/config-snapshots/<revision>.json     the full config at that revision
//
// The JSONL is capped at 2 MB (rotated to .1, same discipline as the
// trucks-guard alert log) and only the newest MAX_SNAPSHOTS snapshot files are
// kept. All writes respect ELD_DATA_DIR exactly like store.js.
//
// Integration: call snapshot(savedConfig, { actor, action }) inside the
// server's touch() helper (after store.save()). This module never calls
// start-up work on require.

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const { DATA_DIR } = require('./paths');
const HISTORY_FILE = path.join(DATA_DIR, 'config-history.jsonl');
const HISTORY_ROTATED_FILE = `${HISTORY_FILE}.1`;
const SNAPSHOT_DIR = path.join(DATA_DIR, 'config-snapshots');
const HISTORY_MAX_BYTES = 2 * 1024 * 1024;
const MAX_SNAPSHOTS = 25;

function ensureDataDir() {
  if (!fs.existsSync(DATA_DIR)) fs.mkdirSync(DATA_DIR, { recursive: true });
}

function ensureSnapshotDir() {
  if (!fs.existsSync(SNAPSHOT_DIR)) fs.mkdirSync(SNAPSHOT_DIR, { recursive: true });
}

function writeAtomic(file, value) {
  const tmp = `${file}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(value, null, 2), 'utf8');
  fs.renameSync(tmp, file);
}

function checksumOf(config) {
  try {
    return crypto.createHash('sha256').update(JSON.stringify(config)).digest('hex').slice(0, 32);
  } catch {
    return null;
  }
}

function countsOf(config) {
  const c = config && typeof config === 'object' ? config : {};
  const employees = Array.isArray(c.employees) ? c.employees.length : 0;
  const managers = Array.isArray(c.managers) ? c.managers.length : 0;
  const templates = c.templates && Array.isArray(c.templates.templates) ? c.templates.templates.length : 0;
  const buttons = c.templates && Array.isArray(c.templates.dropdownButtons) ? c.templates.dropdownButtons.length : 0;
  return { employees, managers, templates, buttons };
}

function rotateIfNeeded() {
  try {
    const st = fs.statSync(HISTORY_FILE);
    if (st.size <= HISTORY_MAX_BYTES) return;
    try {
      fs.renameSync(HISTORY_FILE, HISTORY_ROTATED_FILE);
    } catch {
      // Windows cannot rename over an existing file; drop the old rotation.
      try { fs.unlinkSync(HISTORY_ROTATED_FILE); } catch {}
      fs.renameSync(HISTORY_FILE, HISTORY_ROTATED_FILE);
    }
  } catch {
    // No file yet.
  }
}

function snapshotPath(revision) {
  const rev = Number(revision);
  if (!Number.isFinite(rev) || rev < 0) return null;
  return path.join(SNAPSHOT_DIR, `${Math.floor(rev)}.json`);
}

function pruneSnapshots() {
  let names;
  try {
    names = fs.readdirSync(SNAPSHOT_DIR).filter((n) => /^\d+\.json$/.test(n));
  } catch {
    return;
  }
  if (names.length <= MAX_SNAPSHOTS) return;
  const revisions = names
    .map((n) => ({ n, rev: Number(n.slice(0, -5)) }))
    .sort((a, b) => a.rev - b.rev);
  const drop = revisions.slice(0, revisions.length - MAX_SNAPSHOTS);
  for (const { n } of drop) {
    try { fs.unlinkSync(path.join(SNAPSHOT_DIR, n)); } catch {}
  }
}

/**
 * Record a snapshot of `config` (the config AS SAVED, so its revision is the
 * resulting revision) and append a history line.
 *
 * Returns the history record, or null when config is unusable.
 */
function snapshot(config, { actor = null, action = 'save' } = {}) {
  if (!config || typeof config !== 'object') return null;
  const revision = Number.isFinite(config.revision) ? config.revision : 0;
  const record = {
    at: new Date().toISOString(),
    revision,
    actor: typeof actor === 'string' ? actor.slice(0, 254) : null,
    action: typeof action === 'string' ? action.slice(0, 32) : 'save',
    counts: countsOf(config),
    checksum: checksumOf(config),
  };

  try {
    ensureDataDir();
    ensureSnapshotDir();
    const file = snapshotPath(revision);
    if (file) writeAtomic(file, config);
    rotateIfNeeded();
    fs.appendFileSync(HISTORY_FILE, `${JSON.stringify(record)}\n`);
    pruneSnapshots();
    return record;
  } catch (err) {
    console.error(`[config-history] snapshot failed: ${err.message}`);
    return null;
  }
}

/** History rows, newest first. Never throws on a corrupt line. */
function list(limit = 50) {
  const n = Math.max(1, Math.min(500, Math.floor(Number(limit) || 50)));
  let raw = '';
  try {
    raw = fs.readFileSync(HISTORY_FILE, 'utf8');
  } catch {
    return [];
  }
  const rows = [];
  for (const line of raw.split('\n')) {
    if (!line.trim()) continue;
    try {
      const parsed = JSON.parse(line);
      if (parsed && typeof parsed === 'object' && Number.isFinite(parsed.revision)) rows.push(parsed);
    } catch {}
  }
  rows.reverse();
  return rows.slice(0, n);
}

/** Full stored snapshot for a revision, or null when gone/corrupt. */
function readSnapshot(revision) {
  const file = snapshotPath(revision);
  if (!file) return null;
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch {
    return null;
  }
}

module.exports = {
  DATA_DIR,
  HISTORY_FILE,
  SNAPSHOT_DIR,
  HISTORY_MAX_BYTES,
  MAX_SNAPSHOTS,
  snapshot,
  list,
  readSnapshot,
  snapshotPath,
  checksumOf,
  countsOf,
};
