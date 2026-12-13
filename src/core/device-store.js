'use strict';

// Device enrollment store.
//
// data/devices.json holds public keys only:
//   {
//     schema: 1,
//     pending: [ { requestId, code, publicKeyJwk, fingerprint, label,
//                  userAgent, ip, createdAt, expiresAt, status, deviceId? } ],
//     devices: [ { deviceId, publicKeyJwk, fingerprint, label, employeeEmail,
//                  code, createdAt, lastSeenAt, ip, revokedAt } ]
//   }
//
// Pending requests expire after 10 minutes; at most 32 are kept (oldest
// evicted). Expiry is applied on read. Every write goes to a temp file first,
// then renames over the real file - the same crash-safety rule store.js uses
// for config.json. Secrets are never stored or logged here.

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const { DATA_DIR } = require('./paths');

const DEVICES_FILE = path.join(DATA_DIR, 'devices.json');
const PENDING_TTL_MS = 10 * 60 * 1000;
const MAX_PENDING = 32;
const TERMINAL_RETENTION_MS = 60 * 60 * 1000;
const SEEN_PERSIST_MS = 60 * 1000;
const MAX_LABEL_CHARS = 80;
const BASE32 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';

let cache = null;
const persistedSeen = new Map();

function emptyStore() {
  return { schema: 1, pending: [], devices: [] };
}

function ensureDataDir() {
  if (!fs.existsSync(DATA_DIR)) fs.mkdirSync(DATA_DIR, { recursive: true });
}

function normalizeLabel(value) {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim().slice(0, MAX_LABEL_CHARS);
  return trimmed || null;
}

function publicJwk(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  if (raw.kty !== 'EC' || raw.crv !== 'P-256') return null;
  if (typeof raw.x !== 'string' || typeof raw.y !== 'string') return null;
  if (raw.d != null) return null;
  try {
    const key = crypto.createPublicKey({
      key: { kty: 'EC', crv: 'P-256', x: raw.x, y: raw.y },
      format: 'jwk',
    });
    if (key.asymmetricKeyType !== 'ec') return null;
    const curve = key.asymmetricKeyDetails && key.asymmetricKeyDetails.namedCurve;
    if (curve && curve !== 'prime256v1') return null;
  } catch {
    return null;
  }
  return { kty: 'EC', crv: 'P-256', x: raw.x, y: raw.y };
}

// RFC 7638 thumbprint, then sha256 over that thumbprint string; the first 16
// hex chars are what the admin console displays.
function fingerprintOf(jwk) {
  const thumbInput = JSON.stringify({ crv: jwk.crv, kty: jwk.kty, x: jwk.x, y: jwk.y });
  const thumb = crypto.createHash('sha256').update(thumbInput, 'utf8').digest('base64url');
  return crypto.createHash('sha256').update(thumb, 'utf8').digest('hex').slice(0, 16);
}

function makeCode() {
  const bytes = crypto.randomBytes(16);
  let raw = '';
  for (let i = 0; i < 16; i += 1) raw += BASE32[bytes[i] & 31];
  return `${raw.slice(0, 4)}-${raw.slice(4, 8)}-${raw.slice(8, 12)}-${raw.slice(12, 16)}`;
}

function normalizePending(raw) {
  if (!raw || typeof raw !== 'object') return null;
  const requestId = typeof raw.requestId === 'string' ? raw.requestId : '';
  if (!/^[0-9a-f]{64}$/.test(requestId)) return null;
  const jwk = publicJwk(raw.publicKeyJwk);
  if (!jwk) return null;
  const code = typeof raw.code === 'string' ? raw.code : makeCode();
  const createdAt = typeof raw.createdAt === 'string' ? raw.createdAt : new Date().toISOString();
  const createdMs = Date.parse(createdAt) || Date.now();
  const expiresAt =
    typeof raw.expiresAt === 'string'
      ? raw.expiresAt
      : new Date(createdMs + PENDING_TTL_MS).toISOString();
  const status = ['pending', 'approved', 'denied', 'expired'].includes(raw.status)
    ? raw.status
    : 'pending';
  return {
    requestId,
    code,
    publicKeyJwk: jwk,
    fingerprint: typeof raw.fingerprint === 'string' ? raw.fingerprint : fingerprintOf(jwk),
    label: normalizeLabel(raw.label),
    userAgent: typeof raw.userAgent === 'string' ? raw.userAgent.slice(0, 300) : null,
    ip: typeof raw.ip === 'string' ? raw.ip.slice(0, 64) : null,
    createdAt,
    expiresAt,
    status,
    deviceId: typeof raw.deviceId === 'string' ? raw.deviceId : null,
  };
}

function normalizeDevice(raw) {
  if (!raw || typeof raw !== 'object') return null;
  const deviceId = typeof raw.deviceId === 'string' ? raw.deviceId : '';
  if (!/^dev_[0-9a-f]{16}$/.test(deviceId)) return null;
  const jwk = publicJwk(raw.publicKeyJwk);
  if (!jwk) return null;
  return {
    deviceId,
    publicKeyJwk: jwk,
    fingerprint: typeof raw.fingerprint === 'string' ? raw.fingerprint : fingerprintOf(jwk),
    label: normalizeLabel(raw.label),
    employeeEmail:
      typeof raw.employeeEmail === 'string' && raw.employeeEmail.trim()
        ? raw.employeeEmail.trim().toLowerCase()
        : null,
    code: typeof raw.code === 'string' ? raw.code : null,
    createdAt: typeof raw.createdAt === 'string' ? raw.createdAt : null,
    lastSeenAt: typeof raw.lastSeenAt === 'string' ? raw.lastSeenAt : null,
    ip: typeof raw.ip === 'string' ? raw.ip.slice(0, 64) : null,
    revokedAt: typeof raw.revokedAt === 'string' ? raw.revokedAt : null,
  };
}

function normalize(input) {
  const base = emptyStore();
  if (!input || typeof input !== 'object') return base;
  return {
    schema: 1,
    pending: Array.isArray(input.pending)
      ? input.pending.map(normalizePending).filter(Boolean)
      : [],
    devices: Array.isArray(input.devices)
      ? input.devices.map(normalizeDevice).filter(Boolean)
      : [],
  };
}

// Expire active requests, drop old terminal rows, and keep pending <= MAX.
// Returns true when the in-memory store changed.
function refresh(store, now = Date.now()) {
  let changed = false;

  for (const p of store.pending) {
    if (p.status === 'pending' && (Date.parse(p.expiresAt) || 0) <= now) {
      p.status = 'expired';
      changed = true;
    }
  }

  const kept = store.pending.filter((p) => {
    if (p.status === 'pending') return true;
    const expires = Date.parse(p.expiresAt) || 0;
    return now - expires < TERMINAL_RETENTION_MS;
  });
  if (kept.length !== store.pending.length) {
    store.pending = kept;
    changed = true;
  }

  const active = store.pending.filter((p) => p.status === 'pending');
  if (active.length > MAX_PENDING) {
    const drop = new Set(active.slice(0, active.length - MAX_PENDING).map((p) => p.requestId));
    store.pending = store.pending.filter((p) => !drop.has(p.requestId));
    changed = true;
  }

  return changed;
}

function load() {
  if (cache) {
    if (refresh(cache)) persist(cache);
    return cache;
  }
  ensureDataDir();
  if (!fs.existsSync(DEVICES_FILE)) {
    cache = emptyStore();
    return cache;
  }
  try {
    cache = normalize(JSON.parse(fs.readFileSync(DEVICES_FILE, 'utf8')));
    if (refresh(cache)) persist(cache);
    return cache;
  } catch (e) {
    // Corrupt file: keep the bad copy for forensics and fail closed (no
    // devices means no signed request can authenticate).
    const backup = `${DEVICES_FILE}.corrupt-${Date.now()}`;
    try {
      fs.renameSync(DEVICES_FILE, backup);
      console.error(`[device-store] devices.json was unreadable (${e.message}); moved to ${path.basename(backup)}`);
    } catch {}
    cache = emptyStore();
    return cache;
  }
}

function persist(store) {
  ensureDataDir();
  const tmp = `${DEVICES_FILE}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(store, null, 2), 'utf8');
  fs.renameSync(tmp, DEVICES_FILE);
  cache = store;
  return store;
}

function save(store) {
  return persist(store);
}

function startEnrollment({ publicKeyJwk, label, userAgent, ip } = {}) {
  const jwk = publicJwk(publicKeyJwk);
  if (!jwk) return { ok: false, error: 'publicKeyJwk must be a P-256 EC public key.' };

  const store = load();
  const now = Date.now();
  const createdAt = new Date(now).toISOString();
  const requestId = crypto.randomBytes(32).toString('hex');
  const entry = {
    requestId,
    code: makeCode(),
    publicKeyJwk: jwk,
    fingerprint: fingerprintOf(jwk),
    label: normalizeLabel(label),
    userAgent: typeof userAgent === 'string' ? userAgent.slice(0, 300) : null,
    ip: typeof ip === 'string' ? ip.slice(0, 64) : null,
    createdAt,
    expiresAt: new Date(now + PENDING_TTL_MS).toISOString(),
    status: 'pending',
    deviceId: null,
  };
  store.pending.push(entry);
  refresh(store, now);
  save(store);
  return { ok: true, requestId, code: entry.code, expiresAt: entry.expiresAt };
}

function listPending() {
  const store = load();
  return store.pending
    .filter((p) => p.status === 'pending')
    .map((p) => ({
      requestId: p.requestId,
      code: p.code,
      fingerprint: p.fingerprint,
      label: p.label,
      userAgent: p.userAgent,
      ip: p.ip,
      createdAt: p.createdAt,
      expiresAt: p.expiresAt,
    }));
}

function findPending(store, requestId) {
  const id = String(requestId || '');
  return store.pending.find((p) => p.requestId === id) || null;
}

function statusOf(requestId) {
  const store = load();
  const entry = findPending(store, requestId);
  if (!entry) return { ok: false, code: 'NOT_FOUND' };
  return {
    ok: true,
    status: entry.status,
    deviceId: entry.deviceId || undefined,
  };
}

function approve(requestId, { label, employeeEmail } = {}) {
  const store = load();
  const entry = findPending(store, requestId);
  if (!entry) return { ok: false, code: 'NOT_FOUND' };
  if (entry.status === 'approved') {
    return { ok: false, code: 'ALREADY_APPROVED', deviceId: entry.deviceId };
  }
  if (entry.status === 'denied') return { ok: false, code: 'DENIED' };
  if (entry.status === 'expired' || (Date.parse(entry.expiresAt) || 0) <= Date.now()) {
    entry.status = 'expired';
    save(store);
    return { ok: false, code: 'EXPIRED' };
  }

  const deviceId = `dev_${crypto.randomBytes(8).toString('hex')}`;
  const now = new Date().toISOString();
  const device = {
    deviceId,
    publicKeyJwk: entry.publicKeyJwk,
    fingerprint: entry.fingerprint,
    label: normalizeLabel(label) || entry.label,
    employeeEmail:
      typeof employeeEmail === 'string' && employeeEmail.trim()
        ? employeeEmail.trim().toLowerCase()
        : null,
    code: entry.code,
    createdAt: now,
    lastSeenAt: null,
    ip: entry.ip,
    revokedAt: null,
  };
  store.devices.push(device);
  entry.status = 'approved';
  entry.deviceId = deviceId;
  save(store);
  return { ok: true, deviceId, code: entry.code };
}

function deny(requestId) {
  const store = load();
  const entry = findPending(store, requestId);
  if (!entry) return { ok: false, code: 'NOT_FOUND' };
  if (entry.status === 'approved') return { ok: false, code: 'ALREADY_APPROVED' };
  entry.status = 'denied';
  save(store);
  return { ok: true };
}

function getDevice(deviceId) {
  const store = load();
  return store.devices.find((d) => d.deviceId === deviceId) || null;
}

function listDevices() {
  const store = load();
  return store.devices
    .filter((d) => !d.revokedAt)
    .map((d) => ({
      deviceId: d.deviceId,
      label: d.label,
      fingerprint: d.fingerprint,
      employeeEmail: d.employeeEmail,
      createdAt: d.createdAt,
      lastSeenAt: d.lastSeenAt,
      ip: d.ip,
    }));
}

function revoke(deviceId) {
  const store = load();
  const device = store.devices.find((d) => d.deviceId === deviceId);
  if (!device) return { ok: false, code: 'NOT_FOUND' };
  if (!device.revokedAt) {
    device.revokedAt = new Date().toISOString();
    save(store);
  }
  return { ok: true, deviceId };
}

function touch(deviceId, { ip } = {}) {
  const store = load();
  const device = store.devices.find((d) => d.deviceId === deviceId);
  if (!device || device.revokedAt) return;
  const now = Date.now();
  device.lastSeenAt = new Date(now).toISOString();
  if (typeof ip === 'string' && ip) device.ip = ip.slice(0, 64);
  const last = persistedSeen.get(deviceId) || 0;
  if (now - last >= SEEN_PERSIST_MS) {
    persistedSeen.set(deviceId, now);
    try {
      save(store);
    } catch {}
  }
}

module.exports = {
  DEVICES_FILE,
  PENDING_TTL_MS,
  MAX_PENDING,
  MAX_LABEL_CHARS,
  startEnrollment,
  listPending,
  statusOf,
  approve,
  deny,
  getDevice,
  listDevices,
  revoke,
  touch,
  fingerprintOf,
  publicJwk,
};
