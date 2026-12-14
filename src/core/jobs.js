'use strict';


const MIN_INTERVAL_MS = 1000;

const registry = new Map();
let timer = null;
let started = false;

function nowIso() {
  return new Date().toISOString();
}

function normalizeJob(def) {
  if (!def || typeof def !== 'object') return { ok: false, error: 'Job definition must be an object.' };
  const name = typeof def.name === 'string' ? def.name.trim() : '';
  if (!name || name.length > 100) return { ok: false, error: 'Job name is required (max 100 chars).' };
  if (!/^[A-Za-z0-9_.:-]+$/.test(name)) {
    return { ok: false, error: 'Job name may only contain letters, digits, _ . : -' };
  }
  if (typeof def.run !== 'function') return { ok: false, error: 'Job run must be a function.' };
  const intervalMs = Number(def.intervalMs);
  if (!Number.isFinite(intervalMs) || intervalMs < MIN_INTERVAL_MS) {
    return { ok: false, error: `intervalMs must be a number >= ${MIN_INTERVAL_MS}.` };
  }
  return { ok: true, value: { name, intervalMs: Math.floor(intervalMs), run: def.run } };
}

function register(def) {
  const r = normalizeJob(def);
  if (!r.ok) return r;
  const prev = registry.get(r.value.name);
  registry.set(r.value.name, {
    name: r.value.name,
    intervalMs: r.value.intervalMs,
    run: r.value.run,
    running: false,
    lastRun: prev ? prev.lastRun : null,
    nextRun: prev ? prev.nextRun : null,
    lastResult: prev ? prev.lastResult : null,
  });
  if (started) scheduleNext();
  return { ok: true, name: r.value.name };
}

function jobList() {
  return Array.from(registry.values());
}

function nextDue(jobs) {
  let best = null;
  for (const job of jobs) {
    if (job.nextRun == null) {
      job.nextRun = Date.now() + job.intervalMs;
    }
    if (best === null || job.nextRun < best) best = job.nextRun;
  }
  return best;
}

function latestDue(jobs, now) {
  let latest = null;
  for (const job of jobs) {
    if (job.nextRun != null && job.nextRun <= now) {
      if (latest === null || job.nextRun < latest) latest = job.nextRun;
    }
  }
  return latest;
}

async function execute(job) {
  if (job.running) {
    return { ok: false, error: 'Job is already running.', code: 'ALREADY_RUNNING' };
  }
  job.running = true;
  job.lastRun = nowIso();
  const startedAt = Date.now();
  try {
    const value = await job.run();
    job.lastResult = { ok: true, at: nowIso(), durationMs: Date.now() - startedAt, value: value === undefined ? null : value };
  } catch (err) {
    job.lastResult = {
      ok: false,
      at: nowIso(),
      durationMs: Date.now() - startedAt,
      error: String((err && err.message) || err),
    };
  } finally {
    job.running = false;
    job.nextRun = Date.now() + job.intervalMs;
  }
  return job.lastResult;
}

async function runNow(name) {
  const job = registry.get(String(name || ''));
  if (!job) return { ok: false, error: 'Unknown job.', code: 'NOT_FOUND' };
  return execute(job);
}

function scheduleNext() {
  if (!started) return;
  if (timer) {
    clearTimeout(timer);
    timer = null;
  }
  const jobs = jobList();
  if (!jobs.length) return;
  const due = nextDue(jobs);
  if (due == null) return;
  const delay = Math.max(0, due - Date.now());
  timer = setTimeout(tick, delay);
  if (timer.unref) timer.unref();
}

async function tick() {
  timer = null;
  try {
    const now = Date.now();
    const jobs = jobList();
    const dueAt = latestDue(jobs, now);
    if (dueAt != null) {
      for (const job of jobs) {
        if (job.nextRun != null && job.nextRun <= now && !job.running) {
          execute(job).catch(() => {});
        }
      }
    }
  } catch {
  } finally {
    scheduleNext();
  }
}

function start() {
  if (started) return { ok: true, alreadyStarted: true };
  started = true;
  for (const job of registry.values()) {
    if (job.nextRun == null) job.nextRun = Date.now() + job.intervalMs;
  }
  scheduleNext();
  return { ok: true };
}

function stop() {
  started = false;
  if (timer) {
    clearTimeout(timer);
    timer = null;
  }
}

function status() {
  return jobList().map((job) => ({
    name: job.name,
    intervalMs: job.intervalMs,
    running: job.running,
    lastRun: job.lastRun,
    nextRun: job.nextRun ? new Date(job.nextRun).toISOString() : null,
    lastResult: job.lastResult,
  }));
}

function reset() {
  stop();
  registry.clear();
}

module.exports = {
  MIN_INTERVAL_MS,
  register,
  start,
  stop,
  status,
  runNow,
  reset,
};
