'use strict';

// Per-device activity log: who was signed in to which portal on this PC, and
// what that signed-in account did through the server.
//
// A PC is NEVER bound to an employee. The actor for everything a device does
// is whoever is signed in to the portal on that machine at that moment, so the
// record the console shows is a TIMELINE:
//
//   { at, deviceId, kind, portal, email, name, detail }
//
//   kind:     'identity' | 'marks' | 'handoff' | 'alert'
//   portal:   'rtelogs' | 'zms' (where the product makes sense)
//   email:    the portal account signed in at that moment (identity-by-page,
//             reported by the approved device; NOT a credential)
//   name:     employee name resolved against the directory when linked
//   detail:   small kind-specific payload (counts, reason, ...)
//
// Storage is one append-only JSONL file, rotated at ROTATE_BYTES keeping one
// previous generation. Reads scan the live file only; the console asks for a
// per-device slice. Secrets (portal tokens) are never written here.

const fs = require('fs');
const path = require('path');

const { DATA_DIR } = require('./paths');

const ACTIVITY_FILE = path.join(DATA_DIR, 'device-activity.jsonl');
const ROTATE_BYTES = 8 * 1024 * 1024;
const MAX_ENTRY_CHARS = 1200;
const DEVICE_ID_RE = /^dev_[0-9a-f]{16}$/;
const KINDS = ['identity', 'marks', 'handoff', 'alert'];
const PORTALS = ['rtelogs', 'zms'];
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

function clampStr(value, max) {
  return typeof value === 'string' ? value.trim().slice(0, max) : null;
}

/** Append one entry. Never throws: activity must not break the request. */
function append(entry) {
  try {
    if (!entry || typeof entry !== 'object') return false;
    const deviceId = clampStr(entry.deviceId, 24);
    if (!DEVICE_ID_RE.test(deviceId || '')) return false;
    const kind = clampStr(entry.kind, 16);
    if (!KINDS.includes(kind)) return false;

    const portal = clampStr(entry.portal, 12);
    const email = clampStr(entry.email, 254);
    const name = clampStr(entry.name, 120);
    if (portal && !PORTALS.includes(portal)) return false;
    if (email && (!EMAIL_RE.test(email) || email.length > 254)) return false;

    let detail = null;
    if (entry.detail && typeof entry.detail === 'object' && !Array.isArray(entry.detail)) {
      const json = JSON.stringify(entry.detail);
      if (json && json.length <= 600) detail = JSON.parse(json);
    }

    const line = JSON.stringify({
      at: new Date().toISOString(),
      deviceId,
      kind,
      portal: portal || null,
      email: email || null,
      name: name || null,
      detail,
    });
    if (line.length > MAX_ENTRY_CHARS) return false;

    ensureDir();
    rotateIfNeeded();
    fs.appendFileSync(ACTIVITY_FILE, `${line}\n`, 'utf8');
    return true;
  } catch {
    return false;
  }
}

/** Newest-first entries for one device, capped at `limit` (default 400). */
function forDevice(deviceId, { limit = 400 } = {}) {
  const id = clampStr(deviceId, 24);
  if (!DEVICE_ID_RE.test(id || '')) return [];
  const cap = Number.isFinite(Number(limit)) ? Math.min(Math.max(Number(limit), 1), 1000) : 400;
  try {
    if (!fs.existsSync(ACTIVITY_FILE)) return [];
    const raw = fs.readFileSync(ACTIVITY_FILE, 'utf8');
    const lines = raw.split('\n');
    const picked = [];
    for (let i = lines.length - 1; i >= 0 && picked.length < cap; i -= 1) {
      const line = lines[i].trim();
      if (!line) continue;
      try {
        const entry = JSON.parse(line);
        if (entry && entry.deviceId === id) picked.push(entry);
      } catch {
        /* a torn final line after a crash is skipped, not fatal */
      }
    }
    return picked;
  } catch {
    return [];
  }
}

function ensureDir() {
  if (!fs.existsSync(DATA_DIR)) fs.mkdirSync(DATA_DIR, { recursive: true });
}

function rotateIfNeeded() {
  try {
    const stat = fs.statSync(ACTIVITY_FILE);
    if (stat.size < ROTATE_BYTES) return;
    const previous = `${ACTIVITY_FILE}.1`;
    try {
      fs.renameSync(ACTIVITY_FILE, previous);
    } catch {
      /* a failed rotation must never break the append */
    }
  } catch {
    /* no file yet */
  }
}

/* ------------------------------------------------------------ derived views */

/** Newest-first entries across ALL devices (capped). Powers the overview. */
function readAll({ limit = 5000 } = {}) {
  const cap = Number.isFinite(Number(limit)) ? Math.min(Math.max(Number(limit), 1), 20000) : 5000;
  try {
    if (!fs.existsSync(ACTIVITY_FILE)) return [];
    const raw = fs.readFileSync(ACTIVITY_FILE, 'utf8');
    const lines = raw.split('\n');
    const out = [];
    for (let i = lines.length - 1; i >= 0 && out.length < cap; i -= 1) {
      const line = lines[i].trim();
      if (!line) continue;
      try {
        const entry = JSON.parse(line);
        if (entry && entry.deviceId) out.push(entry);
      } catch {
        /* torn line after a crash: skip */
      }
    }
    return out;
  } catch {
    return [];
  }
}

// A "session" is one continuous signed-in period of one portal account on one
// device: same (portal, email), and no gap longer than SESSION_GAP_MS between
// consecutive records. Heartbeat identity reports (hourly) keep a session
// alive; two hours of silence ends it — honest, since the page gives us no
// sign-out event.
const SESSION_GAP_MS = 2 * 60 * 60 * 1000;

/**
 * Cluster chronological entries into sessions. Entries must all belong to one
 * device. Returns sessions oldest-first:
 *   { portal, email, name, start, end, lastTs, counts, entries }
 */
function buildSessions(entries, { gapMs = SESSION_GAP_MS } = {}) {
  const sorted = (Array.isArray(entries) ? entries : [])
    .slice()
    .sort((a, b) => (Date.parse(a.at) || 0) - (Date.parse(b.at) || 0));

  const sessions = [];
  let cur = null;
  for (const entry of sorted) {
    const key = `${entry.portal || ''}|${entry.email || ''}`;
    const ts = Date.parse(entry.at) || 0;
    if (cur && cur.key === key && ts - cur.lastTs <= gapMs) {
      cur.entries.push(entry);
      cur.lastTs = Math.max(cur.lastTs, ts);
      cur.end = entry.at;
      if (entry.name) cur.name = entry.name;
    } else {
      cur = {
        key,
        portal: entry.portal || null,
        email: entry.email || null,
        name: entry.name || null,
        start: entry.at,
        end: entry.at,
        lastTs: ts,
        counts: {},
        entries: [entry],
      };
      sessions.push(cur);
    }
    cur.counts[entry.kind] = (cur.counts[entry.kind] || 0) + 1;
  }
  return sessions;
}

/**
 * Sessions for one device, NEWEST first, with the raw entries trimmed per
 * session so a noisy month cannot produce a megabyte response.
 */
function sessionsForDevice(deviceId, { gapMs, sessionLimit = 120, entriesPerSession = 300 } = {}) {
  const all = forDevice(deviceId, { limit: 20000 });
  const sessions = buildSessions(all, { gapMs })
    .reverse()
    .slice(0, Math.max(1, Math.min(sessionLimit, 500)));
  for (const session of sessions) {
    if (session.entries.length > entriesPerSession) {
      session.entriesTruncated = session.entries.length - entriesPerSession;
      session.entries = session.entries.slice(-entriesPerSession);
    }
  }
  return sessions;
}

/**
 * Cross-device summary for the History page's PC list: one row per device
 * (joined against devices.json by the caller), newest activity first.
 */
function overview() {
  const entries = readAll({ limit: 20000 });
  const byDevice = new Map();
  for (const entry of entries) {
    let bucket = byDevice.get(entry.deviceId);
    if (!bucket) {
      bucket = [];
      byDevice.set(entry.deviceId, bucket);
    }
    bucket.push(entry);
  }

  const rows = [];
  for (const [deviceId, list] of byDevice) {
    const sessions = buildSessions(list);
    const users = new Map();
    let lastActivityAt = null;
    const counts = {};
    for (const entry of list) {
      if (!lastActivityAt || entry.at > lastActivityAt) lastActivityAt = entry.at;
      counts[entry.kind] = (counts[entry.kind] || 0) + 1;
      if (entry.portal && entry.email) {
        const userKey = `${entry.portal}|${entry.email}`;
        const prev = users.get(userKey);
        if (!prev || entry.at > prev.lastAt) {
          users.set(userKey, { portal: entry.portal, email: entry.email, name: entry.name || (prev && prev.name) || null, lastAt: entry.at });
        }
      }
    }
    rows.push({
      deviceId,
      lastActivityAt,
      sessionCount: sessions.length,
      users: [...users.values()].sort((a, b) => (a.lastAt < b.lastAt ? 1 : -1)),
      counts,
    });
  }
  rows.sort((a, b) => ((a.lastActivityAt || '') < (b.lastActivityAt || '') ? 1 : -1));
  return rows;
}

module.exports = {
  ACTIVITY_FILE,
  append,
  forDevice,
  readAll,
  buildSessions,
  sessionsForDevice,
  overview,
};
