'use strict';

// Trucks Guard alert persistence, extracted from server.js.
//
// Storage is one JSON object per line in data/trucks-guard-alerts.jsonl,
// rotated to `<file>.1` once the live file passes ~2 MB. Each line used to be
// a raw event with no identity; new lines gain a stable `id` so an admin can
// acknowledge an individual alert.
//
// Backward compatibility: legacy lines have no `id`. Reads synthesize a
// DETERMINISTIC id from sha1(at + email + route) so acks written against a
// legacy line keep working across restarts and re-reads. (Two byte-identical
// legacy lines would collide; production appends include a fresh `at`, so this
// is a theoretical edge case.)
//
// Acks live in a small sidecar, data/trucks-guard-alerts-acks.json:
//   { [id]: { at: ISO, by: string } }
// It is rewritten in full on each ack (it stays tiny) via temp+rename.

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

// Same resolution rule as marks-store.js / store.js / index-crawler.js.
const { DATA_DIR } = require('./paths');
const ALERTS_FILE = path.join(DATA_DIR, 'trucks-guard-alerts.jsonl');
const ALERTS_ROTATED_FILE = `${ALERTS_FILE}.1`;
const ACKS_FILE = path.join(DATA_DIR, 'trucks-guard-alerts-acks.json');

const ALERTS_MAX_BYTES = 2 * 1024 * 1024;
const GET_LIMIT = 200;
const RATE_LIMIT = 20;
const RATE_WINDOW_MS = 60_000;
const RATE_MAX_KEYS = 10_000;

function ensureDataDir() {
  if (!fs.existsSync(DATA_DIR)) fs.mkdirSync(DATA_DIR, { recursive: true });
}

// --------------------------------------------------------------------- ids

function newId() {
  return crypto.randomBytes(8).toString('hex');
}

/** Deterministic id for a legacy line that predates the `id` field. */
function legacyId(entry) {
  const at = typeof entry.at === 'string' ? entry.at : '';
  const email = typeof entry.email === 'string' ? entry.email : '';
  const route = typeof entry.route === 'string' ? entry.route : '';
  return crypto.createHash('sha1').update(`${at}\u0000${email}\u0000${route}`).digest('hex').slice(0, 16);
}

// ---------------------------------------------------------------- rotation

/** Rotate the live file to `.1` once it exceeds the size cap. */
function rotateIfNeeded() {
  try {
    const st = fs.statSync(ALERTS_FILE);
    if (st.size <= ALERTS_MAX_BYTES) return;
    try {
      fs.renameSync(ALERTS_FILE, ALERTS_ROTATED_FILE);
    } catch {
      // Windows cannot rename over an existing file; drop the old rotation.
      try {
        fs.unlinkSync(ALERTS_ROTATED_FILE);
      } catch {}
      fs.renameSync(ALERTS_FILE, ALERTS_ROTATED_FILE);
    }
  } catch {
    // No file yet: nothing to rotate.
  }
}

// ------------------------------------------------------------------- write

/**
 * Append one already-validated alert. Assigns the stable id, rotates if
 * needed, and returns the id. Throws on disk failure (the caller maps that to
 * a 500) - this is a write, not a read helper.
 */
function appendAlert(fields) {
  const entry = {
    id: newId(),
    at: new Date().toISOString(),
    email: fields.email,
    host: fields.host,
    route: fields.route,
    company: fields.company,
    reason: fields.reason,
    clientTimestamp: fields.clientTimestamp || null,
    ip: fields.ip,
  };
  ensureDataDir();
  rotateIfNeeded();
  fs.appendFileSync(ALERTS_FILE, `${JSON.stringify(entry)}\n`);
  return entry.id;
}

// -------------------------------------------------------------------- read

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
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) out.push(parsed);
    } catch {
      // A crash mid-append can leave a partial line; skip it.
    }
  }
  return out;
}

function loadAcks() {
  try {
    const parsed = JSON.parse(fs.readFileSync(ACKS_FILE, 'utf8'));
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : {};
  } catch {
    return {};
  }
}

function saveAcks(acks) {
  ensureDataDir();
  const tmp = `${ACKS_FILE}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(acks, null, 2), 'utf8');
  fs.renameSync(tmp, ACKS_FILE);
}

/**
 * Read the live file AND the rotated `.1` file, merge, dedupe by id and sort
 * newest first. Entries gain `acked`/`ackedAt`. Corrupt lines are skipped.
 */
function readAllEntries() {
  const acks = loadAcks();
  // Rotated file first (older), then live (newer); the sort below fixes order.
  const raw = [...readLines(ALERTS_ROTATED_FILE), ...readLines(ALERTS_FILE)];

  const byId = new Map();
  for (const entry of raw) {
    if (!entry || typeof entry !== 'object') continue;
    const id = typeof entry.id === 'string' && entry.id ? entry.id : legacyId(entry);
    const ack = acks[id];
    const normalized = {
      ...entry,
      id,
      acked: !!ack,
      ackedAt: ack && typeof ack.at === 'string' ? ack.at : null,
    };
    // Later read (live file / newer line) wins on duplicate ids.
    byId.set(id, normalized);
  }

  return [...byId.values()].sort((a, b) => {
    const ta = Date.parse(a.at || '') || 0;
    const tb = Date.parse(b.at || '') || 0;
    return tb - ta;
  });
}

function pageArgs({ limit = GET_LIMIT, offset = 0 } = {}) {
  const cap = Math.max(1, Math.min(100000, Math.floor(Number(limit) || GET_LIMIT)));
  const off = Math.max(0, Math.floor(Number(offset) || 0));
  return { cap, off };
}

function readAlerts({ limit = GET_LIMIT, offset = 0 } = {}) {
  const { cap, off } = pageArgs({ limit, offset });
  return readAllEntries().slice(off, off + cap);
}

/**
 * Same read as readAlerts() but also reports the unpaged total, so a UI can
 * paginate. Additive: readAlerts() keeps its old return shape.
 */
function readAlertsPage({ limit = GET_LIMIT, offset = 0 } = {}) {
  const { cap, off } = pageArgs({ limit, offset });
  const entries = readAllEntries();
  return { alerts: entries.slice(off, off + cap), total: entries.length, offset: off };
}

// --------------------------------------------------------------------- ack

/**
 * Idempotent acknowledge. Returns { ok, id, ackedAt } or null when the id does
 * not exist in either file. A second ack keeps the original timestamp/by.
 */
function ack(id, { by = 'admin' } = {}) {
  if (typeof id !== 'string' || !id) return null;
  const exists = readAlerts({ limit: 100000 }).some((e) => e.id === id);
  if (!exists) return null;

  const acks = loadAcks();
  if (acks[id] && typeof acks[id].at === 'string') {
    return { ok: true, id, ackedAt: acks[id].at };
  }
  const at = new Date().toISOString();
  acks[id] = { at, by: typeof by === 'string' ? by.slice(0, 254) : 'admin' };
  saveAcks(acks);
  return { ok: true, id, ackedAt: at };
}

// -------------------------------------------------------------------- stats

function hourKey(d) {
  // 'YYYY-MM-DDTHH' in local server time (matches Date components).
  const pad = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}`;
}

function stats() {
  const entries = readAlerts({ limit: 100000 });
  const byReason = {};
  const byHour = {};
  const emailCounts = new Map();
  const companyCounts = new Map();
  let unacked = 0;

  const now = Date.now();
  const dayAgo = now - 24 * 60 * 60 * 1000;

  for (const e of entries) {
    const reason = typeof e.reason === 'string' && e.reason ? e.reason : 'unknown';
    byReason[reason] = (byReason[reason] || 0) + 1;

    if (!e.acked) unacked += 1;

    if (typeof e.email === 'string' && e.email) {
      emailCounts.set(e.email, (emailCounts.get(e.email) || 0) + 1);
    }
    if (typeof e.company === 'string' && e.company) {
      companyCounts.set(e.company, (companyCounts.get(e.company) || 0) + 1);
    }

    const t = Date.parse(e.at || '') || 0;
    if (t && t >= dayAgo && t <= now) {
      const k = hourKey(new Date(t));
      byHour[k] = (byHour[k] || 0) + 1;
    }
  }

  const topOf = (map, keyName) =>
    [...map.entries()]
      .sort((a, b) => b[1] - a[1])
      .slice(0, 10)
      .map(([k, count]) => ({ [keyName]: k, count }));

  return {
    ok: true,
    total: entries.length,
    byReason,
    byHour,
    topEmails: topOf(emailCounts, 'email'),
    topCompanies: topOf(companyCounts, 'company'),
    unacked,
  };
}

// -------------------------------------------------------------- rate limit
//
// The limiter itself lives in rate-limit.js so the handoff, marks and alert
// routes all share one implementation. This module keeps the per-process
// instance and a test-only reset.

const { createRateLimiter } = require('./rate-limit');

const alertRateLimited = createRateLimiter({
  limit: RATE_LIMIT,
  windowMs: RATE_WINDOW_MS,
  maxKeys: RATE_MAX_KEYS,
});

/** Tests only: reset the in-memory rate-limit buckets. */
function resetRateLimit() {
  alertRateLimited.reset();
}

module.exports = {
  DATA_DIR,
  ALERTS_FILE,
  ALERTS_ROTATED_FILE,
  ACKS_FILE,
  ALERTS_MAX_BYTES,
  GET_LIMIT,
  RATE_LIMIT,
  RATE_WINDOW_MS,
  newId,
  legacyId,
  appendAlert,
  rotateIfNeeded,
  readAlerts,
  readAlertsPage,
  loadAcks,
  ack,
  stats,
  alertRateLimited,
  resetRateLimit,
};
