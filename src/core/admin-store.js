'use strict';

// Admin-password store for the config server.
//
// The passphrase belongs to the SERVER, not the extension: `POST /api/admin/setup`
// sets it, and the extension's admin page sends what the user types to
// `/api/admin/login` for verification. Nothing about the password is ever
// stored on the extension side.
//
// Stored in data/admin.json (gitignored, same directory as config.json):
//   {
//     saltHex, hashHex, iterations, createdAt,   <- PBKDF2-SHA256 password
//     lockouts: { [ip]: { count, lockoutUntil, lastFailureAt } },  <- per-IP
//     legacyLockoutUntil,                        <- old global lockout, ignored
//     tokens: [ {                                <- sessions (labelled)
//       token, createdAt,
//       lastSeenAt,   <- last time the token authenticated a request
//       ip,           <- client IP at login
//       label,        <- optional human name, e.g. "dispatch PC"
//       userAgent     <- client User-Agent at login
//     } ]
//   }
//
// Backward compatibility: old entries are `{ token, createdAt }`. normalize()
// fills the new fields on read (lastSeenAt defaults to createdAt, the rest to
// null) so an existing admin.json keeps working.
//
// Eviction: MAX_TOKENS sessions, least-recently-SEEN first. The session making
// the current request is never evicted (a login loop cannot kill an active
// session). Every write goes to a temp file first, then renames over the real
// file, the same crash-safety rule store.js uses for config.json.
//
// Sessions expire: idle for more than 7 days (lastSeenAt) or 30 days after
// creation (createdAt). Expired tokens are dropped on the next check.
//
// Failures are locked out per client IP (5 strikes -> 30s for that IP), so one
// host cannot lock out every other operator. A soft global backoff (50 failures
// in 60s -> 5s pause) remains as a blunt fallback. A corrupt admin.json is
// fail-closed: the store refuses to authenticate/set up until an operator
// restores or removes the file, rather than silently reopening first-run setup.

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

// Tests point this at a temp dir; production uses ./data next to this file.
// ELD_DATA_DIR keeps the destructive test suites away from production data.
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
// Session lifetime: idle and absolute caps (both enforced in isValidToken).
const SESSION_IDLE_MS = 7 * 24 * 60 * 60 * 1000;
const SESSION_ABSOLUTE_MS = 30 * 24 * 60 * 60 * 1000;
// Soft global backoff: many failures across IPs briefly pause all logins.
const GLOBAL_FAILURE_LIMIT = 50;
const GLOBAL_BACKOFF_MS = 5_000;
// Persist a touch-at-most-every-60s lastSeenAt update so a busy admin UI does
// not rewrite admin.json on every request. The in-memory value is always
// current; only the disk write is throttled.
const LAST_SEEN_PERSIST_MS = 60_000;
const MAX_LABEL_CHARS = 40;
const SESSION_ID_CHARS = 8;

const CORRUPT_ERROR =
  'admin.json is unreadable. Restore or remove it, then restart the server.';

function ensureDataDir() {
  if (!fs.existsSync(DATA_DIR)) fs.mkdirSync(DATA_DIR, { recursive: true });
}

let cache = null;
// True when admin.json exists but could not be parsed. Fail closed: never
// treat this as "no password yet" (that would reopen first-run setup).
let corrupt = false;
let corruptDetail = null;
// token -> epoch ms of the last lastSeenAt write we actually persisted.
const persistedLastSeen = new Map();
// Per-IP failure state (source of truth in memory; mirrored to disk on lockout).
const ipFailures = new Map();
// Timestamps of recent failures across all IPs (soft global backoff only).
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
  };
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
  const token = String(t.token);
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
  return {
    saltHex: typeof input.saltHex === 'string' ? input.saltHex : null,
    hashHex: typeof input.hashHex === 'string' ? input.hashHex : null,
    iterations: Number.isFinite(input.iterations) && input.iterations > 0 ? input.iterations : PBKDF2_ITERATIONS,
    createdAt: typeof input.createdAt === 'string' ? input.createdAt : null,
    // Kept for older readers, but per-IP lockouts replace it.
    failureCount: Number.isFinite(input.failureCount) && input.failureCount > 0 ? input.failureCount : 0,
    lockouts: normalizeLockouts(input.lockouts),
    // Legacy single global lockout: read, but deliberately not applied to any
    // IP (it must not block every operator).
    legacyLockoutUntil: Number.isFinite(input.lockoutUntil) ? input.lockoutUntil : null,
    tokens: Array.isArray(input.tokens)
      ? input.tokens
          .filter((t) => t && typeof t.token === 'string')
          .map(normalizeToken)
          .slice(-MAX_TOKENS)
      : [],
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
    // Fail closed. Keep the file untouched for the operator to inspect; no
    // fallback to an empty store, because that would reopen first-run setup.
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
  // Never overwrite a file we could not parse - that would destroy evidence
  // and could silently reset the admin password.
  if (corrupt) throw new Error(CORRUPT_ERROR);
  ensureDataDir();
  const record = { ...next, lockouts: serializeIpState(), legacyLockoutUntil: next.legacyLockoutUntil || null };
  const tmp = `${ADMIN_FILE}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(record, null, 2), 'utf8');
  fs.renameSync(tmp, ADMIN_FILE);
  cache = record;
  return record;
}

/**
 * Eviction helper: keep at most MAX_TOKENS sessions, dropping the
 * least-recently-SEEN first. `protectToken` is never dropped (the caller's
 * session). Pure function: returns a new array, does not save.
 */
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

/** Load, evict (protecting `protectToken`) and persist. Returns the store. */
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
  return {
    token: crypto.randomBytes(32).toString('hex'),
    createdAt: now,
    lastSeenAt: now,
    ...metaOf(meta),
  };
}

function hasPassword() {
  // A corrupt store reports "password exists" so setup stays closed.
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
  // Bucket IPv6 per /64 like every other limiter: one client controls a whole
  // /64 and could otherwise mint unlimited 5-attempt buckets by rotating its
  // interface identifier.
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

/** Count one failed password check for `ip`; set its lockout on the 5th. */
function recordFailure(ip) {
  const now = Date.now();
  const key = ipKey(ip);
  let attemptsLeft = LOCKOUT_ATTEMPTS;
  if (key) {
    pruneLockouts(now);
    const st = ipFailures.get(key) || { count: 0, lockoutUntil: null, lastFailureAt: 0 };
    // Clear an expired lockout before deciding attemptsLeft; otherwise the past
    // timestamp is truthy and every failure reads as "0 left" forever.
    if (st.lockoutUntil && st.lockoutUntil <= now) st.lockoutUntil = null;
    if (now - (st.lastFailureAt || 0) > FAILURE_WINDOW_MS) st.count = 0;
    st.count += 1;
    st.lastFailureAt = now;
    if (st.count >= LOCKOUT_ATTEMPTS) {
      st.count = 0;
      st.lockoutUntil = now + LOCKOUT_SECONDS * 1000;
      ipFailures.set(key, st);
      // Persist only the lockout transition (not every single failure).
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

/** Clear one IP's failure state (successful login / admin override). */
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

// Constant-time-ish comparison (hashes are fixed-length hex).
function safeEqual(a, b) {
  const ba = Buffer.from(String(a), 'utf8');
  const bb = Buffer.from(String(b), 'utf8');
  if (ba.length !== bb.length) return false;
  return crypto.timingSafeEqual(ba, bb);
}

/**
 * First-time setup. Refuses once a password exists (no re-set without the old
 * one). `meta` ({ ip, userAgent, label }) is applied to the session created by
 * the subsequent verifyPassword() call in the route.
 */
function setPassword(password) {
  if (isCorrupt()) {
    return { ok: false, error: corruptError() };
  }
  if (hasPassword()) {
    return { ok: false, error: 'A password is already set. Setup is closed.' };
  }
  const pw = String(password == null ? '' : password);
  if (pw.length < MIN_PASSWORD_LENGTH) {
    return { ok: false, error: `Use at least ${MIN_PASSWORD_LENGTH} characters.` };
  }
  const salt = crypto.randomBytes(16);
  return hashPassword(pw, salt.toString('hex'), PBKDF2_ITERATIONS).then((hashHex) => {
    if (!hashHex) return { ok: false, error: 'Password hashing failed on this server.' };
    const record = {
      ...emptyAdmin(),
      saltHex: salt.toString('hex'),
      hashHex,
      iterations: PBKDF2_ITERATIONS,
      createdAt: new Date().toISOString(),
    };
    save(record);
    return { ok: true };
  });
}

/**
 * Rotate the password. Verifies the current one (counts toward the per-IP
 * lockout, same as login), requires the new one to be at least 12 characters,
 * re-salts and invalidates every existing session token.
 * Returns:
 *   { ok: true, token }                      on success (fresh session token)
 *   { ok: false, locked: true, retryAfter }  while locked out
 *   { ok: false, error }                     wrong current / weak new / not set
 */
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
    save({ ...a });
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
  // Fresh session for the browser that rotated (everyone else is signed out).
  const session = newSessionToken(meta);
  save({ ...record, tokens: [session] });
  return { ok: true, token: session.token };
}

/** Drop every session token (used after a password rotation). */
function invalidateAllTokens() {
  const a = load();
  save({ ...a, tokens: [] });
}

/** Reset the failure counters and clear running lockouts (admin override). */
function clearLockout(ip) {
  const a = load();
  ipFailures.clear();
  globalFailureTimes = [];
  globalBackoffUntil = 0;
  save({ ...a, failureCount: 0 });
}

/**
 * Verify a password. Enforces the per-IP 5-strikes/30s lockout (persisted so it
 * survives server restarts) plus a soft global backoff. `meta` ({ ip,
 * userAgent, label }) both keys the lockout and labels the new session. Async
 * because PBKDF2 runs off the event loop. Returns:
 *   { ok: true, token }                      on success
 *   { ok: false, locked: true, retryAfter }  while locked out
 *   { ok: false, attemptsLeft }              on a wrong password
 *   { ok: false, error }                     when no password / corrupt store
 */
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
  if (candidate && safeEqual(candidate, a.hashHex)) {
    // Success: reset this IP's failure count and issue a labelled session.
    // The new token is protected from eviction (it IS the current request).
    resetFailures(ip);
    const session = newSessionToken(meta);
    const tokens = evictIfNeeded([...a.tokens, session], session.token);
    save({ ...a, failureCount: 0, tokens });
    return { ok: true, token: session.token };
  }

  const attemptsLeft = recordFailure(ip);
  if (attemptsLeft === 0) {
    return { ok: false, locked: true, retryAfter: lockoutRemainingSec(ip) };
  }
  return { ok: false, attemptsLeft };
}

/**
 * Remove one session token (logout). Returns true if it was live.
 */
function dropToken(token) {
  if (!token || typeof token !== 'string') return false;
  const a = load();
  const tokens = a.tokens.filter((t) => t.token !== token);
  if (tokens.length === a.tokens.length) return false;
  persistedLastSeen.delete(token);
  save({ ...a, tokens });
  return true;
}

/**
 * Read-only token check for actor resolution and other non-authenticating
 * uses. Unlike isValidToken() it does NOT update lastSeenAt or persist, so an
 * audit entry has no write side effect.
 */
function isKnownToken(token) {
  if (!token || typeof token !== 'string') return false;
  const a = load();
  return a.tokens.some((t) => t.token === token);
}

/**
 * True while the token is a live session (and no password was reset under it).
 * Updates lastSeenAt in memory on every hit; persists the touch at most once
 * per LAST_SEEN_PERSIST_MS to avoid write amplification.
 */
function isValidToken(token, meta) {
  if (!token || typeof token !== 'string') return false;
  if (isCorrupt()) return false;
  const a = load();
  const entry = a.tokens.find((t) => t.token === token);
  if (!entry) return false;

  const now = Date.now();
  // Sessions expire: absolute 30d from creation, idle 7d since last seen.
  const createdMs = Date.parse(entry.createdAt || '') || 0;
  const idleMs = now - seenMs(entry);
  const absoluteExpired = createdMs > 0 && now - createdMs > SESSION_ABSOLUTE_MS;
  if (absoluteExpired || idleMs > SESSION_IDLE_MS) {
    persistedLastSeen.delete(token);
    const tokens = a.tokens.filter((t) => t.token !== token);
    try {
      save({ ...a, tokens });
    } catch {}
    return false;
  }

  entry.lastSeenAt = new Date(now).toISOString();
  // Keep ip/userAgent lazy-fresh too (cheap, in memory only).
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
      // A failed touch write must not fail authentication; memory is current.
    }
  }
  return true;
}

/**
 * Labelled session list for the admin UI. NEVER returns full tokens - only an
 * 8-char id prefix. `currentToken` marks the caller's own session.
 */
function listSessions(currentToken) {
  const a = load();
  const current = typeof currentToken === 'string' ? currentToken : null;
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

/**
 * Revoke a session by its short id prefix (unambiguous match required).
 * `currentToken` is the caller's own session; revoking it is refused (use
 * logout). Returns:
 *   { ok: true, removed }                    on success
 *   { ok: false, code: 'not_found' }         no match
 *   { ok: false, code: 'ambiguous' }         more than one match
 *   { ok: false, code: 'self' }              it is the caller's session
 */
function revokeSession(id, currentToken) {
  const prefix = String(id || '');
  if (!prefix) return { ok: false, code: 'not_found' };
  const a = load();
  const matches = a.tokens.filter((t) => t.token.startsWith(prefix));
  if (!matches.length) return { ok: false, code: 'not_found' };
  if (matches.length > 1) return { ok: false, code: 'ambiguous' };
  const target = matches[0];
  if (currentToken && target.token === currentToken) return { ok: false, code: 'self' };
  persistedLastSeen.delete(target.token);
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
};
