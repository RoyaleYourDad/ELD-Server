'use strict';

// Append-only audit log for admin writes.
//
// File: data/audit.jsonl (one JSON object per line), rotated to
// data/audit.jsonl.1 at ~2 MB. Same data-dir resolution and rotation
// discipline as the trucks-guard alerts code in server.js:
//   - ELD_DATA_DIR wins so the test suites stay isolated
//   - rotate by rename; on Windows (cannot rename over an existing file) drop
//     the old rotation first, exactly like tgRotateIfNeeded()
//
// The log is deliberately boring: no request bodies, no tokens, no passwords.
// `log()` never throws and is fire-and-forget; a broken disk must not break a
// write route.

const fs = require('fs');
const path = require('path');

// Tests point this at a temp dir; production uses ./data next to this file.
const { DATA_DIR } = require('./paths');
const AUDIT_FILE = path.join(DATA_DIR, 'audit.jsonl');
const AUDIT_ROTATED_FILE = `${AUDIT_FILE}.1`;
const MAX_BYTES = 2 * 1024 * 1024;
const READ_DEFAULT = 50;
const READ_MAX = 500;
const MAX_SUMMARY_BYTES = 2000;

function ensureDataDir() {
  if (!fs.existsSync(DATA_DIR)) fs.mkdirSync(DATA_DIR, { recursive: true });
}

function rotateIfNeeded() {
  try {
    const st = fs.statSync(AUDIT_FILE);
    if (st.size <= MAX_BYTES) return;
    try {
      fs.renameSync(AUDIT_FILE, AUDIT_ROTATED_FILE);
    } catch {
      // Windows cannot rename over an existing file; drop the old rotation.
      try { fs.unlinkSync(AUDIT_ROTATED_FILE); } catch {}
      fs.renameSync(AUDIT_FILE, AUDIT_ROTATED_FILE);
    }
  } catch {
    // No file yet: nothing to rotate.
  }
}

function text(value, max) {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  if (!trimmed) return null;
  return trimmed.slice(0, max);
}

function cleanSummary(summary) {
  if (summary == null) return null;
  if (typeof summary === 'string') return summary.slice(0, 300);
  if (typeof summary !== 'object' || Array.isArray(summary)) return null;
  try {
    const json = JSON.stringify(summary);
    if (json.length > MAX_SUMMARY_BYTES) return null;
    return JSON.parse(json);
  } catch {
    return null;
  }
}

/**
 * Append one audit entry. Never throws, never returns anything useful.
 * Accepted fields: { at, actor, ip, ua, action, target, summary, revision,
 * outcome }. Missing/invalid fields are normalised.
 */
function log(entry) {
  try {
    const e = entry && typeof entry === 'object' ? entry : {};
    const record = {
      at: typeof e.at === 'string' ? e.at : new Date().toISOString(),
      actor: text(e.actor, 80) || 'anonymous',
      ip: text(e.ip, 64),
      ua: text(e.ua, 300),
      action: text(e.action, 80) || 'unknown',
      target: text(e.target, 200),
      summary: cleanSummary(e.summary),
      revision: Number.isFinite(e.revision) ? e.revision : null,
      outcome: text(e.outcome, 40) || 'ok',
    };
    ensureDataDir();
    rotateIfNeeded();
    fs.appendFileSync(AUDIT_FILE, `${JSON.stringify(record)}\n`);
  } catch {
    // Fire-and-forget: auditing must never break the write it describes.
  }
}

function readLines(file) {
  const out = [];
  let raw;
  try {
    raw = fs.readFileSync(file, 'utf8');
  } catch {
    return out;
  }
  // A crash mid-append can leave a partial last line; skip unparseable lines.
  for (const line of raw.split('\n')) {
    if (!line.trim()) continue;
    try {
      const parsed = JSON.parse(line);
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) out.push(parsed);
    } catch {}
  }
  return out;
}

function atMs(entry) {
  return Date.parse((entry && entry.at) || '') || 0;
}

/**
 * Newest-first read across the live file and its rotation.
 * Options: { limit, offset, action, target, since } (since = ISO string or epoch ms).
 * Returns an array (unchanged shape); use readPage() when the total is needed.
 */
function matchingEntries({ action, target, since } = {}) {
  const sinceMs = typeof since === 'number' ? since : Date.parse(since || '') || 0;

  // Rotated file is older than the live one: read it first so the merged list
  // is oldest -> newest before the final reverse.
  let entries = readLines(AUDIT_ROTATED_FILE).concat(readLines(AUDIT_FILE));

  if (typeof action === 'string' && action) entries = entries.filter((e) => e.action === action);
  if (typeof target === 'string' && target) {
    entries = entries.filter((e) => typeof e.target === 'string' && e.target.includes(target));
  }
  if (sinceMs) entries = entries.filter((e) => atMs(e) >= sinceMs);

  // Stable newest-first: sort by timestamp, then keep append order for ties.
  return entries
    .map((e, i) => ({ e, i }))
    .sort((a, b) => atMs(b.e) - atMs(a.e) || b.i - a.i)
    .map(({ e }) => e);
}

function read({ limit, offset, action, target, since } = {}) {
  const n = Math.max(1, Math.min(READ_MAX, Math.floor(Number(limit) || READ_DEFAULT)));
  const off = Math.max(0, Math.floor(Number(offset) || 0));
  const entries = matchingEntries({ action, target, since });
  return entries.slice(off, off + n);
}

/**
 * Same filters as read() plus the unpaged total, for pagination.
 * Returns { entries, total, offset }.
 */
function readPage({ limit, offset, action, target, since } = {}) {
  const n = Math.max(1, Math.min(READ_MAX, Math.floor(Number(limit) || READ_DEFAULT)));
  const off = Math.max(0, Math.floor(Number(offset) || 0));
  const entries = matchingEntries({ action, target, since });
  return { entries: entries.slice(off, off + n), total: entries.length, offset: off };
}

function stats() {
  const entries = readLines(AUDIT_ROTATED_FILE).concat(readLines(AUDIT_FILE));
  const byAction = {};
  let lastAt = null;
  for (const e of entries) {
    const key = typeof e.action === 'string' ? e.action : 'unknown';
    byAction[key] = (byAction[key] || 0) + 1;
    if (!lastAt || atMs(e) > (Date.parse(lastAt) || 0)) lastAt = e.at || null;
  }
  let bytes = 0;
  for (const f of [AUDIT_FILE, AUDIT_ROTATED_FILE]) {
    try { bytes += fs.statSync(f).size; } catch {}
  }
  return { total: entries.length, byAction, lastAt, bytes };
}

module.exports = {
  AUDIT_FILE,
  AUDIT_ROTATED_FILE,
  MAX_BYTES,
  READ_DEFAULT,
  READ_MAX,
  DATA_DIR,
  log,
  read,
  readPage,
  stats,
};
