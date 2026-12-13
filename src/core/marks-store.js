'use strict';

// Location Review checked-marks store (per-employee, server-side).
//
// The extension's Location Review panel keeps its checked marks in
// chrome.storage.local under 'locationReviewMarks', keyed by driverUid:
//
//   { [driverUid]: { __meta: { at, markKey }, [itemId]: { s, t, ms } } }
//
// This store holds one bucket per EMPLOYEE EMAIL (the canonical employee key
// in the config directory). The marks content is opaque to the server except
// for light shape validation - the server never interprets itemId semantics.
//
// File: data/location-marks.json
//   {
//     [bucketKey]: {
//       marks:     <locationReviewMarks-shaped object>,
//       updatedAt: ISO string,
//       revision:  int (per-bucket, bumped on every write),
//       history:   [ { at, revision, action: 'push'|'pull'|'admin'|'wipe',
//                      driverCount, markCount, by } ]   // capped, FIFO
//     },
//     $meta: { lastPrune: { at, days, pruned: [bucketKey], by } | null }
//   }
//
// BUCKET KEYS - one employee can own TWO buckets, one per product:
//   "<email>"          Rtelogs marks       (the historical shape, unchanged)
//   "zms:<email>"      ZMS marks
// The two products have separate driver-id spaces and separate login emails,
// so mixing them in one bucket made every ZMS row an "orphan" against the
// Rtelogs driver index. Both keys resolve back to the SAME employee record
// (see bucketIdentity), so the admin UI still shows one person with two sets.
//
// '$meta' can never collide with a bucket key: an Rtelogs key is an email and
// an email always contains '@'; a ZMS key is "zms:" + a valid email.
//
// Every write goes to a temp file first, then renames over the real file -
// the same crash-safety rule store.js / registry-store.js use.

const fs = require('fs');
const path = require('path');

// Tests point this at a temp dir; production uses ./data next to this file.
const { DATA_DIR } = require('./paths');
const MARKS_FILE = path.join(DATA_DIR, 'location-marks.json');
// Read-only driver index produced by index-crawler.js. Joins resolve a marks
// driver key to a name/company; the file is never written from here.
const INDEX_FILE = path.join(DATA_DIR, 'drivers-index.json');

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
// Plain 36-char lowercase UUID: the shape driver-index uids use.
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const MAX_HISTORY = 50;
const MAX_MARKS_BYTES = 2 * 1024 * 1024; // 2 MB, matches the PUT route's 413
const MS_MAX = 9999999999999; // 13 digits: millisecond timestamps
// Rtelogs driver keys are compound/UUID-ish and ran 73 chars in production -
// the old 64 cap rejected REAL data (push looped on 400s). 256 covers UUID +
// prefix composites with headroom; the 2 MB cap stays the real size gate.
const MAX_KEY_CHARS = 256;

// ---------------------------------------------------------------- bucket keys
//
// A bucket is identified by a string that encodes BOTH the product and the
// employee:
//
//   "driver@example.com"      -> { source: 'rtelogs', email: 'driver@example.com', key }
//   "zms:driver@example.com"  -> { source: 'zms',     email: 'driver@example.com', key }
//
// Keeping the email inside the key means one lookup still resolves the employee
// record for both, while the two mark SETS stay physically separate (their
// driver ids come from different systems and must never merge or be compared
// against the same index).
const ZMS_BUCKET_PREFIX = 'zms:';

/** Build the bucket key for a product + employee email. */
function bucketKeyFor(email, source = 'rtelogs') {
  const base = String(email || '').trim().toLowerCase();
  if (!base) return '';
  return source === 'zms' ? `${ZMS_BUCKET_PREFIX}${base}` : base;
}

/**
 * Split a bucket key into its product and employee email.
 * Returns { key, source, email }. `source` is 'zms' or 'rtelogs'; `email` is
 * the employee email (never the prefixed form) so callers can look staff up.
 */
function bucketIdentity(key) {
  const raw = typeof key === 'string' ? key : String(key == null ? '' : key);
  if (raw.startsWith(ZMS_BUCKET_PREFIX)) {
    return { key: raw, source: 'zms', email: raw.slice(ZMS_BUCKET_PREFIX.length) };
  }
  return { key: raw, source: 'rtelogs', email: raw };
}

/**
 * LEGACY MIGRATION: before ZMS had its own bucket, a ZMS mark set was pushed
 * into the employee's RTELOGS bucket, distinguished only by the "zms:" driver
 * key prefix. That left Rtelogs buckets full of ZMS driver keys (every one of
 * them an orphan against the Rtelogs index).
 *
 * splitLegacyZmsMarks(marks) returns { rtelogs, zms } - the two sets separated
 * by driver-key prefix. Callers use it to move the ZMS keys into the proper
 * "zms:<email>" bucket. Pure; never mutates its input.
 */
function splitLegacyZmsMarks(marks) {
  const rtelogs = {};
  const zms = {};
  for (const [markKey, bucket] of Object.entries(isPlainObject(marks) ? marks : {})) {
    if (markKey.startsWith('zms:')) zms[markKey] = bucket;
    else rtelogs[markKey] = bucket;
  }
  return { rtelogs, zms };
}

/**
 * One-shot migration: move every legacy "zms:" driver key out of its employee's
 * RTELOGS bucket and into that employee's ZMS bucket.
 *
 * Before ZMS had its own bucket, a ZMS mark set was pushed into the employee's
 * Rtelogs bucket, told apart only by the "zms:" driver-key prefix. Those keys
 * are orphans against the Rtelogs index, so they polluted the admin orphan
 * report until someone opened their panel (the lazy self-heal).
 *
 * @param {Array} employees  the config directory (for the zmsEmail mapping)
 * @param {object} opts      { dryRun, by, actorDetail }
 * @returns {{ ok, dryRun, migrated: Array, skipped: Array, totalMoved }}
 *   migrated: [{ employee, from, to, moved }]  - buckets that had ZMS keys
 *   skipped:  [{ employee, reason, moved }]    - keys left where they were
 *
 * Idempotent: a second run finds nothing to move.
 */
function migrateLegacyZms(employees, { dryRun = false, by = 'admin', actorDetail = null } = {}) {
  const store = load();
  const migrated = [];
  const skipped = [];
  let totalMoved = 0;

  for (const [bucketKey, bucket] of Object.entries(store)) {
    if (bucketKey === '$meta' || !isPlainObject(bucket) || !isPlainObject(bucket.marks)) continue;
    // Only RTELOGS buckets can hold legacy ZMS keys.
    if (bucketIdentity(bucketKey).source !== 'rtelogs') continue;

    const split = splitLegacyZmsMarks(bucket.marks);
    const moved = Object.keys(split.zms).length;
    if (!moved) continue;

    // The ZMS bucket is keyed by the employee's ZMS EMAIL, which is usually a
    // different address from the Rtelogs one.
    const employee = employeeForBucket(employees, bucketKey);
    const zmsEmail =
      employee && typeof employee.zmsEmail === 'string' && employee.zmsEmail.trim()
        ? employee.zmsEmail.trim().toLowerCase()
        : null;

    if (!zmsEmail) {
      skipped.push({
        employee: bucketKey,
        name: (employee && employee.name) || null,
        moved,
        reason: 'no zmsEmail linked - keys left in place so no data is lost',
      });
      continue;
    }

    const toKey = bucketKeyFor(zmsEmail, 'zms');
    const existing = store[toKey];
    // Never clobber ZMS marks that are already there: the existing bucket wins.
    const merged = {
      ...(existing && isPlainObject(existing.marks) ? existing.marks : {}),
      ...split.zms,
    };

    migrated.push({ employee: bucketKey, name: (employee && employee.name) || null, from: bucketKey, to: toKey, moved });
    totalMoved += moved;

    if (dryRun) continue;

    putMarks(toKey, merged, { by, actorDetail: actorDetail || `migration from ${bucketKey}` });
    // Re-read: putMarks may have re-ordered/normalized the object.
    const fresh = getBucket(bucketKey);
    const freshSplit = splitLegacyZmsMarks(fresh ? fresh.marks : {});
    putMarks(bucketKey, freshSplit.rtelogs, { by, actorDetail: 'legacy zms keys moved out' });
  }

  return { ok: true, dryRun, migrated, skipped, totalMoved };
}

/** The employee who owns a bucket: match on `email` (Rtelogs) or `zmsEmail`. */
function employeeForBucket(employees, key) {
  const { source, email } = bucketIdentity(key);
  const list = Array.isArray(employees) ? employees : [];
  const field = source === 'zms' ? 'zmsEmail' : 'email';
  const hit = list.find(
    (e) => e && typeof e[field] === 'string' && e[field].trim().toLowerCase() === email
  );
  if (hit) return hit;
  // Fall back to the other link so an employee whose ZMS mail is not set still
  // shows a name when the addresses happen to match.
  return (
    list.find(
      (e) =>
        e &&
        ((typeof e.email === 'string' && e.email.trim().toLowerCase() === email) ||
          (typeof e.zmsEmail === 'string' && e.zmsEmail.trim().toLowerCase() === email))
    ) || null
  );
}

function ensureDataDir() {
  if (!fs.existsSync(DATA_DIR)) fs.mkdirSync(DATA_DIR, { recursive: true });
}

let cache = null;

function emptyStore() {
  return { $meta: { lastPrune: null } };
}

function isPlainObject(v) {
  return !!v && typeof v === 'object' && !Array.isArray(v);
}

function normalizeHistory(raw) {
  if (!Array.isArray(raw)) return [];
  return raw
    .filter((h) => h && typeof h === 'object')
    .map((h) => ({
      at: typeof h.at === 'string' ? h.at : null,
      revision: Number.isFinite(h.revision) ? h.revision : null,
      action: typeof h.action === 'string' ? h.action.slice(0, 24) : 'unknown',
      driverCount: Number.isFinite(h.driverCount) ? h.driverCount : null,
      markCount: Number.isFinite(h.markCount) ? h.markCount : null,
      // Additive delta fields (older entries simply lack them -> null).
      added: Number.isFinite(h.added) ? h.added : null,
      removed: Number.isFinite(h.removed) ? h.removed : null,
      addedDrivers: Number.isFinite(h.addedDrivers) ? h.addedDrivers : null,
      removedDrivers: Number.isFinite(h.removedDrivers) ? h.removedDrivers : null,
      by: typeof h.by === 'string' ? h.by.slice(0, 254) : null,
      actorDetail: typeof h.actorDetail === 'string' ? h.actorDetail.slice(0, 254) : null,
    }))
    .slice(-MAX_HISTORY);
}

function normalizeBucket(raw) {
  if (!isPlainObject(raw)) return null;
  return {
    marks: isPlainObject(raw.marks) ? raw.marks : {},
    updatedAt: typeof raw.updatedAt === 'string' ? raw.updatedAt : null,
    revision: Number.isFinite(raw.revision) && raw.revision >= 0 ? Math.floor(raw.revision) : 0,
    history: normalizeHistory(raw.history),
  };
}

function normalize(input) {
  const base = emptyStore();
  if (!input || typeof input !== 'object' || Array.isArray(input)) return base;

  const out = { ...base };
  for (const [key, value] of Object.entries(input)) {
    if (key === '$meta') {
      if (isPlainObject(value) && isPlainObject(value.lastPrune)) {
        out.$meta = {
          lastPrune: {
            at: typeof value.lastPrune.at === 'string' ? value.lastPrune.at : null,
            days: Number.isFinite(value.lastPrune.days) ? value.lastPrune.days : null,
            pruned: Array.isArray(value.lastPrune.pruned) ? value.lastPrune.pruned.filter((e) => typeof e === 'string') : [],
            by: typeof value.lastPrune.by === 'string' ? value.lastPrune.by.slice(0, 254) : null,
          },
        };
      }
      continue;
    }
    const bucket = normalizeBucket(value);
    if (bucket) out[key.toLowerCase()] = bucket;
  }
  return out;
}

function load() {
  if (cache) return cache;
  ensureDataDir();
  if (!fs.existsSync(MARKS_FILE)) {
    cache = emptyStore();
    return cache;
  }
  try {
    const raw = fs.readFileSync(MARKS_FILE, 'utf8');
    cache = normalize(JSON.parse(raw));
  } catch (e) {
    const backup = `${MARKS_FILE}.corrupt-${Date.now()}`;
    try {
      fs.renameSync(MARKS_FILE, backup);
      console.error(`[marks] location-marks.json was unreadable (${e.message}); moved to ${path.basename(backup)}`);
    } catch {}
    cache = emptyStore();
  }
  return cache;
}

function save(store) {
  ensureDataDir();
  const tmp = `${MARKS_FILE}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(store, null, 2), 'utf8');
  fs.renameSync(tmp, MARKS_FILE);
  cache = store;
  return store;
}

// Tests only: drop the in-memory cache so the file is re-read from disk.
function reload() {
  cache = null;
  return load();
}

// ---------------------------------------------------------------- validation

function validateItem(uid, itemId, val) {
  // Legacy form: the very first Location Review versions stored the bare
  // state string. Reading still supports it, so importing/restoring an old
  // export must not be rejected here.
  if (typeof val === 'string') {
    if (val !== 'ok' && val !== 'alarm') {
      return `driver "${uid}" item "${itemId}": state must be "ok" or "alarm".`;
    }
    return null;
  }
  if (!isPlainObject(val)) {
    return `driver "${uid}" item "${itemId}": mark must be an object or a state string.`;
  }
  if (val.s !== 'ok' && val.s !== 'alarm') {
    return `driver "${uid}" item "${itemId}": s must be "ok" or "alarm".`;
  }
  if (val.t !== undefined && val.t !== null && (typeof val.t !== 'string' || val.t.length > 40)) {
    return `driver "${uid}" item "${itemId}": t must be a string of at most 40 characters.`;
  }
  if (
    val.ms !== undefined &&
    val.ms !== null &&
    !(Number.isFinite(val.ms) && Number.isInteger(val.ms) && val.ms >= 0 && val.ms <= MS_MAX)
  ) {
    return `driver "${uid}" item "${itemId}": ms must be a millisecond timestamp (13 digits or fewer).`;
  }
  return null;
}

/**
 * Light shape validation of a locationReviewMarks-shaped object. The content
 * stays opaque (itemId semantics are the extension's business); only the
 * envelope is checked so junk cannot be written to disk.
 * Returns { ok, marks } or { ok: false, error, oversized? }.
 */
function validateMarks(marks) {
  if (marks === undefined || marks === null) return { ok: false, error: 'marks is required.' };
  if (!isPlainObject(marks)) return { ok: false, error: 'marks must be a JSON object.' };

  let bytes;
  try {
    bytes = JSON.stringify(marks).length;
  } catch {
    return { ok: false, error: 'marks is not JSON-serializable.' };
  }
  if (bytes > MAX_MARKS_BYTES) {
    return { ok: false, error: `marks too large (${bytes} bytes; limit ${MAX_MARKS_BYTES}).`, oversized: true };
  }

  for (const [uid, bucket] of Object.entries(marks)) {
    if (uid === '__meta') {
      return { ok: false, error: '"__meta" is reserved and cannot be used as a driverUid.' };
    }
    if (typeof uid !== 'string' || !uid || uid.length > MAX_KEY_CHARS) {
      return { ok: false, error: `driverUid keys must be 1-${MAX_KEY_CHARS} characters (got ${uid ? uid.length : 0}).` };
    }
    if (!isPlainObject(bucket)) {
      return { ok: false, error: `driver "${uid}": bucket must be an object.` };
    }
    for (const [itemId, val] of Object.entries(bucket)) {
      if (itemId === '__meta') {
        if (!isPlainObject(val)) {
          return { ok: false, error: `driver "${uid}": __meta must be an object.` };
        }
        if (
          val.at !== undefined &&
          val.at !== null &&
          !(Number.isFinite(val.at) && Number.isInteger(val.at) && val.at >= 0 && val.at <= MS_MAX)
        ) {
          return { ok: false, error: `driver "${uid}": __meta.at must be a millisecond timestamp.` };
        }
        if (
          val.markKey !== undefined &&
          val.markKey !== null &&
          (typeof val.markKey !== 'string' || val.markKey.length > MAX_KEY_CHARS)
        ) {
          return { ok: false, error: `driver "${uid}": __meta.markKey must be a string of at most ${MAX_KEY_CHARS} characters.` };
        }
        continue;
      }
      if (typeof itemId !== 'string' || !itemId || itemId.length > MAX_KEY_CHARS) {
        return { ok: false, error: `driver "${uid}": itemId keys must be 1-${MAX_KEY_CHARS} characters.` };
      }
      const err = validateItem(uid, itemId, val);
      if (err) return { ok: false, error: err };
    }
  }
  return { ok: true, marks };
}

// -------------------------------------------------------------------- counts

function countBucket(marks) {
  let driverCount = 0;
  let markCount = 0;
  for (const bucket of Object.values(marks || {})) {
    if (!isPlainObject(bucket)) continue;
    const items = Object.keys(bucket).filter((k) => k !== '__meta');
    if (items.length) driverCount += 1;
    markCount += items.length;
  }
  return { driverCount, markCount };
}

/**
 * Item-level identity set: driverUid + itemId composite. Used for the cheap
 * before/after delta on each history entry.
 */
function itemIdSet(marks) {
  const set = new Set();
  for (const [uid, bucket] of Object.entries(marks || {})) {
    if (!isPlainObject(bucket)) continue;
    for (const itemId of Object.keys(bucket)) {
      if (itemId === '__meta') continue;
      set.add(`${uid}\u0000${itemId}`);
    }
  }
  return set;
}

function driverKeySet(marks) {
  const set = new Set();
  for (const [uid, bucket] of Object.entries(marks || {})) {
    if (!isPlainObject(bucket)) continue;
    if (Object.keys(bucket).some((k) => k !== '__meta')) set.add(uid);
  }
  return set;
}

function setDelta(prev, next) {
  let added = 0;
  let removed = 0;
  for (const v of next) if (!prev.has(v)) added += 1;
  for (const v of prev) if (!next.has(v)) removed += 1;
  return { added, removed };
}

/**
 * Append a history entry. `prevMarks` is the marks object BEFORE the write, so
 * the delta can be computed by set difference. Callers that don't pass it get
 * null deltas (e.g. legacy restores where the prior state is unknown).
 */
function recordHistory(bucket, { action, by, actorDetail, prevMarks }) {
  const { driverCount, markCount } = countBucket(bucket.marks);
  const entry = {
    at: new Date().toISOString(),
    revision: bucket.revision,
    action,
    driverCount,
    markCount,
    by: by || null,
  };
  if (actorDetail != null) entry.actorDetail = String(actorDetail).slice(0, 254);
  if (prevMarks !== undefined) {
    const itemDelta = setDelta(itemIdSet(prevMarks), itemIdSet(bucket.marks));
    const driverDelta = setDelta(driverKeySet(prevMarks), driverKeySet(bucket.marks));
    entry.added = itemDelta.added;
    entry.removed = itemDelta.removed;
    entry.addedDrivers = driverDelta.added;
    entry.removedDrivers = driverDelta.removed;
  }
  bucket.history.push(entry);
  if (bucket.history.length > MAX_HISTORY) {
    bucket.history.splice(0, bucket.history.length - MAX_HISTORY);
  }
}

// ---------------------------------------------------------------------- API

function getBucket(email) {
  const key = String(email || '').toLowerCase();
  return load()[key] || null;
}

/**
 * Full replace of one employee's marks. Bumps the per-email revision, stamps
 * updatedAt and records a history entry (capped FIFO at MAX_HISTORY).
 *
 * The history entry now carries an item/driver delta versus the previous
 * state. A caller may pass a richer actor:
 *   by:          short actor string (kept as-is for compatibility)
 *   actorDetail: optional extra context, stored alongside `by`
 * e.g. putMarks(email, marks, { by: 'session:ab12cd34', actorDetail: 'admin UI push' })
 */
function putMarks(email, marks, { action = 'push', by = null, actorDetail = null } = {}) {
  const key = String(email || '').toLowerCase();
  const store = load();
  const bucket = store[key] || { marks: {}, updatedAt: null, revision: 0, history: [] };
  const prevMarks = bucket.marks;
  bucket.marks = isPlainObject(marks) ? marks : {};
  bucket.revision = (bucket.revision || 0) + 1;
  bucket.updatedAt = new Date().toISOString();
  recordHistory(bucket, { action, by, actorDetail, prevMarks });
  store[key] = bucket;
  save(store);
  const counts = countBucket(bucket.marks);
  return { revision: bucket.revision, updatedAt: bucket.updatedAt, ...counts };
}

/** Admin wipe: empty the marks, keep the bucket (history survives). */
function wipe(email, { by = 'admin', actorDetail = null } = {}) {
  const key = String(email || '').toLowerCase();
  const store = load();
  const bucket = store[key];
  if (!bucket) return null;
  const prevMarks = bucket.marks;
  bucket.marks = {};
  bucket.revision = (bucket.revision || 0) + 1;
  bucket.updatedAt = new Date().toISOString();
  recordHistory(bucket, { action: 'wipe', by, actorDetail, prevMarks });
  save(store);
  return { revision: bucket.revision, updatedAt: bucket.updatedAt };
}

/** Admin restore: same as putMarks but always recorded with by='admin'. */
function restore(email, marks, { by = 'admin', actorDetail = null } = {}) {
  return putMarks(email, marks, { action: 'admin', by, actorDetail });
}

/**
 * Gardener's tool: delete every bucket not updated within `days`.
 * Deleted buckets take their history with them; what was pruned is recorded
 * under $meta.lastPrune so admin clients can show the last sweep.
 */
function pruneOlderThan(days, { by = 'admin' } = {}) {
  const d = Math.max(1, Math.min(3650, Math.floor(Number(days) || 0)));
  const cutoff = Date.now() - d * 24 * 60 * 60 * 1000;
  const store = load();
  const pruned = [];
  for (const [email, bucket] of Object.entries(store)) {
    if (email === '$meta') continue;
    const at = Date.parse(bucket.updatedAt || '') || 0;
    if (at && at < cutoff) {
      delete store[email];
      pruned.push(email);
    }
  }
  store.$meta = {
    ...(store.$meta || {}),
    lastPrune: { at: new Date().toISOString(), days: d, pruned, by },
  };
  save(store);
  return { pruned, days: d };
}

/**
 * Newest mark timestamp for one driver bucket: max `ms` across its items,
 * falling back to `__meta.at`. Returns 0 when the bucket has no usable time.
 */
function newestMarkAt(bucket) {
  if (!isPlainObject(bucket)) return 0;
  let newest = 0;
  for (const [k, v] of Object.entries(bucket)) {
    if (k === '__meta') continue;
    const ms = isPlainObject(v) && Number.isFinite(v.ms) ? v.ms : 0;
    if (ms > newest) newest = ms;
  }
  if (!newest && isPlainObject(bucket.__meta) && Number.isFinite(bucket.__meta.at)) {
    newest = bucket.__meta.at;
  }
  return newest;
}

function staleDriverCount(marks, ttlMs = 8 * 24 * 60 * 60 * 1000) {
  const now = Date.now();
  let n = 0;
  for (const bucket of Object.values(marks || {})) {
    if (!isPlainObject(bucket)) continue;
    const items = Object.keys(bucket).filter((k) => k !== '__meta');
    if (!items.length) continue;
    const at = newestMarkAt(bucket);
    if (at && now - at > ttlMs) n += 1;
  }
  return n;
}

/**
 * Compute which driver buckets inside ONE employee bucket are stale (newest
 * mark older than `cutoff`). Pure: never mutates or saves. Returns
 * { removed: [markKey], kept }. Shared by pruneDrivers() and
 * pruneDriversAll() so the two cannot drift.
 */
function planDriverPrune(bucket, cutoff) {
  const removed = [];
  let kept = 0;
  for (const [markKey, driverBucket] of Object.entries((bucket && bucket.marks) || {})) {
    if (!isPlainObject(driverBucket)) {
      kept += 1;
      continue;
    }
    const items = Object.keys(driverBucket).filter((k) => k !== '__meta');
    if (!items.length) {
      kept += 1;
      continue;
    }
    const at = newestMarkAt(driverBucket);
    if (at && at < cutoff) removed.push(markKey);
    else kept += 1;
  }
  return { removed, kept };
}

/** Apply a computed prune plan to a bucket in place. Returns nothing. */
function applyDriverPrune(bucket, removed, { by, actorDetail }) {
  const nextMarks = {};
  for (const [markKey, driverBucket] of Object.entries(bucket.marks || {})) {
    if (!removed.includes(markKey)) nextMarks[markKey] = driverBucket;
  }
  const prevMarks = bucket.marks;
  bucket.marks = nextMarks;
  bucket.revision = (bucket.revision || 0) + 1;
  bucket.updatedAt = new Date().toISOString();
  recordHistory(bucket, { action: 'prune-drivers', by, actorDetail, prevMarks });
}

/**
 * Per-driver prune. Removes driver buckets inside an employee's marks whose
 * newest mark is older than `ttlDays`.
 *
 * TTL is judged PER DRIVER BUCKET by its newest mark (max item `ms`, else
 * `__meta.at`) - never per item - so a bucket that still holds a recent alarm
 * is never destroyed just because some older items sit beside it.
 *
 * Emits a revision bump + a history entry ONLY when something is actually
 * removed; an empty sweep is a strict no-op (no revision bump, no save).
 */
function pruneDrivers(email, { ttlDays, dryRun = false, by = 'admin', actorDetail = null } = {}) {
  const key = String(email || '').toLowerCase();
  const days = Number(ttlDays);
  if (!Number.isFinite(days) || days <= 0) {
    return { ok: false, error: 'ttlDays must be a positive finite number.' };
  }
  const ttlMs = days * 24 * 60 * 60 * 1000;
  const cutoff = Date.now() - ttlMs;

  const store = load();
  const bucket = store[key];
  if (!bucket) {
    return { ok: true, email: key, removed: [], kept: 0, dryRun: !!dryRun };
  }

  const { removed, kept } = planDriverPrune(bucket, cutoff);

  if (dryRun || !removed.length) {
    return { ok: true, email: key, removed, kept, dryRun: !!dryRun };
  }

  applyDriverPrune(bucket, removed, { by, actorDetail });
  save(store);

  return { ok: true, email: key, removed, kept, dryRun: false, revision: bucket.revision, updatedAt: bucket.updatedAt };
}

/**
 * Prune driver buckets across ALL employee buckets in ONE load/save cycle.
 * pruneDrivers() persists per employee, so calling it in a loop rewrote the
 * whole marks file once per bucket; this does all the work in memory and saves
 * once. Returns one result per employee that had at least one removal (or every
 * bucket when `dryRun` is set).
 */
function pruneDriversAll({ ttlDays, dryRun = false, by = 'admin', actorDetail = null } = {}) {
  const days = Number(ttlDays);
  if (!Number.isFinite(days) || days <= 0) {
    return { ok: false, error: 'ttlDays must be a positive finite number.' };
  }
  const ttlMs = days * 24 * 60 * 60 * 1000;
  const cutoff = Date.now() - ttlMs;
  const store = load();

  const results = [];
  let changed = false;
  for (const email of Object.keys(store)) {
    if (email === '$meta') continue;
    const bucket = store[email];
    if (!bucket || !isPlainObject(bucket)) continue;
    const { removed, kept } = planDriverPrune(bucket, cutoff);
    if (!removed.length && !dryRun) continue;
    if (!dryRun && removed.length) {
      applyDriverPrune(bucket, removed, { by, actorDetail });
      changed = true;
    }
    results.push({
      ok: true,
      email,
      removed,
      kept,
      dryRun: !!dryRun,
      ...(dryRun ? {} : { revision: bucket.revision, updatedAt: bucket.updatedAt }),
    });
  }

  if (changed) save(store);
  return { ok: true, results, removedTotal: results.reduce((n, r) => n + r.removed.length, 0), dryRun: !!dryRun };
}

/**
 * Admin summary rows (one per BUCKET) joined against the employees directory,
 * plus totals for the overview cards. Sorted newest-updated first.
 *
 * An employee can own two buckets (Rtelogs + ZMS). Each row carries `source`
 * and `email` so the UI can group them under one person while still showing the
 * two mark sets separately.
 */
function statusRows(employees) {
  const store = load();

  const rows = [];
  for (const [bucketKey, bucket] of Object.entries(store)) {
    if (bucketKey === '$meta') continue;
    const { driverCount, markCount } = countBucket(bucket.marks);
    const updatedAtMs = Date.parse(bucket.updatedAt || '') || 0;
    const identity = bucketIdentity(bucketKey);
    const employee = employeeForBucket(employees, bucketKey);
    const last = bucket.history[bucket.history.length - 1] || null;
    rows.push({
      // `email` stays the BUCKET KEY (callers use it to address the bucket);
      // `employeeEmail` is the clean address the staff record is keyed by.
      email: bucketKey,
      employeeEmail: identity.email,
      source: identity.source,
      name: (employee && employee.name) || null,
      // The stable cross-product join key. Two buckets for one person can have
      // DIFFERENT emails (their Rtelogs and ZMS logins), so grouping by email
      // would show them as two people.
      operatorId: (employee && employee.operatorId != null) ? String(employee.operatorId) : null,
      internalId: (employee && employee.internalId) || null,
      driverCount,
      markCount,
      revision: bucket.revision,
      updatedAt: bucket.updatedAt,
      ageDays: updatedAtMs ? Math.max(0, Math.floor((Date.now() - updatedAtMs) / 86400000)) : null,
      bytes: JSON.stringify(bucket.marks || {}).length,
      staleDrivers: staleDriverCount(bucket.marks),
      historyCount: bucket.history.length,
      lastAction: last ? { action: last.action, by: last.by, at: last.at } : null,
      // Tiny per-bucket activity trend for clients (oldest -> newest).
      trend: bucket.history.slice(-20).map((h) => (Number.isFinite(h.markCount) ? h.markCount : 0)),
    });
  }
  rows.sort((a, b) => (Date.parse(b.updatedAt || '') || 0) - (Date.parse(a.updatedAt || '') || 0));

  const withMarks = rows.filter((r) => r.markCount > 0);
  const totals = {
    employeesWithMarks: withMarks.length,
    buckets: rows.length,
    marks: rows.reduce((n, r) => n + r.markCount, 0),
    drivers: rows.reduce((n, r) => n + r.driverCount, 0),
    bytes: rows.reduce((n, r) => n + r.bytes, 0),
    oldest: rows.reduce(
      (acc, r) => (!acc || (r.updatedAt && Date.parse(r.updatedAt) < Date.parse(acc))) ? r.updatedAt : acc,
      null
    ),
    newest: rows.reduce(
      (acc, r) => (!acc || (r.updatedAt && Date.parse(r.updatedAt) > Date.parse(acc))) ? r.updatedAt : acc,
      null
    ),
  };
  return { rows, totals, lastPrune: (load().$meta && load().$meta.lastPrune) || null };
}

function historyOf(email) {
  const bucket = getBucket(email);
  if (!bucket) return null;
  // Newest first for the timeline view.
  return bucket.history.slice().reverse();
}

/**
 * Combined export (one JSON file with every employee's bucket).
 * Full buckets on purpose - this is the admin's backup/restore artifact.
 */
function exportAll() {
  const store = load();
  const out = {};
  for (const [email, bucket] of Object.entries(store)) {
    if (email === '$meta') continue;
    out[email] = { marks: bucket.marks, updatedAt: bucket.updatedAt, revision: bucket.revision, history: bucket.history };
  }
  return {
    ok: true,
    app: 'eld-tools-config-server',
    kind: 'location-review-marks',
    exportedAt: new Date().toISOString(),
    employees: out,
  };
}

// ------------------------------------------------------- driver-index join
//
// The driver index (drivers-index.json, built by index-crawler.js) keys its
// drivers by plain 36-char lowercase UUIDs. Marks buckets, however, are keyed
// by whatever driverUid the client sent: production data is ~89% plain UUIDs
// and ~10% 73-char compound keys `uuidA:uuidB` where only the TRAILING uuid
// matches an index uid. `normalizeDriverKey` bridges the two key spaces.

/**
 * normalizeDriverKey(key): resolve a MARKS DRIVER key to an index lookup value.
 *   - trim the key
 *   - if it contains ':', take everything after the LAST colon
 *   - validate that the result is UUID-shaped
 *   - return { key, normalized, compound, source }
 *
 * ZMS driver ids are plain numbers scoped to a ZMS company, and no Rtelogs
 * driver-index entry can ever describe them. They are therefore reported with
 * source: 'zms' and `lookup: false`, which tells the admin views "this is a
 * real, resolvable row - just not from this index" instead of counting it as
 * an orphan. The raw key is still returned as `normalized` when nothing valid
 * is found, so callers can show unmatched keys without losing the original.
 */
function normalizeDriverKey(key) {
  const raw = typeof key === 'string' ? key : String(key == null ? '' : key);
  const trimmed = raw.trim();
  const zms = /^zms:(\d+):(\d+)$/.exec(trimmed);
  if (zms) {
    return {
      key: raw,
      normalized: trimmed,
      compound: true,
      source: 'zms',
      // Not resolvable through drivers-index.json; callers must not mark it orphan.
      lookup: false,
      zmsCompanyId: zms[1],
      zmsDriverId: zms[2],
    };
  }
  const colon = trimmed.lastIndexOf(':');
  const compound = colon !== -1;
  const candidate = compound ? trimmed.slice(colon + 1).trim() : trimmed;
  const normalized = UUID_RE.test(candidate) ? candidate.toLowerCase() : trimmed;
  return { key: raw, normalized, compound, source: 'rtelogs', lookup: true };
}

// Tiny mtime-keyed index cache: read+parse the 139 KB index at most once per
// file version. Tolerates a missing/corrupt file (returns an empty resolver).
let indexCache = { mtimeMs: null, map: null };

function loadDriverIndex() {
  let mtimeMs = null;
  try {
    mtimeMs = fs.statSync(INDEX_FILE).mtimeMs;
  } catch {
    // No index yet: resolve nothing.
    indexCache = { mtimeMs: null, map: new Map() };
    return indexCache.map;
  }
  if (indexCache.mtimeMs === mtimeMs && indexCache.map) return indexCache.map;

  const map = new Map();
  try {
    const idx = JSON.parse(fs.readFileSync(INDEX_FILE, 'utf8'));
    const companies = (idx && idx.companies) || [];
    for (const company of companies) {
      if (!company || typeof company !== 'object') continue;
      const companyName = typeof company.n === 'string' ? company.n : null;
      for (const dr of company.dr || []) {
        if (!Array.isArray(dr) || typeof dr[0] !== 'string') continue;
        const first = typeof dr[1] === 'string' ? dr[1] : '';
        const second = typeof dr[2] === 'string' ? dr[2] : '';
        map.set(dr[0].toLowerCase(), {
          uid: dr[0],
          name: `${first} ${second}`.trim() || null,
          companyUid: company.u || null,
          companyName,
        });
      }
    }
  } catch {
    // Corrupt index: behave as if it were empty (everything is an orphan).
  }
  indexCache = { mtimeMs, map };
  return map;
}

/** Tests only: drop the index cache so the next read re-parses the file. */
function reloadIndex() {
  indexCache = { mtimeMs: null, map: null };
  return loadDriverIndex();
}

/**
 * Per-driver rows for one bucket, joined against the driver index.
 * Returns { ok, email, source, rows, totals }. Never throws on corrupt
 * marks/index. Rows sort by alarmCount desc, then lastMarkAt desc.
 *
 * `email` may be either bucket key form: the plain employee email (Rtelogs) or
 * "zms:<email>" (ZMS). A ZMS bucket's driver ids are ZMS ids, so they are
 * reported resolved (name from the mark itself) instead of being looked up in
 * drivers-index.json - where they could only ever be "orphans".
 */
function detailFor(email) {
  const key = String(email || '').toLowerCase();
  const bucket = getBucket(key);
  const index = loadDriverIndex();
  const bucketSource = bucketIdentity(key).source;

  const rows = [];
  if (bucket) {
    for (const [markKey, driverBucket] of Object.entries(bucket.marks || {})) {
      if (!isPlainObject(driverBucket)) continue;
      const itemIds = Object.keys(driverBucket).filter((k) => k !== '__meta');
      let alarmCount = 0;
      let okCount = 0;
      let lastMarkAt = 0;
      for (const itemId of itemIds) {
        const v = driverBucket[itemId];
        const s = typeof v === 'string' ? v : v && v.s;
        if (s === 'alarm') alarmCount += 1;
        else if (s === 'ok') okCount += 1;
        const ms = isPlainObject(v) && Number.isFinite(v.ms) ? v.ms : 0;
        if (ms > lastMarkAt) lastMarkAt = ms;
      }
      if (!lastMarkAt && isPlainObject(driverBucket.__meta) && Number.isFinite(driverBucket.__meta.at)) {
        lastMarkAt = driverBucket.__meta.at;
      }
      // Only treat a bucket as a driver row when it actually has marks.
      if (!itemIds.length) continue;
      const norm = normalizeDriverKey(markKey);
      // A ZMS driver id is not in drivers-index.json and never will be: report
      // it as its own resolvable row rather than an orphan.
      const isZmsDriver = norm.source === 'zms' || bucketSource === 'zms';
      const hit = isZmsDriver ? null : index.get(norm.normalized) || null;
      rows.push({
        driverUid: norm.normalized,
        markKey,
        source: isZmsDriver ? 'zms' : 'rtelogs',
        name: hit ? hit.name : null,
        company: hit ? hit.companyUid : null,
        companyUid: hit ? hit.companyUid : null,
        companyName: hit ? hit.companyName : null,
        itemCount: itemIds.length,
        alarmCount,
        okCount,
        lastMarkAt: lastMarkAt || null,
        // A ZMS row is NOT an orphan: it belongs to a real ZMS driver we simply
        // do not index here. Only Rtelogs keys that miss the index are orphans.
        orphan: isZmsDriver ? false : !hit,
      });
    }
  }

  rows.sort((a, b) => {
    if (b.alarmCount !== a.alarmCount) return b.alarmCount - a.alarmCount;
    return (b.lastMarkAt || 0) - (a.lastMarkAt || 0);
  });

  const totals = {
    drivers: rows.length,
    driversLinked: rows.filter((r) => !r.orphan).length,
    driversOrphan: rows.filter((r) => r.orphan).length,
    items: rows.reduce((n, r) => n + r.itemCount, 0),
    alarms: rows.reduce((n, r) => n + r.alarmCount, 0),
    lastMarkAt: rows.reduce((acc, r) => (r.lastMarkAt && (!acc || r.lastMarkAt > acc) ? r.lastMarkAt : acc), null),
  };

  return { ok: true, email: key, source: bucketSource, rows, totals };
}

/**
 * Every `s === 'alarm'` item across every employee, joined to the index.
 * Newest first (by item ms, then time string). `limit` caps the result.
 */
function alarmsAcrossAll({ limit = 200 } = {}) {
  const cap = Math.max(1, Math.min(1000, Math.floor(Number(limit) || 200)));
  const store = load();
  const index = loadDriverIndex();
  const rows = [];

  for (const [email, bucket] of Object.entries(store)) {
    if (email === '$meta' || !bucket || !isPlainObject(bucket.marks)) continue;
    const bucketSource = bucketIdentity(email).source;
    for (const [markKey, driverBucket] of Object.entries(bucket.marks)) {
      if (!isPlainObject(driverBucket)) continue;
      const norm = normalizeDriverKey(markKey);
      const isZmsDriver = norm.source === 'zms' || bucketSource === 'zms';
      const hit = isZmsDriver ? null : index.get(norm.normalized) || null;
      for (const [itemId, v] of Object.entries(driverBucket)) {
        if (itemId === '__meta') continue;
        const s = typeof v === 'string' ? v : v && v.s;
        if (s !== 'alarm') continue;
        const ms = isPlainObject(v) && Number.isFinite(v.ms) ? v.ms : 0;
        rows.push({
          email,
          driverUid: norm.normalized,
          source: isZmsDriver ? 'zms' : 'rtelogs',
          driverName: hit ? hit.name : null,
          // `company` stays the NAME here for backward compatibility; the
          // explicit uid/name pair removes the ambiguity.
          company: hit ? hit.companyName : null,
          companyUid: hit ? hit.companyUid : null,
          companyName: hit ? hit.companyName : null,
          itemId,
          time: isPlainObject(v) && typeof v.t === 'string' ? v.t : null,
          ms: ms || null,
        });
      }
    }
  }

  rows.sort((a, b) => (b.ms || 0) - (a.ms || 0));
  return rows.slice(0, cap);
}

/**
 * Data-quality report on the join between marks keys and the driver index.
 * Direct = plain key that hit the index; compound = a `uuidA:uuidB` key (with
 * normalizedMatches = how many of those resolved via the trailing uuid);
 * orphans = keys that resolved to nothing.
 */
function joinReport() {
  const store = load();
  const index = loadDriverIndex();
  const seen = new Map(); // markKey -> { normalized, employees:Set }

  let totalKeys = 0;
  let directMatches = 0;
  let compoundKeys = 0;
  let normalizedMatches = 0;
  // ZMS keys are not orphans - they are simply not in the Rtelogs index. Count
  // them separately so the data-quality report stays meaningful for both.
  let zmsKeys = 0;

  for (const [email, bucket] of Object.entries(store)) {
    if (email === '$meta' || !bucket || !isPlainObject(bucket.marks)) continue;
    const bucketSource = bucketIdentity(email).source;
    for (const [markKey, driverBucket] of Object.entries(bucket.marks)) {
      if (!isPlainObject(driverBucket)) continue;
      const items = Object.keys(driverBucket).filter((k) => k !== '__meta');
      if (!items.length) continue;
      totalKeys += 1;
      const norm = normalizeDriverKey(markKey);
      if (norm.source === 'zms' || bucketSource === 'zms') {
        zmsKeys += 1;
        continue;
      }
      const hit = index.get(norm.normalized);
      if (norm.compound) {
        compoundKeys += 1;
        if (hit) normalizedMatches += 1;
      } else if (hit) {
        directMatches += 1;
      }
      if (!hit) {
        const rec = seen.get(markKey) || { markKey, normalized: norm.normalized, employees: new Set() };
        rec.employees.add(email);
        seen.set(markKey, rec);
      }
    }
  }

  return {
    ok: true,
    totalKeys,
    directMatches,
    compoundKeys,
    normalizedMatches,
    zmsKeys,
    orphans: [...seen.values()].map((r) => ({
      markKey: r.markKey,
      normalized: r.normalized,
      employeeCount: r.employees.size,
    })),
  };
}

/** Cheap change token for a per-email GET (hash of identity + revision). */
function etagFor(email, revision, updatedAt) {
  const crypto = require('crypto');
  const h = crypto
    .createHash('sha1')
    .update(`${String(email).toLowerCase()}|${revision}|${updatedAt || ''}`)
    .digest('hex')
    .slice(0, 24);
  return `"${h}"`;
}

module.exports = {
  EMAIL_RE,
  MAX_HISTORY,
  MAX_KEY_CHARS,
  MAX_MARKS_BYTES,
  MARKS_FILE,
  INDEX_FILE,
  DATA_DIR,
  load,
  reload,
  save,
  getBucket,
  putMarks,
  wipe,
  restore,
  pruneOlderThan,
  pruneDrivers,
  pruneDriversAll,
  validateMarks,
  countBucket,
  statusRows,
  historyOf,
  exportAll,
  etagFor,
  emptyStore,
  // bucket-key helpers (one employee, one bucket per product)
  ZMS_BUCKET_PREFIX,
  bucketKeyFor,
  bucketIdentity,
  employeeForBucket,
  splitLegacyZmsMarks,
  migrateLegacyZms,
  // join / data-quality additions
  normalizeDriverKey,
  loadDriverIndex,
  reloadIndex,
  detailFor,
  alarmsAcrossAll,
  joinReport,
  newestMarkAt,
  staleDriverCount,
};
