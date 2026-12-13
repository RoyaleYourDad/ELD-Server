'use strict';

// Cross-entity substring search: employees, driver index, marks, guard alerts.
//
// Degrades gracefully: a missing/corrupt index or alerts file yields an empty
// group, never a throw. The driver index is cached by (path, mtime, size) so
// the 139 KB JSON is parsed once, not per query.

const fs = require('fs');
const path = require('path');

const store = require('./store');
const marks = require('./marks-store');

const { DATA_DIR } = require('./paths');
const INDEX_FILE = path.join(DATA_DIR, 'drivers-index.json');
const ALERTS_FILE = path.join(DATA_DIR, 'trucks-guard-alerts.jsonl');
const ALERTS_ROTATED = `${ALERTS_FILE}.1`;

const DEFAULT_LIMIT = 20;
const MAX_LIMIT = 50;

// ---------------------------------------------------------------- index cache
let indexCache = null; // { key, companies }

function indexCacheKey() {
  try {
    const st = fs.statSync(INDEX_FILE);
    return `${st.mtimeMs}:${st.size}`;
  } catch {
    return null;
  }
}

function indexCompanies() {
  const key = indexCacheKey();
  if (!key) {
    indexCache = null;
    return [];
  }
  if (indexCache && indexCache.key === key) return indexCache.companies;
  try {
    const idx = JSON.parse(fs.readFileSync(INDEX_FILE, 'utf8'));
    const companies = Array.isArray(idx && idx.companies) ? idx.companies : [];
    indexCache = { key, companies };
    return companies;
  } catch {
    indexCache = null;
    return [];
  }
}

// ---------------------------------------------------------------- helpers
function norm(value) {
  return typeof value === 'string' ? value.toLowerCase() : '';
}

function hitIndex(haystack, needle) {
  return norm(haystack).includes(needle);
}

function rank(haystack, needle) {
  const h = norm(haystack);
  if (h.startsWith(needle)) return 0;
  return 1;
}

function clampLimit(limit) {
  const n = Math.floor(Number(limit) || DEFAULT_LIMIT);
  return Math.max(1, Math.min(MAX_LIMIT, n));
}

// ---------------------------------------------------------------- groups
function searchEmployees(q, limit) {
  const rows = [];
  const c = store.get();
  for (const e of c.employees || []) {
    if (!e || typeof e !== 'object') continue;
    const fields = [e.email, e.name, e.operatorId, e.internalId];
    if (!fields.some((f) => hitIndex(f, q))) continue;
    rows.push({
      name: e.name || null,
      email: e.email || null,
      operatorId: e.operatorId || null,
      internalId: e.internalId || null,
      _rank: Math.min(rank(e.email, q), rank(e.name, q), rank(e.operatorId, q), rank(e.internalId, q)),
    });
  }
  rows.sort((a, b) => a._rank - b._rank);
  return rows.slice(0, limit).map(({ _rank, ...r }) => r);
}

function searchDrivers(q, limit) {
  const rows = [];
  for (const company of indexCompanies()) {
    const companyName = company && company.n ? company.n : '';
    const dr = company && Array.isArray(company.dr) ? company.dr : [];
    for (const d of dr) {
      // tuple: [uid, first, second, username, publicId, zones]
      if (!Array.isArray(d)) continue;
      const uid = d[0];
      const name = `${d[1] || ''} ${d[2] || ''}`.trim();
      const username = d[3];
      const publicId = d[4];
      if (![uid, name, username, publicId, companyName].some((f) => hitIndex(f, q))) continue;
      rows.push({
        uid: uid || null,
        name: name || null,
        username: username || null,
        publicId: publicId || null,
        company: companyName || null,
        _rank: Math.min(rank(name, q), rank(uid, q), rank(username, q), rank(companyName, q)),
      });
    }
  }
  rows.sort((a, b) => a._rank - b._rank);
  return rows.slice(0, limit).map(({ _rank, ...r }) => r);
}

function searchMarks(q, limit) {
  const raw = marks.load();
  const rows = [];
  for (const [email, bucket] of Object.entries(raw)) {
    if (email === '$meta') continue;
    if (!hitIndex(email, q)) continue;
    const counts = marks.countBucket((bucket && bucket.marks) || {});
    rows.push({
      email,
      drivers: counts.driverCount,
      items: counts.markCount,
      revision: Number.isFinite(bucket && bucket.revision) ? bucket.revision : 0,
      updatedAt: (bucket && bucket.updatedAt) || null,
      _rank: rank(email, q),
    });
  }
  rows.sort((a, b) => a._rank - b._rank);
  return rows.slice(0, limit).map(({ _rank, ...r }) => r);
}

function readAlertLines(file) {
  let raw;
  try {
    raw = fs.readFileSync(file, 'utf8');
  } catch {
    return [];
  }
  const out = [];
  for (const line of raw.split('\n')) {
    if (!line.trim()) continue;
    try {
      const parsed = JSON.parse(line);
      if (parsed && typeof parsed === 'object') out.push(parsed);
    } catch {}
  }
  return out;
}

function searchAlerts(q, limit) {
  const entries = readAlertLines(ALERTS_ROTATED).concat(readAlertLines(ALERTS_FILE));
  const rows = [];
  for (const a of entries) {
    if (!a || typeof a !== 'object') continue;
    if (![a.email, a.company].some((f) => hitIndex(f, q))) continue;
    rows.push({
      at: a.at || null,
      email: a.email || null,
      company: a.company || null,
      reason: a.reason || null,
      host: a.host || null,
      _rank: Math.min(rank(a.email, q), rank(a.company, q)),
    });
  }
  rows.sort((a, b) => a._rank - b._rank || (Date.parse(b.at || '') || 0) - (Date.parse(a.at || '') || 0));
  return rows.slice(0, limit).map(({ _rank, ...r }) => r);
}

/**
 * Search every group. Case-insensitive substring match, prefix hits first.
 * Empty/whitespace query returns empty groups.
 */
function search(q, { limit } = {}) {
  const query = typeof q === 'string' ? q.trim().toLowerCase() : '';
  const n = clampLimit(limit);
  if (!query) return { employees: [], drivers: [], marks: [], alerts: [] };

  const safe = (fn, fallback) => {
    try {
      return fn(query, n);
    } catch {
      return fallback;
    }
  };

  return {
    employees: safe(searchEmployees, []),
    drivers: safe(searchDrivers, []),
    marks: safe(searchMarks, []),
    alerts: safe(searchAlerts, []),
  };
}

/** Tests only: forget the cached index. */
function resetCache() {
  indexCache = null;
}

module.exports = {
  DEFAULT_LIMIT,
  MAX_LIMIT,
  INDEX_FILE,
  ALERTS_FILE,
  search,
  resetCache,
};
