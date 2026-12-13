'use strict';

// Fixed-window in-memory rate limiter.
//
// The handoff route, the marks routes and (before this module) each of them
// carried their own near-identical bucket map. One implementation keeps the
// eviction rules identical everywhere: expired buckets are dropped lazily, and
// a hard key cap protects the process from an unbounded map.

/**
 * IPv6 addresses are bucketed per /64, not per address: a single client
 * normally controls a whole /64 and could otherwise mint unlimited buckets by
 * rotating the interface identifier. IPv4 literals (and IPv4-mapped IPv6) are
 * left exactly as given. Anything that is not a bare address is unchanged.
 */
function normalizeKey(key) {
  if (typeof key !== 'string') return key;
  // Plain IPv4, or IPv4-mapped IPv6 (what a dual-stack socket reports).
  const v4 = /^(?:::ffff:)?(\d{1,3}(?:\.\d{1,3}){3})$/i.exec(key);
  if (v4) return v4[1];
  if (key.indexOf(':') === -1) return key;

  let addr = key.toLowerCase();
  const zone = addr.indexOf('%');
  if (zone !== -1) addr = addr.slice(0, zone);
  const halves = addr.split('::');
  if (halves.length > 2) return key;
  const head = halves[0] ? halves[0].split(':') : [];
  const tail = halves.length === 2 && halves[1] ? halves[1].split(':') : [];
  let groups;
  if (halves.length === 2) {
    const missing = 8 - head.length - tail.length;
    if (missing < 0) return key;
    groups = head.concat(new Array(missing).fill('0'), tail);
  } else {
    groups = head;
  }
  if (groups.length !== 8 || !groups.every((g) => /^[0-9a-f]{1,4}$/.test(g))) return key;
  const hextets = groups.slice(0, 4).map((g) => parseInt(g, 16));

  // Compress the longest zero run (>= 2 hextets) so equal prefixes produce an
  // identical string and therefore one shared bucket.
  let bestStart = -1;
  let bestLen = 0;
  let runStart = -1;
  for (let i = 0; i <= hextets.length; i += 1) {
    if (i < hextets.length && hextets[i] === 0) {
      if (runStart === -1) runStart = i;
    } else if (runStart !== -1) {
      const len = i - runStart;
      if (len > bestLen) {
        bestLen = len;
        bestStart = runStart;
      }
      runStart = -1;
    }
  }
  const hex = hextets.map((g) => g.toString(16));
  const prefix = bestLen >= 2
    ? `${hex.slice(0, bestStart).join(':')}::${hex.slice(bestStart + bestLen).join(':')}`
    : hex.join(':');
  return `${prefix}/64`;
}

/**
 * @param {object} opts
 * @param {number} opts.limit            requests allowed per window per key
 * @param {number} [opts.windowMs]       window length (default 60s)
 * @param {number} [opts.maxKeys]        hard cap on tracked keys
 * @param {() => void} [opts.onLimit]    invoked once per rejected request
 * @returns {(key: string) => boolean}   true when the key is over its limit
 */
function createRateLimiter({ limit, windowMs = 60_000, maxKeys = 10_000, onLimit = null }) {
  let hits = new Map();

  function limited(key) {
    key = normalizeKey(key);
    const now = Date.now();
    // Sliding window: keep the timestamps of accepted hits inside the window.
    // A fixed window let a client send `limit` requests at the very end of one
    // window and another `limit` at the start of the next (~2x limit).
    const entry = hits.get(key) || { stamps: [], resetAt: now + windowMs };
    if (now > entry.resetAt) entry.resetAt = now + windowMs;
    const cutoff = now - windowMs;
    while (entry.stamps.length && entry.stamps[0] <= cutoff) entry.stamps.shift();
    // Sliding window: allow at most `limit` hits in any windowMs span. Once the
    // window is full we reject WITHOUT recording, which keeps the per-key array
    // bounded (a rejected flood can never grow it) and holds the rejection
    // until the oldest accepted hit ages out.
    const over = entry.stamps.length >= limit;
    if (!over) entry.stamps.push(now);
    hits.set(key, entry);

    if (hits.size > maxKeys) {
      for (const [k, v] of hits) if (now > v.resetAt) hits.delete(k);
      while (hits.size > maxKeys) hits.delete(hits.keys().next().value);
    }

    if (over) {
      if (onLimit) onLimit();
      return true;
    }
    return false;
  }

  /** Tests only: drop every bucket. */
  limited.reset = () => {
    hits = new Map();
  };

  return limited;
}

module.exports = { createRateLimiter, normalizeKey };
