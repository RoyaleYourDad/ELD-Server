'use strict';


const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const registry = require('./registry-store');
const bus = require('./events');

const { DATA_DIR } = require('./paths');
const INDEX_FILE = path.join(DATA_DIR, 'drivers-index.json');
const STATUS_FILE = path.join(DATA_DIR, 'index-status.json');
const HISTORY_FILE = path.join(DATA_DIR, 'crawl-history.jsonl');
const HISTORY_ROTATED_FILE = `${HISTORY_FILE}.1`;
const CAPTURE_LOG_ROWS = process.env.ELD_CAPTURE_LOG_ROWS === '1';
if (CAPTURE_LOG_ROWS) {
  console.warn('[server] WARNING: ELD_CAPTURE_LOG_ROWS is on — raw driver rows will be written to data/');
}
const LOG_SAMPLE_FILE = path.join(DATA_DIR, 'logslist-sample.json');
let logRowCaptured = false;
const HISTORY_MAX_BYTES = 2 * 1024 * 1024;
const HISTORY_READ_DEFAULT = 50;
const HISTORY_READ_MAX = 500;
const PROGRESS_EMIT_MS = 1000;

const API_BASE = 'https://front-api-aws.rtelogs.com';
const FETCH_TIMEOUT_MS = 20000;
const COMPANIES_PER_CHUNK = 4;
const CHUNK_PAUSE_MS = 250;
const MAX_PAGES = 10;

const INDEX_INTERVAL_MS = 6 * 60 * 60 * 1000;

let revision = 0;
let running = null;
let lastBuild = null;
let timer = null;

let progress = { running: false, phase: 'idle', done: 0, total: 0, drivers: 0, startedAt: null };


function ensureDataDir() {
  if (!fs.existsSync(DATA_DIR)) fs.mkdirSync(DATA_DIR, { recursive: true });
}

function writeAtomic(file, value) {
  ensureDataDir();
  const tmp = `${file}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(value, null, 2), 'utf8');
  fs.renameSync(tmp, file);
}

function readJson(file) {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch {
    return null;
  }
}

let indexFileCache = null;

function readIndexCached() {
  let key;
  try {
    const st = fs.statSync(INDEX_FILE);
    key = `${st.mtimeMs}:${st.size}`;
  } catch {
    indexFileCache = null;
    return null;
  }
  if (indexFileCache && indexFileCache.key === key) return indexFileCache.value;
  const value = readJson(INDEX_FILE);
  indexFileCache = { key, value };
  return value;
}


function companiesFromApi(payload) {
  const list = (payload && payload.companies) || [];
  const out = [];
  for (const c of list) {
    if (!c || !c.uid) continue;
    out.push({
      u: c.uid,
      n: (c.name || '').trim(),
      d: c.usdot == null ? '' : String(c.usdot),
      p: c.publicId == null ? '' : String(c.publicId),
      t: c.tz && c.tz.value ? c.tz.value : null,
      k: Number.isFinite(c.activeTrucks) ? c.activeTrucks : null,
      dr: [],
    });
  }
  return out.sort((a, b) => a.n.localeCompare(b.n));
}

function driversFromApi(payload) {
  const rows = (payload && payload.data) || [];
  const out = [];
  const seen = new Set();
  for (const row of rows) {
    const d = row && row.driver;
    if (!d || !d.uid || seen.has(d.uid)) continue;
    seen.add(d.uid);
    out.push([
      d.uid,
      (d.first_name || '').trim(),
      (d.second_name || '').trim(),
      (d.username || '').trim(),
      d.publicId == null ? '' : String(d.publicId),
      null,
    ]);
  }
  out.sort((a, b) => `${a[1]} ${a[2]}`.localeCompare(`${b[1]} ${b[2]}`));
  return out;
}


function authHeaders(token, companyUid) {
  const headers = { Accept: 'application/json' };
  if (token) headers.Authorization = token;
  if (companyUid) headers.companyuid = companyUid;
  return headers;
}

async function apiGet(fetchImpl, pathName, token, companyUid) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), FETCH_TIMEOUT_MS);
  try {
    const res = await fetchImpl(`${API_BASE}${pathName}`, {
      headers: authHeaders(token, companyUid),
      signal: controller.signal,
    });
    if (res.status === 401 || res.status === 403) {
      throw Object.assign(new Error(`HTTP ${res.status}`), { code: 'UNAUTHORIZED' });
    }
    if (!res.ok) {
      throw Object.assign(new Error(`HTTP ${res.status}`), { code: 'HTTP', status: res.status });
    }
    return await res.json();
  } finally {
    clearTimeout(timer);
  }
}

function captureLogRow(companyUid, page, total, row) {
  if (!CAPTURE_LOG_ROWS || logRowCaptured) return;
  logRowCaptured = true;
  try {
    ensureDataDir();
    const sample = {
      capturedAt: new Date().toISOString(),
      companyUid,
      page,
      total: total == null ? null : total,
      row,
    };
    fs.writeFileSync(LOG_SAMPLE_FILE, JSON.stringify(sample, null, 2), 'utf8');
  } catch (e) {
    console.error(`[crawler] logslist sample capture failed: ${e.message}`);
  }
}

async function fetchDrivers(fetchImpl, token, companyUid) {
  const stamp = encodeURIComponent(new Date().toISOString());
  const collected = [];
  let total = null;
  for (let page = 1; page <= MAX_PAGES; page++) {
    const body = await apiGet(
      fetchImpl,
      `/api/logs/v3/logslist?date=${stamp}&search=&page=${page}&perPage=999`,
      token,
      companyUid
    );
    const rows = (body && body.data) || [];
    if (typeof body.total === 'number') total = body.total;
    if (page === 1 && rows.length) captureLogRow(companyUid, page, total, rows[0]);
    collected.push(...rows);
    if (!rows.length) break;
    if (total != null && collected.length >= total) break;
  }
  return { total: total == null ? collected.length : total, data: collected };
}


function contentHash(index) {
  const h = crypto.createHash('sha256');
  h.update(JSON.stringify({ companies: index.companies, incomplete: index.incomplete }));
  return h.digest('hex');
}


function currentState() {
  if (running) return { state: 'running' };
  const status = readJson(STATUS_FILE) || {};
  if (status.lastError && !status.lastSuccessAt) return { state: 'error', status };
  if (status.lastError && status.lastSuccessAt) {
    return { state: 'ok', status };
  }
  if (status.lastSuccessAt) return { state: 'ok', status };
  if (status.lastAttemptAt) return { state: 'error', status };
  return { state: 'idle', status };
}

function statusPayload(maskToken) {
  const { state, status } = currentState();
  const idx = readJson(INDEX_FILE);
  return {
    state,
    lastBuild: {
      at: (status && status.lastAttemptAt) || null,
      ok: !!status && !!status.lastSuccessAt,
      companyCount: (status && status.companyCount) || 0,
      driverCount: (status && status.driverCount) || 0,
      revision: (status && status.revision) || 0,
      lastError: (status && status.lastError) || null,
      lastSuccessAt: (status && status.lastSuccessAt) || null,
    },
    tokenUsedEmail: (status && status.tokenUsedEmail) ? maskToken(status.tokenUsedEmail) : null,
    indexed: !!idx,
    companyCount: idx ? (idx.companies || []).length : 0,
    driverCount: idx ? (idx.companies || []).reduce((n, c) => n + (c.dr || []).length, 0) : 0,
    truncated: idx && Array.isArray(idx.truncated) ? idx.truncated : [],
    truncatedCount: idx && Array.isArray(idx.truncated) ? idx.truncated.length : 0,
    builtAt: idx ? idx.builtAt : null,
    progress: { ...progress },
  };
}

function progressPayload() {
  return {
    ok: true,
    running: !!progress.running,
    phase: progress.phase,
    done: progress.done,
    total: progress.total,
    drivers: progress.drivers,
    startedAt: progress.startedAt,
    serverTime: new Date().toISOString(),
  };
}


function writeStatus(patch) {
  const prev = readJson(STATUS_FILE) || {};
  writeAtomic(STATUS_FILE, { ...prev, ...patch });
}


function rotateHistoryIfNeeded() {
  try {
    const st = fs.statSync(HISTORY_FILE);
    if (st.size <= HISTORY_MAX_BYTES) return;
    try {
      fs.renameSync(HISTORY_FILE, HISTORY_ROTATED_FILE);
    } catch {
      try { fs.unlinkSync(HISTORY_ROTATED_FILE); } catch {}
      fs.renameSync(HISTORY_FILE, HISTORY_ROTATED_FILE);
    }
  } catch {
  }
}

function appendHistory(entry) {
  try {
    ensureDataDir();
    rotateHistoryIfNeeded();
    fs.appendFileSync(HISTORY_FILE, `${JSON.stringify(entry)}\n`);
  } catch (e) {
    console.error(`[crawler] crawl-history write failed: ${e.message}`);
  }
}

function readHistoryLines(file) {
  const out = [];
  let raw;
  try {
    raw = fs.readFileSync(file, 'utf8');
  } catch {
    return out;
  }
  for (const line of raw.split('\n')) {
    if (!line.trim()) continue;
    try {
      const parsed = JSON.parse(line);
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) out.push(parsed);
    } catch {}
  }
  return out;
}

function readHistory(limit) {
  const n = Math.max(1, Math.min(HISTORY_READ_MAX, Math.floor(Number(limit) || HISTORY_READ_DEFAULT)));
  const entries = readHistoryLines(HISTORY_ROTATED_FILE).concat(readHistoryLines(HISTORY_FILE));
  return entries
    .map((e, i) => ({ e, i }))
    .sort((a, b) => (Date.parse(b.e.at || '') || 0) - (Date.parse(a.e.at || '') || 0) || b.i - a.i)
    .slice(0, n)
    .map(({ e }) => e);
}

let lastProgressEmit = 0;
function emitProgress() {
  const now = Date.now();
  if (now - lastProgressEmit < PROGRESS_EMIT_MS) return;
  lastProgressEmit = now;
  try {
    bus.emit('crawl.progress', {
      done: progress.done,
      total: progress.total,
      drivers: progress.drivers,
    });
  } catch {}
}


async function runAttempt(fetchImpl, tokenPick, startedAt, startedMs) {
  progress = { running: true, phase: 'companies', done: 0, total: 0, drivers: 0, startedAt };
  try {
    const body = await apiGet(fetchImpl, '/api/dashboards/v3/getcompanies?isActive=true', tokenPick.token);
    const staging = companiesFromApi(body);
    if (!staging.length) {
      const msg = 'The API returned no active companies.';
      writeStatus({ lastAttemptAt: startedAt, lastError: msg });
      progress = { running: false, phase: 'error', done: 0, total: 0, drivers: 0, startedAt };
      appendHistory({
        at: new Date().toISOString(),
        durationMs: Date.now() - startedMs,
        ok: false,
        companyCount: 0,
        driverCount: 0,
        incompleteCount: 0,
        tokenEmail: tokenPick.email,
        error: msg,
        revision: (readJson(STATUS_FILE) || {}).revision || 0,
        changed: false,
      });
      return { state: 'error', error: msg };
    }

    progress = { running: true, phase: 'drivers', done: 0, total: staging.length, drivers: 0, startedAt };

    const incomplete = [];
    const truncated = [];
    for (let i = 0; i < staging.length; i++) {
      const company = staging[i];
      try {
        const driverBody = await fetchDrivers(fetchImpl, tokenPick.token, company.u);
        company.dr = driversFromApi(driverBody);
        if (Number.isFinite(driverBody.total) && driverBody.data.length < driverBody.total) {
          company.truncated = true;
          truncated.push(company.u);
        }
      } catch (e) {
        if (e && e.code === 'UNAUTHORIZED') throw e;
        incomplete.push(company.u);
      }
      progress = {
        running: true,
        phase: 'drivers',
        done: i + 1,
        total: staging.length,
        drivers: staging.reduce((n, c) => n + (c.dr || []).length, 0),
        startedAt,
      };
      emitProgress();
      if (i < staging.length - 1 && i % COMPANIES_PER_CHUNK === COMPANIES_PER_CHUNK - 1) {
        await new Promise((r) => setTimeout(r, CHUNK_PAUSE_MS));
      }
    }

    const index = {
      v: 1,
      builtAt: startedAt,
      incomplete,
      companies: staging,
      truncated,
    };

    const hash = contentHash(index);
    const prev = readJson(INDEX_FILE);
    const prevHash = prev && prev.meta && prev.meta.hash;
    const changed = !prev || prevHash !== hash;
    if (changed) {
      index.meta = { builtAt: index.builtAt, source: 'server', revision: (prev && prev.meta && prev.meta.revision) || 0, hash };
      index.meta.revision = (index.meta.revision || 0) + 1;
      writeAtomic(INDEX_FILE, index);
      revision = index.meta.revision;
    } else {
      revision = prev.meta.revision;
    }

    writeStatus({
      lastAttemptAt: startedAt,
      lastSuccessAt: new Date().toISOString(),
      lastError: null,
      companyCount: staging.length,
      driverCount: staging.reduce((n, c) => n + (c.dr || []).length, 0),
      revision,
      tokenUsedEmail: tokenPick.email,
    });
    lastBuild = { ok: true, at: startedAt, companyCount: staging.length, driverCount: index.companies.reduce((n, c) => n + (c.dr || []).length, 0), tokenUsedEmail: tokenPick.email };
    progress = { running: false, phase: 'done', done: staging.length, total: staging.length, drivers: index.companies.reduce((n, c) => n + (c.dr || []).length, 0), startedAt };
    const durationMs = Date.now() - startedMs;
    appendHistory({
      at: new Date().toISOString(),
      durationMs,
      ok: true,
      companyCount: staging.length,
      driverCount: progress.drivers,
      incompleteCount: incomplete.length,
      tokenEmail: tokenPick.email,
      error: null,
      revision,
      changed,
    });
    try {
      bus.emit('crawl.done', { ok: true, revision, changed, durationMs });
    } catch {}
    return { state: 'ok', changed, revision, companyCount: staging.length, tokenUsedEmail: tokenPick.email };
  } catch (e) {
    const unauthorized = e && e.code === 'UNAUTHORIZED';
    if (unauthorized) {
      const prior = registry.get(tokenPick.email);
      const wasStale = !!(prior && prior.staleAt);
      registry.markStale(tokenPick.email);
      if (!wasStale) {
        try {
          bus.emit('registry.stale', { email: tokenPick.email });
        } catch {}
      }
    }
    const msg = unauthorized
      ? `Rtelogs rejected the token (${tokenPick.email}) - marked stale.`
      : `Refresh stopped: ${(e && e.message) || 'unknown error'}`;
    writeStatus({ lastAttemptAt: startedAt, lastError: msg, tokenUsedEmail: tokenPick.email });
    lastBuild = { ok: false, at: startedAt, error: msg, tokenUsedEmail: tokenPick.email };
    progress = { running: false, phase: 'error', done: progress.done || 0, total: progress.total || 0, drivers: progress.drivers || 0, startedAt };
    const durationMs = Date.now() - startedMs;
    appendHistory({
      at: new Date().toISOString(),
      durationMs,
      ok: false,
      companyCount: 0,
      driverCount: 0,
      incompleteCount: 0,
      tokenEmail: tokenPick.email,
      error: msg,
      revision: (readJson(STATUS_FILE) || {}).revision || 0,
      changed: false,
    });
    return { state: 'error', error: msg, unauthorized, durationMs };
  }
}

const MAX_TOKEN_ATTEMPTS = 2;

async function buildOnce(fetchImpl = fetch) {
  const startedAt = new Date().toISOString();
  const attempted = [];
  let lastResult = null;

  for (let attempt = 0; attempt < MAX_TOKEN_ATTEMPTS; attempt++) {
    const tokenPick = registry.pickToken();
    if (!tokenPick) {
      if (attempt === 0) {
        writeStatus({ lastAttemptAt: new Date().toISOString(), lastError: 'no-token' });
        progress = { running: false, phase: 'no-token', done: 0, total: 0, drivers: 0, startedAt: progress.startedAt };
        appendHistory({
          at: new Date().toISOString(),
          durationMs: 0,
          ok: false,
          companyCount: 0,
          driverCount: 0,
          incompleteCount: 0,
          tokenEmail: null,
          error: 'no-token',
          revision: (readJson(STATUS_FILE) || {}).revision || 0,
          changed: false,
        });
        try {
          bus.emit('crawl.done', { ok: false, revision, changed: false, durationMs: 0 });
        } catch {}
        return { state: 'no-token' };
      }
      const durationMs = lastResult ? lastResult.durationMs : 0;
      try {
        bus.emit('crawl.done', { ok: false, revision, changed: false, durationMs });
      } catch {}
      return { state: 'error', error: lastResult ? lastResult.error : 'no-token' };
    }

    attempted.push(tokenPick.email);
    const result = await runAttempt(fetchImpl, tokenPick, startedAt, Date.now());
    if (result.state === 'ok') return result;
    lastResult = result;
    if (!result.unauthorized) break;
  }

  if (attempted.length > 1) {
    const msg = `All ${attempted.length} token attempts failed (${attempted.join(', ')}).`;
    writeStatus({ lastAttemptAt: startedAt, lastError: msg });
    lastBuild = { ok: false, at: startedAt, error: msg, tokenUsedEmail: attempted[attempted.length - 1] || null };
  }
  const durationMs = lastResult ? lastResult.durationMs : 0;
  try {
    bus.emit('crawl.done', { ok: false, revision, changed: false, durationMs });
  } catch {}
  return { state: 'error', error: lastResult ? lastResult.error : 'unknown error' };
}

async function build(fetchImpl = fetch) {
  if (running) return running;
  running = buildOnce(fetchImpl)
    .catch((e) => ({ state: 'error', error: String((e && e.message) || e) }))
    .finally(() => {
      running = null;
    });
  return running;
}


function startScheduler() {
  if (timer) return;
  const idx = readJson(INDEX_FILE);
  const builtAt = idx && Date.parse(idx.builtAt || '') || 0;
  if (!idx || Date.now() - builtAt > INDEX_INTERVAL_MS) build();

  timer = setInterval(() => build(), INDEX_INTERVAL_MS);
  if (timer.unref) timer.unref();
}

function stopScheduler() {
  if (timer) {
    clearInterval(timer);
    timer = null;
  }
}

module.exports = {
  API_BASE,
  INDEX_INTERVAL_MS,
  INDEX_FILE,
  STATUS_FILE,
  HISTORY_FILE,
  HISTORY_ROTATED_FILE,
  companiesFromApi,
  driversFromApi,
  authHeaders,
  apiGet,
  fetchDrivers,
  contentHash,
  build,
  buildWith: build,
  buildOnce,
  statusPayload,
  progressPayload,
  startScheduler,
  stopScheduler,
  readJson,
  readIndexCached,
  writeAtomic,
  readHistory,
  appendHistory,
};
