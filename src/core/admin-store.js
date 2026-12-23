'use strict';


const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const { DATA_DIR } = require('./paths');
const { normalizeKey } = require('./rate-limit');
const ADMIN_FILE = path.join(DATA_DIR, 'admin.json');

const PBKDF2_ITERATIONS = 250000;
const PBKDF2_KEYLEN = 32;
const PBKDF2_DIGEST = 'sha256';
const LOCKOUT_ATTEMPTS = 5;
const LOCKOUT_SECONDS = 30;
const FAILURE_WINDOW_MS = 60_000;
const MIN_PASSWORD_LENGTH = 12;
const MAX_TOKENS = 100;
const SESSION_IDLE_MS = 7 * 24 * 60 * 60 * 1000;
const SESSION_ABSOLUTE_MS = 30 * 24 * 60 * 60 * 1000;
const GLOBAL_FAILURE_LIMIT = 50;
const GLOBAL_BACKOFF_MS = 5_000;
const LAST_SEEN_PERSIST_MS = 60_000;
const MAX_LABEL_CHARS = 40;
const SESSION_ID_CHARS = 8;

const CORRUPT_ERROR =
  'admin.json is unreadable. Restore or remove it, then restart the server.';

function ensureDataDir() {
  if (!fs.existsSync(DATA_DIR)) fs.mkdirSync(DATA_DIR, { recursive: true });
}

let cache = null;
let corrupt = false;
let corruptDetail = null;
const persistedLastSeen = new Map();
const ipFailures = new Map();
let globalFailureTimes = [];
let globalBackoffUntil = 0;

function emptyAdmin() {
  return {
    saltHex: null,
    hashHex: null,
    iterations: PBKDF2_ITERATIONS,
    createdAt: null,
    failureCount: 0,
    lockouts: {},
    legacyLockoutUntil: null,
    tokens: [],
    tokenHashing: 2,
  };
}

let setupInFlight = false;

function hashToken(token) {
  return crypto.createHash('sha256').update(String(token)).digest('hex');
}

function normalizeLabel(value) {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim().slice(0, MAX_LABEL_CHARS);
  return trimmed || null;
}

function shortId(token) {
  return String(token || '').slice(0, SESSION_ID_CHARS);
}

function seenMs(entry) {
  return Date.parse((entry && (entry.lastSeenAt || entry.createdAt)) || '') || 0;
}

function normalizeToken(t) {
  const token = String(t.token).slice(0, 128);
  const createdAt = typeof t.createdAt === 'string' ? t.createdAt : null;
  const lastSeenAt =
    typeof t.lastSeenAt === 'string' ? t.lastSeenAt : createdAt;
  return {
    token,
    createdAt,
    lastSeenAt,
    ip: typeof t.ip === 'string' ? t.ip : null,
    label: normalizeLabel(t.label),
    userAgent: typeof t.userAgent === 'string' ? t.userAgent : null,
  };
}

function normalizeLockouts(input) {
  const out = {};
  if (!input || typeof input !== 'object' || Array.isArray(input)) return out;
  for (const [ip, st] of Object.entries(input)) {
    if (!st || typeof st !== 'object' || !ip) continue;
    const count = Number.isFinite(st.count) && st.count > 0 ? st.count : 0;
    const lockoutUntil = Number.isFinite(st.lockoutUntil) ? st.lockoutUntil : null;
    const lastFailureAt = Number.isFinite(st.lastFailureAt) ? st.lastFailureAt : 0;
    if (!count && !lockoutUntil) continue;
    out[ipKey(ip) || String(ip).slice(0, 64)] = { count, lockoutUntil, lastFailureAt };
  }
  return out;
}

function normalize(input) {
  const base = emptyAdmin();
  if (!input || typeof input !== 'object') return base;
  const alreadyHashed = input.tokenHashing === 2;
  const tokens = Array.isArray(input.tokens)
    ? input.tokens
        .filter((t) => t && typeof t.token === 'string')
        .map((t) => {
          const entry = normalizeToken(t);
          // One-time migration: old files stored 64-hex plaintext tokens.
          if (!alreadyHashed && /^[0-9a-f]{64}$/i.test(entry.token)) entry.token = hashToken(entry.token);
          return entry;
        })
        .slice(-MAX_TOKENS)
    : [];
  return {
    saltHex: typeof input.saltHex === 'string' ? input.saltHex : null,
    hashHex: typeof input.hashHex === 'string' ? input.hashHex : null,
    iterations: Number.isFinite(input.iterations) && input.iterations > 0 ? input.iterations : PBKDF2_ITERATIONS,
    createdAt: typeof input.createdAt === 'string' ? input.createdAt : null,
    failureCount: Number.isFinite(input.failureCount) && input.failureCount > 0 ? input.failureCount : 0,
    lockouts: normalizeLockouts(input.lockouts),
    legacyLockoutUntil: Number.isFinite(input.lockoutUntil) ? input.lockoutUntil : null,
    tokens,
    tokenHashing: 2,
  };
}

function load() {
  if (cache) return cache;
  ensureDataDir();
  if (!fs.existsSync(ADMIN_FILE)) {
    cache = emptyAdmin();
    corrupt = false;
    corruptDetail = null;
    return cache;
  }
  try {
    const raw = fs.readFileSync(ADMIN_FILE, 'utf8');
    cache = normalize(JSON.parse(raw));
    ipFailures.clear();
    for (const [ip, st] of Object.entries(cache.lockouts)) ipFailures.set(ip, { ...st });
    corrupt = false;
    corruptDetail = null;
    return cache;
  } catch (e) {
    corrupt = true;
    corruptDetail = e.message;
    cache = emptyAdmin();
    ipFailures.clear();
    console.error(`[admin-store] admin.json is unreadable (${e.message}); refusing admin auth until it is restored or removed: ${ADMIN_FILE}`);
    return cache;
  }
}

function isCorrupt() {
  load();
  return corrupt;
}

function corruptError() {
  return corrupt ? `${CORRUPT_ERROR}${corruptDetail ? ` (${corruptDetail})` : ''}` : null;
}

function save(next) {
  if (corrupt) throw new Error(CORRUPT_ERROR);
  ensureDataDir();
  const record = { ...next, lockouts: serializeIpState(), legacyLockoutUntil: next.legacyLockoutUntil || null, tokenHashing: 2 };
  const tmp = `${ADMIN_FILE}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(record, null, 2), 'utf8');
  fs.renameSync(tmp, ADMIN_FILE);
  cache = record;
  return record;
}

function evictIfNeeded(tokens, protectToken) {
  const list = Array.isArray(tokens) ? tokens.slice() : [];
  if (list.length <= MAX_TOKENS) return list;
  let excess = list.length - MAX_TOKENS;
  const candidates = list
    .filter((t) => t.token !== protectToken)
    .sort((a, b) => seenMs(a) - seenMs(b));
  const drop = new Set();
  for (const t of candidates) {
    if (excess <= 0) break;
    drop.add(t.token);
    excess -= 1;
  }
  return list.filter((t) => !drop.has(t.token));
}

function pruneSessions(protectToken) {
  const a = load();
  const tokens = evictIfNeeded(a.tokens, protectToken);
  if (tokens.length === a.tokens.length) return a;
  return save({ ...a, tokens });
}

function metaOf(meta) {
  const m = meta && typeof meta === 'object' ? meta : {};
  return {
    ip: typeof m.ip === 'string' ? m.ip.slice(0, 64) : null,
    userAgent: typeof m.userAgent === 'string' ? m.userAgent.slice(0, 300) : null,
    label: normalizeLabel(m.label),
  };
}

function newSessionToken(meta) {
  const now = new Date().toISOString();
  const plain = crypto.randomBytes(32).toString('hex');
  return {
    plain,
    entry: {
      token: hashToken(plain),
      createdAt: now,
      lastSeenAt: now,
      ...metaOf(meta),
    },
  };
}

function hasPassword() {
  if (isCorrupt()) return true;
  const a = load();
  return !!(a.saltHex && a.hashHex);
}

function serializeIpState() {
  const out = {};
  for (const [ip, st] of ipFailures.entries()) out[ip] = { ...st };
  return out;
}

function ipKey(ip) {
  if (typeof ip !== 'string' || !ip) return null;
  return normalizeKey(ip).slice(0, 64);
}

function pruneLockouts(now) {
  for (const [ip, st] of ipFailures.entries()) {
    const expired = !st.lockoutUntil || st.lockoutUntil <= now;
    const stale = now - (st.lastFailureAt || 0) > FAILURE_WINDOW_MS;
    if (expired && stale) ipFailures.delete(ip);
  }
}

function isLockedOut(ip) {
  load();
  const now = Date.now();
  if (now < globalBackoffUntil) return true;
  const key = ipKey(ip);
  if (!key) return false;
  const st = ipFailures.get(key);
  return !!(st && st.lockoutUntil && now < st.lockoutUntil);
}

function lockoutRemainingSec(ip) {
  load();
  const now = Date.now();
  let until = globalBackoffUntil > now ? globalBackoffUntil : 0;
  const key = ipKey(ip);
  const st = key ? ipFailures.get(key) : null;
  if (st && st.lockoutUntil && st.lockoutUntil > until) until = st.lockoutUntil;
  return until ? Math.max(0, Math.ceil((until - now) / 1000)) : 0;
}

function lockoutUntilEpoch(ip) {
  load();
  const now = Date.now();
  let until = globalBackoffUntil > now ? globalBackoffUntil : null;
  const key = ipKey(ip);
  const st = key ? ipFailures.get(key) : null;
  if (st && st.lockoutUntil && (!until || st.lockoutUntil > until)) until = st.lockoutUntil;
  return until;
}

function recordFailure(ip) {
  const now = Date.now();
  const key = ipKey(ip);
  let attemptsLeft = LOCKOUT_ATTEMPTS;
  if (key) {
    pruneLockouts(now);
    const st = ipFailures.get(key) || { count: 0, lockoutUntil: null, lastFailureAt: 0 };
    if (st.lockoutUntil && st.lockoutUntil <= now) st.lockoutUntil = null;
    if (now - (st.lastFailureAt || 0) > FAILURE_WINDOW_MS) st.count = 0;
    st.count += 1;
    st.lastFailureAt = now;
    if (st.count >= LOCKOUT_ATTEMPTS) {
      st.count = 0;
      st.lockoutUntil = now + LOCKOUT_SECONDS * 1000;
      ipFailures.set(key, st);
      try { save({ ...load() }); } catch {}
    } else {
      ipFailures.set(key, st);
    }
    attemptsLeft = st.lockoutUntil ? 0 : LOCKOUT_ATTEMPTS - st.count;
  }

  globalFailureTimes.push(now);
  if (globalFailureTimes.length > GLOBAL_FAILURE_LIMIT * 2) {
    globalFailureTimes = globalFailureTimes.filter((t) => now - t <= FAILURE_WINDOW_MS);
  }
  if (globalFailureTimes.filter((t) => now - t <= FAILURE_WINDOW_MS).length >= GLOBAL_FAILURE_LIMIT) {
    globalFailureTimes = [];
    globalBackoffUntil = now + GLOBAL_BACKOFF_MS;
  }
  return attemptsLeft;
}

function resetFailures(ip) {
  const key = ipKey(ip);
  if (key) ipFailures.delete(key);
}

function hashPassword(password, saltHex, iterations) {
  return new Promise((resolve) => {
    crypto.pbkdf2(
      String(password),
      Buffer.from(saltHex, 'hex'),
      iterations,
      PBKDF2_KEYLEN,
      PBKDF2_DIGEST,
      (err, derived) => {
        if (err) {
          console.error(`[admin-store] pbkdf2 failed: ${err.message}`);
          resolve(null);
          return;
        }
        resolve(derived.toString('hex'));
      }
    );
  });
}

function safeEqual(a, b) {
  const ba = Buffer.from(String(a), 'utf8');
  const bb = Buffer.from(String(b), 'utf8');
  if (ba.length !== bb.length) return false;
  return crypto.timingSafeEqual(ba, bb);
}

function setPassword(password) {
  if (isCorrupt()) {
    return { ok: false, error: corruptError() };
  }
  if (setupInFlight) {
    return { ok: false, conflict: true, error: 'Setup is already in progress.' };
  }
  if (hasPassword()) {
    return { ok: false, error: 'A password is already set. Setup is closed.' };
  }
  const pw = String(password == null ? '' : password);
  if (pw.length < MIN_PASSWORD_LENGTH) {
    return { ok: false, error: `Use at least ${MIN_PASSWORD_LENGTH} characters.` };
  }
  setupInFlight = true;
  const salt = crypto.randomBytes(16);
  return hashPassword(pw, salt.toString('hex'), PBKDF2_ITERATIONS)
    .then((hashHex) => {
      if (!hashHex) return { ok: false, error: 'Password hashing failed on this server.' };
      if (hasPassword()) {
        return { ok: false, conflict: true, error: 'A password is already set. Setup is closed.' };
      }
      const record = {
        ...emptyAdmin(),
        saltHex: salt.toString('hex'),
        hashHex,
        iterations: PBKDF2_ITERATIONS,
        createdAt: new Date().toISOString(),
      };
      save(record);
      return { ok: true };
    })
    .finally(() => {
      setupInFlight = false;
    });
}

async function changePassword(currentPassword, newPassword, meta) {
  if (isCorrupt()) {
    return { ok: false, error: corruptError() };
  }
  const a = load();
  if (!a.saltHex || !a.hashHex) {
    return { ok: false, error: 'No password set yet.' };
  }
  const ip = metaOf(meta).ip;
  if (isLockedOut(ip)) {
    return { ok: false, locked: true, retryAfter: lockoutRemainingSec(ip) };
  }

  const candidate = await hashPassword(currentPassword, a.saltHex, a.iterations);
  if (!candidate || !safeEqual(candidate, a.hashHex)) {
    const attemptsLeft = recordFailure(ip);
    if (attemptsLeft === 0) {
      return { ok: false, locked: true, retryAfter: lockoutRemainingSec(ip) };
    }
    return { ok: false, error: 'Current password is wrong.', attemptsLeft };
  }

  const pw = String(newPassword == null ? '' : newPassword);
  if (pw.length < MIN_PASSWORD_LENGTH) {
    resetFailures(ip);
    return { ok: false, error: `Use at least ${MIN_PASSWORD_LENGTH} characters.` };
  }

  const salt = crypto.randomBytes(16);
  const hashHex = await hashPassword(pw, salt.toString('hex'), PBKDF2_ITERATIONS);
  resetFailures(ip);
  if (!hashHex) return { ok: false, error: 'Password hashing failed on this server.' };
  const record = {
    ...emptyAdmin(),
    saltHex: salt.toString('hex'),
    hashHex,
    iterations: PBKDF2_ITERATIONS,
    createdAt: new Date().toISOString(),
  };
  const session = newSessionToken(meta);
  save({ ...record, tokens: [session.entry] });
  return { ok: true, token: session.plain };
}

function invalidateAllTokens() {
  const a = load();
  save({ ...a, tokens: [] });
}

function clearLockout(ip) {
  const a = load();
  ipFailures.clear();
  globalFailureTimes = [];
  globalBackoffUntil = 0;
  save({ ...a, failureCount: 0 });
}

async function verifyPassword(password, meta) {
  if (isCorrupt()) {
    return { ok: false, error: corruptError() };
  }
  const a = load();
  if (!a.saltHex || !a.hashHex) {
    return { ok: false, error: 'No password set yet.' };
  }
  const ip = metaOf(meta).ip;
  if (isLockedOut(ip)) {
    return { ok: false, locked: true, retryAfter: lockoutRemainingSec(ip) };
  }

  const candidate = await hashPassword(password, a.saltHex, a.iterations);
  // Re-read after the await so concurrent logins do not drop each other's tokens.
  const fresh = load();
  if (candidate && fresh.hashHex && safeEqual(candidate, fresh.hashHex)) {
    resetFailures(ip);
    const session = newSessionToken(meta);
    const tokens = evictIfNeeded([...fresh.tokens, session.entry], session.entry.token);
    save({ ...fresh, failureCount: 0, tokens });
    return { ok: true, token: session.plain };
  }

  const attemptsLeft = recordFailure(ip);
  if (attemptsLeft === 0) {
    return { ok: false, locked: true, retryAfter: lockoutRemainingSec(ip) };
  }
  return { ok: false, attemptsLeft };
}

function dropToken(token) {
  if (!token || typeof token !== 'string') return false;
  const a = load();
  const hash = hashToken(token);
  const tokens = a.tokens.filter((t) => t.token !== hash);
  if (tokens.length === a.tokens.length) return false;
  persistedLastSeen.delete(token);
  save({ ...a, tokens });
  return true;
}

function isKnownToken(token) {
  if (!token || typeof token !== 'string') return false;
  const a = load();
  const hash = hashToken(token);
  return a.tokens.some((t) => t.token === hash);
}

function isValidToken(token, meta) {
  if (!token || typeof token !== 'string') return false;
  if (isCorrupt()) return false;
  const a = load();
  const hash = hashToken(token);
  const entry = a.tokens.find((t) => t.token === hash);
  if (!entry) return false;

  const now = Date.now();
  const createdMs = Date.parse(entry.createdAt || '') || 0;
  const idleMs = now - seenMs(entry);
  const absoluteExpired = createdMs > 0 && now - createdMs > SESSION_ABSOLUTE_MS;
  if (absoluteExpired || idleMs > SESSION_IDLE_MS) {
    persistedLastSeen.delete(token);
    const tokens = a.tokens.filter((t) => t.token !== hash);
    try {
      save({ ...a, tokens });
    } catch {}
    return false;
  }

  entry.lastSeenAt = new Date(now).toISOString();
  const m = metaOf(meta);
  if (m.ip) entry.ip = m.ip;
  if (m.userAgent) entry.userAgent = m.userAgent;

  const lastPersisted = persistedLastSeen.has(token)
    ? persistedLastSeen.get(token)
    : Date.parse(entry.createdAt || '') || 0;
  if (now - lastPersisted >= LAST_SEEN_PERSIST_MS) {
    persistedLastSeen.set(token, now);
    try {
      save({ ...a });
    } catch {
    }
  }
  return true;
}

function listSessions(currentToken) {
  const a = load();
  const current = typeof currentToken === 'string' ? hashToken(currentToken) : null;
  return a.tokens.map((t) => ({
    id: shortId(t.token),
    label: t.label || null,
    createdAt: t.createdAt,
    lastSeenAt: t.lastSeenAt,
    ip: t.ip || null,
    userAgent: t.userAgent || null,
    current: !!current && t.token === current,
  }));
}

function revokeSession(id, currentToken) {
  const prefix = String(id || '');
  if (!prefix) return { ok: false, code: 'not_found' };
  const a = load();
  const matches = a.tokens.filter((t) => t.token.startsWith(prefix));
  if (!matches.length) return { ok: false, code: 'not_found' };
  if (matches.length > 1) return { ok: false, code: 'ambiguous' };
  const target = matches[0];
  if (currentToken && target.token === hashToken(currentToken)) return { ok: false, code: 'self' };
  save({ ...a, tokens: a.tokens.filter((t) => t.token !== target.token) });
  return { ok: true, removed: shortId(target.token) };
}

module.exports = {
  ADMIN_FILE,
  PBKDF2_ITERATIONS,
  LOCKOUT_ATTEMPTS,
  LOCKOUT_SECONDS,
  MIN_PASSWORD_LENGTH,
  SESSION_IDLE_MS,
  SESSION_ABSOLUTE_MS,
  MAX_TOKENS,
  MAX_LABEL_CHARS,
  SESSION_ID_CHARS,
  load,
  hasPassword,
  isCorrupt,
  corruptError,
  isLockedOut,
  lockoutRemainingSec,
  lockoutUntilEpoch,
  setPassword,
  changePassword,
  invalidateAllTokens,
  clearLockout,
  verifyPassword,
  dropToken,
  isValidToken,
  evictIfNeeded,
  pruneSessions,
  listSessions,
  revokeSession,
  shortId,
  isKnownToken,
  hashToken,
};
