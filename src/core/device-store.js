'use strict';


const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const { DATA_DIR } = require('./paths');

function envInt(name, fallback, min, max) {
  const raw = process.env[name];
  if (raw === undefined || raw === '') return fallback;
  const value = Number.parseInt(raw, 10);
  if (!Number.isFinite(value)) return fallback;
  return Math.min(Math.max(value, min), max);
}

const DEVICES_FILE = path.join(DATA_DIR, 'devices.json');
const PENDING_TTL_MS =
  envInt('ELD_ENROLL_TTL_MINUTES', 24 * 60, 1, 7 * 24 * 60) * 60 * 1000;
const MAX_PENDING = envInt('ELD_ENROLL_MAX_PENDING', 256, 8, 2048);
const TERMINAL_RETENTION_MS = 60 * 60 * 1000;
const SEEN_PERSIST_MS = 60 * 1000;
const MAX_LABEL_CHARS = 80;
const BASE32 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
const PORTALS = ['rtelogs', 'zms'];
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

function normalizeIdentities(raw) {
  const out = {};
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return out;
  for (const portal of PORTALS) {
    const entry = raw[portal];
    if (!entry || typeof entry !== 'object') continue;
    const email = typeof entry.email === 'string' ? entry.email.trim().toLowerCase() : '';
    if (!email || email.length > 254 || !EMAIL_RE.test(email)) continue;
    out[portal] = {
      email,
      name:
        typeof entry.name === 'string' && entry.name.trim() && entry.name.trim().length <= 120
          ? entry.name.trim()
          : null,
      at: typeof entry.at === 'string' && !Number.isNaN(Date.parse(entry.at)) ? entry.at : null,
    };
  }
  return out;
}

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

// Default labels reported by the extension look like "Windows extension" or
// "Chrome extension". Number them in enrollment order: "Windows extension 1",
// "Windows extension 2", ... so multiple PCs stay distinguishable.
function isAutoExtensionLabel(label) {
  const s = typeof label === 'string' ? label.trim() : '';
  return !!s && /^(.+?)\s+extension$/i.test(s) && !/\s+\d+$/.test(s);
}

function numberedLabelNumber(label, base) {
  if (typeof label !== 'string') return 0;
  const m = /^(.*?)\s+(\d+)$/.exec(label.trim());
  if (!m || m[1].toLowerCase() !== base.toLowerCase()) return 0;
  const n = Number.parseInt(m[2], 10);
  return Number.isFinite(n) && n > 0 ? n : 0;
}

function maxLabelNumber(store, base) {
  let max = 0;
  for (const d of store.devices || []) {
    if (!d) continue;
    max = Math.max(max, numberedLabelNumber(d.label, base));
  }
  for (const p of store.pending || []) {
    if (!p || p.status !== 'pending') continue;
    max = Math.max(max, numberedLabelNumber(p.label, base));
  }
  return max;
}

function orderedExtensionLabel(store, rawLabel) {
  const base = (normalizeLabel(rawLabel) || 'Extension').replace(/\s+/g, ' ');
  if (!isAutoExtensionLabel(base)) return base;
  const next = maxLabelNumber(store, base) + 1;
  return `${base} ${next}`.slice(0, MAX_LABEL_CHARS);
}

function migrateAutoExtensionLabels(store) {
  let changed = false;
  const legacy = (store.devices || [])
    .filter((d) => d && isAutoExtensionLabel(d.label))
    .sort(
      (a, b) =>
        String(a.createdAt || '').localeCompare(String(b.createdAt || '')) ||
        String(a.deviceId || '').localeCompare(String(b.deviceId || ''))
    );
  const bases = new Map();
  for (const d of legacy) {
    const base = normalizeLabel(d.label).replace(/\s+/g, ' ');
    const key = base.toLowerCase();
    if (!bases.has(key)) bases.set(key, { base, list: [] });
    bases.get(key).list.push(d);
  }
  for (const { base, list } of bases.values()) {
    let max = maxLabelNumber(store, base);
    for (const d of list) {
      max += 1;
      d.label = `${base} ${max}`.slice(0, MAX_LABEL_CHARS);
      changed = true;
    }
  }
  for (const p of store.pending || []) {
    if (!p || !p.deviceId) continue;
    const dev = (store.devices || []).find((d) => d.deviceId === p.deviceId);
    if (dev && p.label !== dev.label && (p.status === 'approved' || isAutoExtensionLabel(p.label))) {
      p.label = dev.label;
      changed = true;
    }
  }
  return changed;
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
    identities: normalizeIdentities(raw.identities),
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
    const migrated = migrateAutoExtensionLabels(cache);
    if (refresh(cache) || migrated) persist(cache);
    return cache;
  } catch (e) {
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
  const fingerprint = fingerprintOf(jwk);

  const active = store.pending.find(
    (p) =>
      p.status === 'pending' &&
      p.fingerprint === fingerprint &&
      (Date.parse(p.expiresAt) || 0) > now
  );
  if (active) {
    if (isAutoExtensionLabel(active.label)) {
      active.label = orderedExtensionLabel(store, active.label);
      save(store);
    }
    return {
      ok: true,
      requestId: active.requestId,
      code: active.code,
      expiresAt: active.expiresAt,
      reused: true,
    };
  }

  const approved = store.devices.find(
    (d) => !d.revokedAt && d.fingerprint === fingerprint
  );
  if (approved) {
    return { ok: true, alreadyApproved: true, deviceId: approved.deviceId };
  }

  const createdAt = new Date(now).toISOString();
  const requestId = crypto.randomBytes(32).toString('hex');
  const entry = {
    requestId,
    code: makeCode(),
    publicKeyJwk: jwk,
    fingerprint,
    label: orderedExtensionLabel(store, label),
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

function approve(requestId, { label } = {}) {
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
  const requestedLabel = normalizeLabel(label);
  const finalLabel = requestedLabel || orderedExtensionLabel(store, entry.label);
  const device = {
    deviceId,
    publicKeyJwk: entry.publicKeyJwk,
    fingerprint: entry.fingerprint,
    label: finalLabel,
    identities: {},
    code: entry.code,
    createdAt: now,
    lastSeenAt: null,
    ip: entry.ip,
    revokedAt: null,
  };
  store.devices.push(device);
  entry.status = 'approved';
  entry.deviceId = deviceId;
  entry.label = finalLabel;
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

function listDevices({ includeRevoked = false } = {}) {
  const store = load();
  return store.devices
    .filter((d) => includeRevoked || !d.revokedAt)
    .map((d) => ({
      deviceId: d.deviceId,
      label: d.label,
      fingerprint: d.fingerprint,
      identities: d.identities || {},
      createdAt: d.createdAt,
      lastSeenAt: d.lastSeenAt,
      ip: d.ip,
      revokedAt: d.revokedAt || null,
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

function recordIdentity(deviceId, { portal, email, name, ip } = {}) {
  const p = String(portal || '').trim().toLowerCase();
  if (!PORTALS.includes(p)) return { ok: false, code: 'BAD_PORTAL' };
  const mail = typeof email === 'string' ? email.trim().toLowerCase() : '';
  if (!mail || mail.length > 254 || !EMAIL_RE.test(mail)) {
    return { ok: false, code: 'BAD_EMAIL' };
  }

  const store = load();
  const device = store.devices.find((d) => d.deviceId === String(deviceId || ''));
  if (!device || device.revokedAt) return { ok: false, code: 'NOT_FOUND' };

  const now = new Date().toISOString();
  device.identities = device.identities || {};
  device.identities[p] = {
    email: mail,
    name:
      typeof name === 'string' && name.trim() && name.trim().length <= 120
        ? name.trim()
        : null,
    at: now,
  };
  if (typeof ip === 'string' && ip) device.ip = ip.slice(0, 64);
  device.lastSeenAt = now;
  save(store);
  return { ok: true, portal: p, identity: device.identities[p] };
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
  recordIdentity,
  getDevice,
  listDevices,
  revoke,
  touch,
  fingerprintOf,
  publicJwk,
};
