'use strict';


function normalizeKey(key) {
  if (typeof key !== 'string') return key;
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

function createRateLimiter({ limit, windowMs = 60_000, maxKeys = 10_000, onLimit = null }) {
  let hits = new Map();

  function limited(key) {
    key = normalizeKey(key);
    const now = Date.now();
    const entry = hits.get(key) || { stamps: [], resetAt: now + windowMs };
    if (now > entry.resetAt) entry.resetAt = now + windowMs;
    const cutoff = now - windowMs;
    while (entry.stamps.length && entry.stamps[0] <= cutoff) entry.stamps.shift();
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

  limited.reset = () => {
    hits = new Map();
  };

  return limited;
}

module.exports = { createRateLimiter, normalizeKey };
