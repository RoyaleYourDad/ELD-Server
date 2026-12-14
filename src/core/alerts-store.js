'use strict';


const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const { DATA_DIR } = require('./paths');
const ALERTS_FILE = path.join(DATA_DIR, 'trucks-guard-alerts.jsonl');
const ALERTS_ROTATED_FILE = `${ALERTS_FILE}.1`;
const ACKS_FILE = path.join(DATA_DIR, 'trucks-guard-alerts-acks.json');

const ALERTS_MAX_BYTES = 2 * 1024 * 1024;
const GET_LIMIT = 200;
const RATE_LIMIT = 20;
const RATE_WINDOW_MS = 60_000;
const RATE_MAX_KEYS = 10_000;

function ensureDataDir() {
  if (!fs.existsSync(DATA_DIR)) fs.mkdirSync(DATA_DIR, { recursive: true });
}


function newId() {
  return crypto.randomBytes(8).toString('hex');
}

function legacyId(entry) {
  const at = typeof entry.at === 'string' ? entry.at : '';
  const email = typeof entry.email === 'string' ? entry.email : '';
  const route = typeof entry.route === 'string' ? entry.route : '';
  return crypto.createHash('sha1').update(`${at}\u0000${email}\u0000${route}`).digest('hex').slice(0, 16);
}


function rotateIfNeeded() {
  try {
    const st = fs.statSync(ALERTS_FILE);
    if (st.size <= ALERTS_MAX_BYTES) return;
    try {
      fs.renameSync(ALERTS_FILE, ALERTS_ROTATED_FILE);
    } catch {
      try {
        fs.unlinkSync(ALERTS_ROTATED_FILE);
      } catch {}
      fs.renameSync(ALERTS_FILE, ALERTS_ROTATED_FILE);
    }
  } catch {
  }
}


function appendAlert(fields) {
  const entry = {
    id: newId(),
    at: new Date().toISOString(),
    email: fields.email,
    host: fields.host,
    route: fields.route,
    company: fields.company,
    reason: fields.reason,
    clientTimestamp: fields.clientTimestamp || null,
    ip: fields.ip,
  };
  ensureDataDir();
  rotateIfNeeded();
  fs.appendFileSync(ALERTS_FILE, `${JSON.stringify(entry)}\n`);
  return entry.id;
}


function readLines(file) {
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
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) out.push(parsed);
    } catch {
    }
  }
  return out;
}

function loadAcks() {
  try {
    const parsed = JSON.parse(fs.readFileSync(ACKS_FILE, 'utf8'));
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : {};
  } catch {
    return {};
  }
}

function saveAcks(acks) {
  ensureDataDir();
  const tmp = `${ACKS_FILE}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(acks, null, 2), 'utf8');
  fs.renameSync(tmp, ACKS_FILE);
}

function readAllEntries() {
  const acks = loadAcks();
  const raw = [...readLines(ALERTS_ROTATED_FILE), ...readLines(ALERTS_FILE)];

  const byId = new Map();
  for (const entry of raw) {
    if (!entry || typeof entry !== 'object') continue;
    const id = typeof entry.id === 'string' && entry.id ? entry.id : legacyId(entry);
    const ack = acks[id];
    const normalized = {
      ...entry,
      id,
      acked: !!ack,
      ackedAt: ack && typeof ack.at === 'string' ? ack.at : null,
    };
    byId.set(id, normalized);
  }

  return [...byId.values()].sort((a, b) => {
    const ta = Date.parse(a.at || '') || 0;
    const tb = Date.parse(b.at || '') || 0;
    return tb - ta;
  });
}

function pageArgs({ limit = GET_LIMIT, offset = 0 } = {}) {
  const cap = Math.max(1, Math.min(100000, Math.floor(Number(limit) || GET_LIMIT)));
  const off = Math.max(0, Math.floor(Number(offset) || 0));
  return { cap, off };
}

function readAlerts({ limit = GET_LIMIT, offset = 0 } = {}) {
  const { cap, off } = pageArgs({ limit, offset });
  return readAllEntries().slice(off, off + cap);
}

function readAlertsPage({ limit = GET_LIMIT, offset = 0 } = {}) {
  const { cap, off } = pageArgs({ limit, offset });
  const entries = readAllEntries();
  return { alerts: entries.slice(off, off + cap), total: entries.length, offset: off };
}


function ack(id, { by = 'admin' } = {}) {
  if (typeof id !== 'string' || !id) return null;
  const exists = readAlerts({ limit: 100000 }).some((e) => e.id === id);
  if (!exists) return null;

  const acks = loadAcks();
  if (acks[id] && typeof acks[id].at === 'string') {
    return { ok: true, id, ackedAt: acks[id].at };
  }
  const at = new Date().toISOString();
  acks[id] = { at, by: typeof by === 'string' ? by.slice(0, 254) : 'admin' };
  saveAcks(acks);
  return { ok: true, id, ackedAt: at };
}


function hourKey(d) {
  const pad = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}`;
}

function stats() {
  const entries = readAlerts({ limit: 100000 });
  const byReason = {};
  const byHour = {};
  const emailCounts = new Map();
  const companyCounts = new Map();
  let unacked = 0;

  const now = Date.now();
  const dayAgo = now - 24 * 60 * 60 * 1000;

  for (const e of entries) {
    const reason = typeof e.reason === 'string' && e.reason ? e.reason : 'unknown';
    byReason[reason] = (byReason[reason] || 0) + 1;

    if (!e.acked) unacked += 1;

    if (typeof e.email === 'string' && e.email) {
      emailCounts.set(e.email, (emailCounts.get(e.email) || 0) + 1);
    }
    if (typeof e.company === 'string' && e.company) {
      companyCounts.set(e.company, (companyCounts.get(e.company) || 0) + 1);
    }

    const t = Date.parse(e.at || '') || 0;
    if (t && t >= dayAgo && t <= now) {
      const k = hourKey(new Date(t));
      byHour[k] = (byHour[k] || 0) + 1;
    }
  }

  const topOf = (map, keyName) =>
    [...map.entries()]
      .sort((a, b) => b[1] - a[1])
      .slice(0, 10)
      .map(([k, count]) => ({ [keyName]: k, count }));

  return {
    ok: true,
    total: entries.length,
    byReason,
    byHour,
    topEmails: topOf(emailCounts, 'email'),
    topCompanies: topOf(companyCounts, 'company'),
    unacked,
  };
}


const { createRateLimiter } = require('./rate-limit');

const alertRateLimited = createRateLimiter({
  limit: RATE_LIMIT,
  windowMs: RATE_WINDOW_MS,
  maxKeys: RATE_MAX_KEYS,
});

function resetRateLimit() {
  alertRateLimited.reset();
}

module.exports = {
  DATA_DIR,
  ALERTS_FILE,
  ALERTS_ROTATED_FILE,
  ACKS_FILE,
  ALERTS_MAX_BYTES,
  GET_LIMIT,
  RATE_LIMIT,
  RATE_WINDOW_MS,
  newId,
  legacyId,
  appendAlert,
  rotateIfNeeded,
  readAlerts,
  readAlertsPage,
  loadAcks,
  ack,
  stats,
  alertRateLimited,
  resetRateLimit,
};
