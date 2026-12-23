'use strict';


const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const { DATA_DIR } = require('./paths');
const recoveries = require('./recoveries');
const auditStore = require('./audit-store');
// Legacy single-file store. On load it is migrated into MARKS_DIR (one JSON per
// employee bucket) and moved to backups/ so nothing is lost.
const MARKS_FILE = path.join(DATA_DIR, 'location-marks.json');
const MARKS_DIR = path.join(DATA_DIR, 'location-marks');
const MARKS_META_FILE = path.join(MARKS_DIR, '_meta.json');
const INDEX_FILE = path.join(DATA_DIR, 'drivers-index.json');

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const MAX_HISTORY = 50;
const MARK_RETENTION_DAYS = 9;
const MAX_MARKS_BYTES = 2 * 1024 * 1024;
const MS_MAX = 9999999999999;
const MAX_KEY_CHARS = 256;

const ZMS_BUCKET_PREFIX = 'zms:';

function bucketKeyFor(email, source = 'rtelogs') {
  const base = String(email || '').trim().toLowerCase();
  if (!base) return '';
  return source === 'zms' ? `${ZMS_BUCKET_PREFIX}${base}` : base;
}

function bucketIdentity(key) {
  const raw = typeof key === 'string' ? key : String(key == null ? '' : key);
  if (raw.startsWith(ZMS_BUCKET_PREFIX)) {
    return { key: raw, source: 'zms', email: raw.slice(ZMS_BUCKET_PREFIX.length) };
  }
  return { key: raw, source: 'rtelogs', email: raw };
}

function splitLegacyZmsMarks(marks) {
  const rtelogs = {};
  const zms = {};
  for (const [markKey, bucket] of Object.entries(isPlainObject(marks) ? marks : {})) {
    if (markKey.startsWith('zms:')) zms[markKey] = bucket;
    else rtelogs[markKey] = bucket;
  }
  return { rtelogs, zms };
}

function migrateLegacyZms(employees, { dryRun = false, by = 'admin', actorDetail = null } = {}) {
  const store = load();
  const migrated = [];
  const skipped = [];
  let totalMoved = 0;

  for (const [bucketKey, bucket] of Object.entries(store)) {
    if (bucketKey === '$meta' || !isPlainObject(bucket) || !isPlainObject(bucket.marks)) continue;
    if (bucketIdentity(bucketKey).source !== 'rtelogs') continue;

    const split = splitLegacyZmsMarks(bucket.marks);
    const moved = Object.keys(split.zms).length;
    if (!moved) continue;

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
    const merged = {
      ...(existing && isPlainObject(existing.marks) ? existing.marks : {}),
      ...split.zms,
    };

    migrated.push({ employee: bucketKey, name: (employee && employee.name) || null, from: bucketKey, to: toKey, moved });
    totalMoved += moved;

    if (dryRun) continue;

    putMarks(toKey, merged, { by, actorDetail: actorDetail || `migration from ${bucketKey}` });
    const fresh = getBucket(bucketKey);
    const freshSplit = splitLegacyZmsMarks(fresh ? fresh.marks : {});
    putMarks(bucketKey, freshSplit.rtelogs, { by, actorDetail: 'legacy zms keys moved out' });
  }

  return { ok: true, dryRun, migrated, skipped, totalMoved };
}

function employeeForBucket(employees, key) {
  const { source, email } = bucketIdentity(key);
  const list = Array.isArray(employees) ? employees : [];
  const field = source === 'zms' ? 'zmsEmail' : 'email';
  const hit = list.find(
    (e) => e && typeof e[field] === 'string' && e[field].trim().toLowerCase() === email
  );
  if (hit) return hit;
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

function ensureMarksDir() {
  ensureDataDir();
  if (!fs.existsSync(MARKS_DIR)) fs.mkdirSync(MARKS_DIR, { recursive: true });
}

// Deterministic, filesystem-safe (Windows + POSIX) filename for a bucket key.
// The real key is also stored inside the JSON.
function bucketFileName(key) {
  const raw = String(key || '').toLowerCase();
  const slug = raw.replace(/[^a-z0-9._-]+/g, '_').replace(/^[._]+|[._]+$/g, '').slice(0, 48) || 'bucket';
  const hash = crypto.createHash('sha256').update(raw).digest('hex').slice(0, 12);
  return `${slug}_${hash}.json`;
}

function writeJsonAtomic(file, value) {
  const tmp = `${file}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(value, null, 2), 'utf8');
  fs.renameSync(tmp, file);
}

function writeBucketFile(key, bucket) {
  const k = String(key || '').toLowerCase();
  if (!k || k === '$meta') return;
  ensureMarksDir();
  writeJsonAtomic(path.join(MARKS_DIR, bucketFileName(k)), {
    key: k,
    marks: isPlainObject(bucket && bucket.marks) ? bucket.marks : {},
    updatedAt: bucket && typeof bucket.updatedAt === 'string' ? bucket.updatedAt : null,
    revision: bucket && Number.isFinite(bucket.revision) ? Math.floor(bucket.revision) : 0,
    history: Array.isArray(bucket && bucket.history) ? bucket.history : [],
  });
}

function writeMetaFile(store) {
  ensureMarksDir();
  writeJsonAtomic(MARKS_META_FILE, (store && store.$meta) || { lastPrune: null });
}

function listBucketFiles() {
  try {
    return fs.readdirSync(MARKS_DIR).filter((n) => n.endsWith('.json') && n !== '_meta.json');
  } catch {
    return [];
  }
}

function removeBucketFile(key) {
  try {
    fs.unlinkSync(path.join(MARKS_DIR, bucketFileName(key)));
  } catch {}
}

function loadMetaFile() {
  try {
    const parsed = JSON.parse(fs.readFileSync(MARKS_META_FILE, 'utf8'));
    return normalize({ $meta: parsed }).$meta;
  } catch {
    return { lastPrune: null };
  }
}

function migrateLegacyFile(store) {
  if (!fs.existsSync(MARKS_FILE)) return;
  let legacy;
  try {
    legacy = normalize(JSON.parse(fs.readFileSync(MARKS_FILE, 'utf8')));
  } catch (e) {
    console.error(`[marks] legacy location-marks.json is unreadable (${e.message}); leaving it untouched`);
    return;
  }
  let migrated = 0;
  for (const [key, bucket] of Object.entries(legacy)) {
    if (key === '$meta') {
      if ((!store.$meta || !store.$meta.lastPrune) && legacy.$meta && legacy.$meta.lastPrune) {
        store.$meta = legacy.$meta;
      }
      continue;
    }
    if (store[key]) continue;
    store[key] = bucket;
    writeBucketFile(key, bucket);
    migrated += 1;
  }
  writeMetaFile(store);
  let dest = null;
  try {
    const backupDir = path.join(DATA_DIR, 'backups');
    if (!fs.existsSync(backupDir)) fs.mkdirSync(backupDir, { recursive: true });
    const stamp = new Date().toISOString().replace(/[:.]/g, '-');
    dest = path.join(backupDir, `location-marks-legacy-${stamp}.json`);
    fs.renameSync(MARKS_FILE, dest);
  } catch (e) {
    console.error(`[marks] could not move legacy location-marks.json to backups: ${e.message}`);
  }
  console.log(
    `[marks] migrated ${migrated} employee bucket(s) from location-marks.json to ${path.basename(MARKS_DIR)}/` +
      (dest ? ` (legacy kept at backups/${path.basename(dest)})` : '')
  );
}

function load() {
  if (cache) return cache;
  ensureDataDir();
  ensureMarksDir();
  const store = emptyStore();
  store.$meta = loadMetaFile();
  for (const name of listBucketFiles()) {
    const full = path.join(MARKS_DIR, name);
    try {
      const raw = JSON.parse(fs.readFileSync(full, 'utf8'));
      const key = raw && typeof raw.key === 'string' ? raw.key.toLowerCase() : '';
      const bucket = key ? normalizeBucket(raw) : null;
      if (!key || !bucket) throw new Error('missing key or invalid bucket');
      store[key] = bucket;
    } catch (e) {
      const backup = `${full}.corrupt-${Date.now()}`;
      try {
        fs.renameSync(full, backup);
        console.error(`[marks] ${name} was unreadable (${e.message}); moved to ${path.basename(backup)}`);
        recoveries.record({ file: `location-marks/${name}`, reason: e.message });
      } catch {}
    }
  }
  migrateLegacyFile(store);
  cache = store;
  return cache;
}

function saveBucket(key, bucket) {
  const k = String(key || '').toLowerCase();
  writeBucketFile(k, bucket);
  const store = cache || emptyStore();
  store[k] = bucket;
  cache = store;
  return store;
}

// Full-store save kept for restore/admin callers; normal pushes use saveBucket
// and only rewrite one employee's file.
function save(store) {
  ensureMarksDir();
  const next = store && typeof store === 'object' ? store : emptyStore();
  const kept = new Set();
  for (const [key, bucket] of Object.entries(next)) {
    if (key === '$meta' || !isPlainObject(bucket)) continue;
    const k = key.toLowerCase();
    kept.add(k);
    if (k !== key) delete next[key];
    next[k] = bucket;
    writeBucketFile(k, bucket);
  }
  for (const name of listBucketFiles()) {
    const full = path.join(MARKS_DIR, name);
    let key = null;
    try {
      key = String(JSON.parse(fs.readFileSync(full, 'utf8')).key || '').toLowerCase();
    } catch {}
    if (key && !kept.has(key)) {
      try {
        fs.unlinkSync(full);
      } catch {}
    }
  }
  writeMetaFile(next);
  cache = next;
  return next;
}

function reload() {
  cache = null;
  return load();
}


function validateItem(uid, itemId, val) {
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


function itemKeyCount(bucket) {
  return Object.keys(isPlainObject(bucket) ? bucket : {}).filter((k) => k !== '__meta').length;
}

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


function getBucket(email) {
  const key = String(email || '').toLowerCase();
  return load()[key] || null;
}

function putMarks(email, marks, { action = 'push', by = null, actorDetail = null } = {}) {
  const key = String(email || '').toLowerCase();
  const store = load();
  const bucket = store[key] || { marks: {}, updatedAt: null, revision: 0, history: [] };
  const prevMarks = bucket.marks;
  bucket.marks = isPlainObject(marks) ? marks : {};
  bucket.revision = (bucket.revision || 0) + 1;
  bucket.updatedAt = new Date().toISOString();
  recordHistory(bucket, { action, by, actorDetail, prevMarks });
  saveBucket(key, bucket);
  const counts = countBucket(bucket.marks);
  return { revision: bucket.revision, updatedAt: bucket.updatedAt, ...counts };
}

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
  saveBucket(key, bucket);
  return { revision: bucket.revision, updatedAt: bucket.updatedAt };
}

function restore(email, marks, { by = 'admin', actorDetail = null } = {}) {
  return putMarks(email, marks, { action: 'admin', by, actorDetail });
}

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
      removeBucketFile(email);
      pruned.push(email);
    }
  }
  store.$meta = {
    ...(store.$meta || {}),
    lastPrune: { at: new Date().toISOString(), days: d, pruned, by },
  };
  writeMetaFile(store);
  return { pruned, days: d };
}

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
  saveBucket(key, bucket);

  return { ok: true, email: key, removed, kept, dryRun: false, revision: bucket.revision, updatedAt: bucket.updatedAt };
}

function pruneDriversAll({ ttlDays, dryRun = false, by = 'admin', actorDetail = null } = {}) {
  const days = Number(ttlDays);
  if (!Number.isFinite(days) || days <= 0) {
    return { ok: false, error: 'ttlDays must be a positive finite number.' };
  }
  const ttlMs = days * 24 * 60 * 60 * 1000;
  const cutoff = Date.now() - ttlMs;
  const store = load();

  const results = [];
  for (const email of Object.keys(store)) {
    if (email === '$meta') continue;
    const bucket = store[email];
    if (!bucket || !isPlainObject(bucket)) continue;
    const { removed, kept } = planDriverPrune(bucket, cutoff);
    if (!removed.length && !dryRun) continue;
    if (!dryRun && removed.length) {
      applyDriverPrune(bucket, removed, { by, actorDetail });
      saveBucket(email, bucket);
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

  return { ok: true, results, removedTotal: results.reduce((n, r) => n + r.removed.length, 0), dryRun: !!dryRun };
}

function pruneMarksOlderThan(days = MARK_RETENTION_DAYS, { dryRun = false, by = 'system' } = {}) {
  const d = Math.max(1, Math.min(3650, Math.floor(Number(days) || 0)));
  const cutoff = Date.now() - d * 24 * 60 * 60 * 1000;
  const store = load();

  const results = [];
  let removedItems = 0;
  let removedDrivers = 0;

  for (const [bucketKey, bucket] of Object.entries(store)) {
    if (bucketKey === '$meta' || !bucket || !isPlainObject(bucket.marks)) continue;
    const nextMarks = {};
    let bucketRemovedItems = 0;
    let bucketRemovedDrivers = 0;

    for (const [markKey, driverBucket] of Object.entries(bucket.marks)) {
      if (!isPlainObject(driverBucket)) {
        nextMarks[markKey] = driverBucket;
        continue;
      }
      const nextItems = {};
      for (const [itemId, v] of Object.entries(driverBucket)) {
        if (itemId !== '__meta' && isPlainObject(v) && Number.isFinite(v.ms) && v.ms < cutoff) {
          bucketRemovedItems += 1;
          continue;
        }
        nextItems[itemId] = v;
      }
      const keptCount = Object.keys(nextItems).filter((k) => k !== '__meta').length;
      if (keptCount) {
        nextMarks[markKey] = keptCount === itemKeyCount(driverBucket) ? driverBucket : nextItems;
      } else if (itemKeyCount(driverBucket) > 0) {
        bucketRemovedDrivers += 1;
      }
    }

    if (bucketRemovedItems || bucketRemovedDrivers) {
      results.push({ email: bucketKey, removedItems: bucketRemovedItems, removedDrivers: bucketRemovedDrivers });
      removedItems += bucketRemovedItems;
      removedDrivers += bucketRemovedDrivers;
      if (!dryRun) {
        const prevMarks = bucket.marks;
        bucket.marks = nextMarks;
        bucket.revision = (bucket.revision || 0) + 1;
        bucket.updatedAt = new Date().toISOString();
        recordHistory(bucket, { action: 'prune-old', by, actorDetail: `${bucketRemovedItems} item(s) older than ${d}d`, prevMarks });
        saveBucket(bucketKey, bucket);
      }
    }
  }

  if (!dryRun && (removedItems || removedDrivers)) {
    console.log(`[marks] pruned ${removedItems} mark item(s) / ${removedDrivers} driver(s) older than ${d}d across ${results.length} bucket(s)`);
    try {
      auditStore.log({
        at: new Date().toISOString(),
        actor: by || 'system',
        ip: null,
        ua: null,
        action: 'marks.prune',
        target: null,
        summary: `pruned ${removedItems} mark item(s) / ${removedDrivers} driver(s) older than ${d}d across ${results.length} bucket(s)`,
        revision: null,
        outcome: 'ok',
      });
    } catch {}
  }

  return { ok: true, days: d, dryRun: !!dryRun, removedItems, removedDrivers, buckets: results.length, results };
}


function orphanDriverCount(marksObj, bucketSource, index) {
  let count = 0;
  for (const [markKey, driverBucket] of Object.entries(marksObj || {})) {
    if (!isPlainObject(driverBucket)) continue;
    const items = Object.keys(driverBucket).filter((k) => k !== '__meta');
    if (!items.length) continue;
    const norm = normalizeDriverKey(markKey);
    if (norm.source === 'zms' || bucketSource === 'zms') continue;
    if (!index.get(norm.normalized)) count += 1;
  }
  return count;
}

function statusRows(employees) {
  const store = load();
  const index = loadDriverIndex();

  const rows = [];
  for (const [bucketKey, bucket] of Object.entries(store)) {
    if (bucketKey === '$meta') continue;
    const { driverCount, markCount } = countBucket(bucket.marks);
    const updatedAtMs = Date.parse(bucket.updatedAt || '') || 0;
    const identity = bucketIdentity(bucketKey);
    const employee = employeeForBucket(employees, bucketKey);
    const last = bucket.history[bucket.history.length - 1] || null;
    rows.push({
      email: bucketKey,
      employeeEmail: identity.email,
      source: identity.source,
      name: (employee && employee.name) || null,
      operatorId: (employee && employee.operatorId != null) ? String(employee.operatorId) : null,
      internalId: (employee && employee.internalId) || null,
      driverCount,
      markCount,
      revision: bucket.revision,
      updatedAt: bucket.updatedAt,
      ageDays: updatedAtMs ? Math.max(0, Math.floor((Date.now() - updatedAtMs) / 86400000)) : null,
      bytes: JSON.stringify(bucket.marks || {}).length,
      staleDrivers: staleDriverCount(bucket.marks),
      orphanDrivers: orphanDriverCount(bucket.marks, identity.source, index),
      historyCount: bucket.history.length,
      lastAction: last ? { action: last.action, by: last.by, at: last.at } : null,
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
  return bucket.history.slice().reverse();
}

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

let indexCache = { mtimeMs: null, map: null };

function loadDriverIndex() {
  let mtimeMs = null;
  try {
    mtimeMs = fs.statSync(INDEX_FILE).mtimeMs;
  } catch {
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
  }
  indexCache = { mtimeMs, map };
  return map;
}

function reloadIndex() {
  indexCache = { mtimeMs: null, map: null };
  return loadDriverIndex();
}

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
      if (!itemIds.length) continue;
      const norm = normalizeDriverKey(markKey);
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

function joinReport() {
  const store = load();
  const index = loadDriverIndex();
  const seen = new Map();

  let totalKeys = 0;
  let directMatches = 0;
  let compoundKeys = 0;
  let normalizedMatches = 0;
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
  MARK_RETENTION_DAYS,
  MAX_KEY_CHARS,
  MAX_MARKS_BYTES,
  MARKS_FILE,
  MARKS_DIR,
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
  pruneMarksOlderThan,
  pruneDrivers,
  pruneDriversAll,
  validateMarks,
  countBucket,
  statusRows,
  historyOf,
  exportAll,
  etagFor,
  emptyStore,
  ZMS_BUCKET_PREFIX,
  bucketKeyFor,
  bucketIdentity,
  employeeForBucket,
  splitLegacyZmsMarks,
  migrateLegacyZms,
  normalizeDriverKey,
  loadDriverIndex,
  reloadIndex,
  detailFor,
  alarmsAcrossAll,
  joinReport,
  newestMarkAt,
  staleDriverCount,
};
