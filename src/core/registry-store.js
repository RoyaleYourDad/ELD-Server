'use strict';

// Token registry for the server-exclusive driver-index crawler.
//
// Extensions hand off their Rtelogs bearer tokens (POST /api/registry/handoff,
// open route). The server stores one bucket per email and uses the tokens to
// crawl companies + drivers. Passwords are never sent, stored or logged here -
// only the bearer token the page already holds.
//
// File: data/token-registry.json
//   {
//     tokens: {
//       [email]: { token, updatedAt (ISO), host, staleAt (ISO | null) }
//     },
//     preferredEmail: string | null
//   }
//
// Same email from multiple PCs lands in ONE bucket; the newest updatedAt wins.
// A 401/403 from Rtelogs marks the bucket stale (staleAt); stale buckets are
// skipped by token selection until a fresh token overwrites them.
//
// Every write goes to a temp file first, then renames over the real file -
// the same crash-safety rule store.js uses for config.json.

const fs = require('fs');
const path = require('path');

// Tests point this at a temp dir; production uses ./data next to this file.
const { DATA_DIR } = require('./paths');
const REGISTRY_FILE = path.join(DATA_DIR, 'token-registry.json');

const MAX_BUCKETS = 100;
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

function emptyRegistry() {
  return { tokens: {}, preferredEmail: null };
}

function ensureDataDir() {
  if (!fs.existsSync(DATA_DIR)) fs.mkdirSync(DATA_DIR, { recursive: true });
}

let cache = null;

function normalize(input) {
  const base = emptyRegistry();
  if (!input || typeof input !== 'object') return base;
  const tokens = {};
  if (input.tokens && typeof input.tokens === 'object') {
    for (const [email, t] of Object.entries(input.tokens)) {
      if (!t || typeof t !== 'object') continue;
      tokens[String(email).toLowerCase()] = {
        token: typeof t.token === 'string' ? t.token : '',
        updatedAt: typeof t.updatedAt === 'string' ? t.updatedAt : null,
        host: typeof t.host === 'string' ? t.host.slice(0, 100) : '',
        staleAt: typeof t.staleAt === 'string' ? t.staleAt : null,
      };
    }
  }
  return {
    tokens,
    preferredEmail:
      typeof input.preferredEmail === 'string' && input.preferredEmail.trim()
        ? input.preferredEmail.trim().toLowerCase()
        : null,
  };
}

function load() {
  if (cache) return cache;
  ensureDataDir();
  if (!fs.existsSync(REGISTRY_FILE)) {
    cache = emptyRegistry();
    return cache;
  }
  try {
    const raw = fs.readFileSync(REGISTRY_FILE, 'utf8');
    cache = normalize(JSON.parse(raw));
  } catch (e) {
    const backup = `${REGISTRY_FILE}.corrupt-${Date.now()}`;
    try {
      fs.renameSync(REGISTRY_FILE, backup);
      console.error(`[registry] token-registry.json was unreadable (${e.message}); moved to ${path.basename(backup)}`);
    } catch {}
    cache = emptyRegistry();
  }
  return cache;
}

function save(registry) {
  ensureDataDir();
  const tmp = `${REGISTRY_FILE}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(registry, null, 2), 'utf8');
  fs.renameSync(tmp, REGISTRY_FILE);
  cache = registry;
  return registry;
}

// Tests only: drop the in-memory cache so the file is re-read from disk.
function reload() {
  cache = null;
  return load();
}

function updatedAtOf(entry) {
  return Date.parse(entry.updatedAt || '') || 0;
}

function staleAtOf(entry) {
  return Date.parse((entry && entry.staleAt) || '') || 0;
}

/**
 * Insert or refresh a bucket. Newest updatedAt wins; a NEW token value clears
 * a stale mark (the fresh token may work again), the SAME token keeps it.
 * Enforces MAX_BUCKETS by dropping stale buckets first, then the oldest ones.
 */
function upsert({ email, token, host }) {
  const r = load();
  const key = String(email).toLowerCase();
  const existing = r.tokens[key] || null;
  const next = {
    token,
    updatedAt: new Date().toISOString(),
    host: String(host || '').slice(0, 100),
    staleAt:
      existing && existing.token === token && existing.staleAt ? existing.staleAt : null,
  };
  r.tokens[key] = next;

  const emails = Object.keys(r.tokens);
  if (emails.length > MAX_BUCKETS) {
    // The just-written bucket is never the victim; stale buckets go first,
    // then the oldest. The admin's preferred account is evicted only as a last
    // resort, so a burst of fresh verified handoffs cannot silently drop it.
    const victims = emails.filter((k) => k !== key);
    victims.sort((a, b) => {
      const aStale = isStale(r.tokens[a]) ? 0 : 1;
      const bStale = isStale(r.tokens[b]) ? 0 : 1;
      if (aStale !== bStale) return aStale - bStale;
      if (aStale === 0) {
        const d = staleAtOf(r.tokens[a]) - staleAtOf(r.tokens[b]);
        if (d) return d;
      }
      const aPreferred = r.preferredEmail === a ? 1 : 0;
      const bPreferred = r.preferredEmail === b ? 1 : 0;
      if (aPreferred !== bPreferred) return aPreferred - bPreferred;
      return updatedAtOf(r.tokens[a]) - updatedAtOf(r.tokens[b]);
    });
    let excess = emails.length - MAX_BUCKETS;
    for (const old of victims) {
      if (excess <= 0) break;
      delete r.tokens[old];
      if (r.preferredEmail === old) r.preferredEmail = null;
      excess -= 1;
    }
  }
  save(r);
  return next;
}

function markStale(email) {
  const r = load();
  const key = String(email).toLowerCase();
  const entry = r.tokens[key];
  if (!entry) return null;
  // Only a real transition (fresh -> stale) returns the entry. An entry that is
  // ALREADY stale returns null, so callers emit `registry.stale` exactly once
  // per token instead of on every unauthorized probe.
  if (entry.staleAt) return null;
  entry.staleAt = new Date().toISOString();
  save(r);
  return entry;
}

function isStale(entry) {
  return !!(entry && entry.staleAt);
}

/**
 * Token selection for the crawler: the preferred email's token when it exists
 * and is not stale, otherwise the freshest non-stale token. Null when the
 * registry has nothing usable (the caller reports state 'no-token').
 */
function pickToken() {
  const r = load();
  const emails = Object.keys(r.tokens);
  if (!emails.length) return null;
  const usable = emails.filter((e) => !isStale(r.tokens[e]));
  if (!usable.length) return null;
  const preferred =
    r.preferredEmail && usable.includes(r.preferredEmail) ? r.preferredEmail : null;
  const pool = preferred ? [preferred] : usable;
  pool.sort((a, b) => updatedAtOf(r.tokens[b]) - updatedAtOf(r.tokens[a]));
  const email = pool[0];
  return { email, token: r.tokens[email].token };
}

/** Admin list rows, freshest first. Tokens are ALWAYS masked here. */
function list() {
  const r = load();
  return Object.entries(r.tokens)
    .map(([email, t]) => ({
      email,
      tokenMasked: maskToken(t.token),
      updatedAt: t.updatedAt,
      ageMinutes: t.updatedAt
        ? Math.max(0, Math.round((Date.now() - (Date.parse(t.updatedAt) || 0)) / 60000))
        : null,
      host: t.host,
      stale: isStale(t),
    }))
    .sort((a, b) => updatedAtOf(b) - updatedAtOf(a));
}

function get(email) {
  const r = load();
  return r.tokens[String(email).toLowerCase()] || null;
}

/** Set the preferred email (null = auto). Unknown email -> { ok: false }. */
function prefer(email) {
  const r = load();
  if (email === null || email === undefined || email === '') {
    r.preferredEmail = null;
    save(r);
    return { ok: true, preferredEmail: null };
  }
  const key = String(email).toLowerCase();
  if (!r.tokens[key]) return { ok: false, error: 'Unknown registry email.' };
  r.preferredEmail = key;
  save(r);
  return { ok: true, preferredEmail: key };
}

function removeEmail(email) {
  const r = load();
  const key = String(email).toLowerCase();
  if (!r.tokens[key]) return { ok: false, error: 'Unknown registry email.' };
  delete r.tokens[key];
  if (r.preferredEmail === key) r.preferredEmail = null;
  save(r);
  return { ok: true, removed: key };
}

function preferredEmail() {
  return load().preferredEmail;
}

function hasAnyToken() {
  return Object.keys(load().tokens).length > 0;
}

/** Display form only: first 6 + ellipsis + last 4. Never log the full token. */
function maskToken(t) {
  const s = String(t == null ? '' : t);
  if (s.length <= 10) return `${s.slice(0, Math.min(6, s.length))}\u2026`;
  return `${s.slice(0, 6)}\u2026${s.slice(-4)}`;
}

module.exports = {
  load,
  reload,
  save,
  upsert,
  markStale,
  isStale,
  pickToken,
  list,
  get,
  prefer,
  preferredEmail,
  removeEmail,
  hasAnyToken,
  maskToken,
  emptyRegistry,
  EMAIL_RE,
  MAX_BUCKETS,
  REGISTRY_FILE,
  DATA_DIR,
};
