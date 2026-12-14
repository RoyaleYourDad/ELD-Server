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

module.exports = {
  ACTIVITY_FILE,
  append,
  forDevice,
};
