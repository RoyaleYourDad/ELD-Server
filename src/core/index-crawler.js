'use strict';

// Server-exclusive driver-index crawler.
//
// The FX Console extension no longer crawls Rtelogs; this module does it with
// the tokens the extensions hand off (registry-store.js). The crawl logic is
// lifted VERBATIM from the old client crawler (tools/fx-console/background.js):
//   - companies: GET /api/dashboards/v3/getcompanies?isActive=true
//   - drivers:   GET /api/logs/v3/logslist?date=<iso>&search=&page=N&perPage=999
//     with the per-company `companyuid` header, paged until total/empty page,
//     parsed by companiesFromApi / driversFromApi.
// Only the transport changed: extension fetch -> Node fetch (injectable for
// tests via buildWith(fetchImpl)).

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const registry = require('./registry-store');
const bus = require('./events');

// Tests point this at a temp dir; production uses ./data next to this file.
const { DATA_DIR } = require('./paths');
const INDEX_FILE = path.join(DATA_DIR, 'drivers-index.json');
const STATUS_FILE = path.join(DATA_DIR, 'index-status.json');
const HISTORY_FILE = path.join(DATA_DIR, 'crawl-history.jsonl');
const HISTORY_ROTATED_FILE = `${HISTORY_FILE}.1`;
// Debug-only schema probe (see captureLogRow below). OFF unless the env flag is
// exactly '1'; when off no extra I/O or JSON work happens at all.
const CAPTURE_LOG_ROWS = process.env.ELD_CAPTURE_LOG_ROWS === '1';
if (CAPTURE_LOG_ROWS) {
  // Strict `=== '1'` means this can never default on. Make the opt-in loud.
  console.warn('[server] WARNING: ELD_CAPTURE_LOG_ROWS is on — raw driver rows will be written to data/');
}
const LOG_SAMPLE_FILE = path.join(DATA_DIR, 'logslist-sample.json');
let logRowCaptured = false;
const HISTORY_MAX_BYTES = 2 * 1024 * 1024;
const HISTORY_READ_DEFAULT = 50;
const HISTORY_READ_MAX = 500;
// Emit crawl.progress at most once per second so a build does not flood SSE
// clients with one event per company.
const PROGRESS_EMIT_MS = 1000;

const API_BASE = 'https://front-api-aws.rtelogs.com';
const FETCH_TIMEOUT_MS = 20000;
const COMPANIES_PER_CHUNK = 4;
const CHUNK_PAUSE_MS = 250;
const MAX_PAGES = 10;

// Build cadence. A run is also kicked on server start when the index file is
// missing or older than this.
const INDEX_INTERVAL_MS = 6 * 60 * 60 * 1000;

let revision = 0;
let running = null; // in-flight build promise (dedupe)
let lastBuild = null; // { ok, at, error, companyCount, driverCount, tokenUsedEmail }
let timer = null; // setInterval handle (guard so it never double-runs)

// LIVE PROGRESS - read by GET /api/rtelogs-index/progress (open route) while a
// build is in flight. Mutated by buildOnce's company loop; read concurrently by
// statusPayload/progressPayload. Kept in memory only (a dead build just
// reports "not running" after restart).
let progress = { running: false, phase: 'idle', done: 0, total: 0, drivers: 0, startedAt: null };

// ---------------------------------------------------------------------------
// Persistence (atomic write, same rule as store.js / registry-store.js)
// ---------------------------------------------------------------------------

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

// Parsed-index cache keyed on mtime+size (same idea as search.js), so the open
// GET /api/drivers-index poll does not re-read + re-parse the file each time.
let indexFileCache = null; // { key, value }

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

// ---------------------------------------------------------------------------
// fx-console index shape (mirrors tools/fx-console/index-store.js exactly)
// ---------------------------------------------------------------------------

// Verbatim from tools/fx-console/index-store.js companiesFromApi (Rtelogs
// companies payload -> fx-console company tuples).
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

// Verbatim from tools/fx-console/index-store.js driversFromApi (driver rows ->
// fx-console driver tuples; the zones map stays empty server-side because
// learned zones are an extension-only concept).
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

// ---------------------------------------------------------------------------
// Rtelogs calls - exact old-loopRefresh request logic, Node fetch transport
// ---------------------------------------------------------------------------

function authHeaders(token, companyUid) {
  // Same header set the old client loop used (Accept + Authorization, plus the
  // per-company `companyuid` header for the driver list).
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

// DEBUG SCHEMA PROBE - enable with ELD_CAPTURE_LOG_ROWS=1, run one rebuild,
// inspect data/logslist-sample.json, then delete the file. This exists purely
// to resolve the logslist row-schema question before anyone writes an
// extractor; it is never part of a normal build. Writes at most one row per
// process (module-level flag) and swallows every error.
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

// Verbatim pagination loop from the old fetchDrivers(): page 1..MAX_PAGES,
// collect rows until `total` is reached or a page comes back empty.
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
    // Debug probe: exactly one raw row, only on page 1, only when opted in.
    if (page === 1 && rows.length) captureLogRow(companyUid, page, total, rows[0]);
    collected.push(...rows);
    if (!rows.length) break;
    if (total != null && collected.length >= total) break;
  }
  return { total: total == null ? collected.length : total, data: collected };
}

// ---------------------------------------------------------------------------
// Content hash / revision
// ---------------------------------------------------------------------------

// Content address of the index: drivers+companies JSON. Identical content ->
// identical hash -> the file is NOT rewritten and the revision is NOT bumped,
// so the served ETag stays and clients keep getting 304s.
function contentHash(index) {
  const h = crypto.createHash('sha256');
  h.update(JSON.stringify({ companies: index.companies, incomplete: index.incomplete }));
  return h.digest('hex');
}

// ---------------------------------------------------------------------------
// Status
// ---------------------------------------------------------------------------

function currentState() {
  if (running) return { state: 'running' };
  const status = readJson(STATUS_FILE) || {};
  if (status.lastError && !status.lastSuccessAt) return { state: 'error', status };
  if (status.lastError && status.lastSuccessAt) {
    // A failure after at least one success: still serving the last good index.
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
    // Additive: companies whose driver list hit the paging ceiling last build.
    truncated: idx && Array.isArray(idx.truncated) ? idx.truncated : [],
    truncatedCount: idx && Array.isArray(idx.truncated) ? idx.truncated.length : 0,
    builtAt: idx ? idx.builtAt : null,
    // Live progress snapshot for admin clients (same shape as progressPayload).
    progress: { ...progress },
  };
}

/**
 * Open progress shape for the extension (no auth): everything the palette and
 * hub need to render "Building index · 12 / 153 companies · 840 drivers".
 */
function progressPayload() {
  return {
    ok: true,
    running: !!progress.running,
    phase: progress.phase,
    done: progress.done,
    total: progress.total,
    drivers: progress.drivers,
    startedAt: progress.startedAt,
    // Server time so clients can age the snapshot.
    serverTime: new Date().toISOString(),
  };
}

// ---------------------------------------------------------------------------
// Build
// ---------------------------------------------------------------------------

function writeStatus(patch) {
  const prev = readJson(STATUS_FILE) || {};
  writeAtomic(STATUS_FILE, { ...prev, ...patch });
}

// ---------------------------------------------------------------------------
// Crawl build history (append-only JSONL, ~2 MB rotation)
// ---------------------------------------------------------------------------
//
// Same discipline as the trucks-guard alerts + audit log: one JSON object per
// line, rotate by rename (Windows needs the old rotation dropped first), skip
// unparseable lines on read. ELD_DATA_DIR is honoured through DATA_DIR.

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
    // No history yet: nothing to rotate.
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

/** Newest-first crawl history across the live file and its rotation. */
function readHistory(limit) {
  const n = Math.max(1, Math.min(HISTORY_READ_MAX, Math.floor(Number(limit) || HISTORY_READ_DEFAULT)));
  const entries = readHistoryLines(HISTORY_ROTATED_FILE).concat(readHistoryLines(HISTORY_FILE));
  return entries
    .map((e, i) => ({ e, i }))
    .sort((a, b) => (Date.parse(b.e.at || '') || 0) - (Date.parse(a.e.at || '') || 0) || b.i - a.i)
    .slice(0, n)
    .map(({ e }) => e);
}

// Throttled crawl.progress emitter: the live progress snapshot is mutated per
// company, but subscribers only need ~1/sec.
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

// ---------------------------------------------------------------------------
// Build
// ---------------------------------------------------------------------------

// One build attempt with ONE token. Appends its own crawl-history entry on
// every terminal path but never emits crawl.done on failure - buildOnce owns
// that so a failed attempt that gets retried does not look like a finished
// crawl to SSE subscribers.
// Returns { state, error?, unauthorized?, silent? } where silent means "do not
// emit crawl.done" (the empty-companies path kept its original no-emit).
async function runAttempt(fetchImpl, tokenPick, startedAt, startedMs) {
  progress = { running: true, phase: 'companies', done: 0, total: 0, drivers: 0, startedAt };
  try {
    // Companies first - identical endpoint/params as the old client loop.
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
        // MAX_PAGES x perPage is a hard ceiling; record when a company's real
        // total exceeds what we could page through. Additive field only - the
        // fetch behaviour and limits are untouched.
        if (Number.isFinite(driverBody.total) && driverBody.data.length < driverBody.total) {
          company.truncated = true;
          truncated.push(company.u);
        }
      } catch (e) {
        if (e && e.code === 'UNAUTHORIZED') throw e;
        incomplete.push(company.u);
      }
      // LIVE PROGRESS: mutate between companies so a concurrent progress poll
      // always sees a consistent { done, total, drivers } snapshot.
      progress = {
        running: true,
        phase: 'drivers',
        done: i + 1,
        total: staging.length,
        drivers: staging.reduce((n, c) => n + (c.dr || []).length, 0),
        startedAt,
      };
      emitProgress();
      // Same pacing as the old client loop.
      if (i < staging.length - 1 && i % COMPANIES_PER_CHUNK === COMPANIES_PER_CHUNK - 1) {
        await new Promise((r) => setTimeout(r, CHUNK_PAUSE_MS));
      }
    }

    const index = {
      v: 1,
      builtAt: startedAt,
      incomplete,
      companies: staging,
      // Additive: company uids whose driver list hit the paging ceiling.
      truncated,
    };

    // Revision bumps ONLY on content change.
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
    // 401/403 -> the token is dead: mark it stale so the retry (and the next
    // tick) exclude it. Everything else is recorded and retried on schedule.
    const unauthorized = e && e.code === 'UNAUTHORIZED';
    if (unauthorized) {
      // Emit registry.stale only for a token that was NOT already stale. Check
      // the bucket before marking so a repeated 401 on the same dead token does
      // not produce a duplicate event. A bus failure must never break a build.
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
    // Preserve any prior lastSuccessAt: a failure after a success must NOT
    // erase the record that a good index exists (currentState() relies on it).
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

// How many distinct tokens one build may try. Bounded to 2 so a 401 failover
// never becomes a loop, even with many stored tokens.
const MAX_TOKEN_ATTEMPTS = 2;

async function buildOnce(fetchImpl = fetch) {
  const startedAt = new Date().toISOString();
  const attempted = [];
  let lastResult = null;

  // In-run token failover: attempt with the picked token; on UNAUTHORIZED mark
  // it stale (done in runAttempt) and re-pick, which now excludes it. Each
  // attempt appends its own crawl-history entry. Success is unchanged.
  for (let attempt = 0; attempt < MAX_TOKEN_ATTEMPTS; attempt++) {
    const tokenPick = registry.pickToken();
    if (!tokenPick) {
      if (attempt === 0) {
        // Nothing usable from the very start: unchanged 'no-token' contract.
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
      // All tokens went stale mid-build: emit the failure now (the last
      // attempt already recorded its status/history).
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
    // Only an auth rejection is worth retrying with a different token. Any
    // other failure (network, empty companies) keeps the old single-attempt
    // behaviour and is retried on schedule.
    if (!result.unauthorized) break;
  }

  // All attempts failed: exactly one crawl.done failure event for the run. The
  // message names every token tried so the history/status are unambiguous.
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

/** Deduped entry point: an in-flight build wins, callers share its result. */
async function build(fetchImpl = fetch) {
  if (running) return running;
  running = buildOnce(fetchImpl)
    .catch((e) => ({ state: 'error', error: String((e && e.message) || e) }))
    .finally(() => {
      running = null;
    });
  return running;
}

// ---------------------------------------------------------------------------
// Schedule
// ---------------------------------------------------------------------------

// One interval per process. Guarded so a second call (tests, HMR) is a no-op.
function startScheduler() {
  if (timer) return;
  // Run on server start when the index is missing or older than the interval.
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
  buildWith: build, // alias: tests inject a fake fetch via buildWith(fetchImpl)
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
