'use strict';

// Zero-dependency in-process metrics.
//
// Bounded by construction: at most MAX_ROUTE_KEYS distinct route keys (the rest
// aggregate into "other"), fixed histogram buckets (no unbounded sample arrays),
// and a bounded status-code object.
//
// Integration:
//   const metrics = require('./metrics');
//   app.use(metrics.middleware());                     // early, before routes
//   // inside each rate-limit helper, when it rejects:
//   metrics.countRateLimit('handoff');                 // or 'marks' / 'trucksGuardAlerts'

const MAX_ROUTE_KEYS = 200;
const OVERFLOW_KEY = 'other';

// Upper bounds in milliseconds. The final slot is "> last bound".
const BUCKETS = [1, 2, 5, 10, 20, 50, 100, 200, 500, 1000, 2000, 5000, 10000];
const OVERFLOW_INDEX = BUCKETS.length;

const since = new Date().toISOString();
let totalRequests = 0;
const byStatus = Object.create(null);
const routes = new Map(); // key -> counters + histogram

const RATE_LIMIT_NAMES = ['handoff', 'marks', 'trucksGuardAlerts'];
const rateLimits = Object.create(null);
for (const name of RATE_LIMIT_NAMES) rateLimits[name] = 0;

function newRoute() {
  return {
    count: 0,
    errors4xx: 0,
    errors5xx: 0,
    r429: 0,
    // Requests that actually entered the latency histogram (streams skipped).
    timed: 0,
    max: 0,
    buckets: new Array(BUCKETS.length + 1).fill(0),
  };
}

function routeKeyOf(req) {
  // Express sets req.route once a handler matched; the pattern contains :params
  // so cardinality stays low. Unmatched requests all collapse into one key.
  const route = req.route;
  const base = typeof req.baseUrl === 'string' ? req.baseUrl : '';
  const pattern = route && typeof route.path === 'string' ? route.path : null;
  if (!pattern) return 'unmatched';
  return `${req.method || 'GET'} ${base}${pattern}`;
}

function bucketIndex(durationMs) {
  for (let i = 0; i < BUCKETS.length; i++) {
    if (durationMs <= BUCKETS[i]) return i;
  }
  return OVERFLOW_INDEX;
}

function keyFor(rawKey) {
  if (routes.has(rawKey)) return rawKey;
  if (rawKey === OVERFLOW_KEY) return OVERFLOW_KEY;
  if (routes.size >= MAX_ROUTE_KEYS) return OVERFLOW_KEY;
  return rawKey;
}

// An SSE connection's duration is its whole lifetime, not request latency.
// Recording it would push the route's p95/max toward hours, so streamed
// responses still count toward totals/status but never enter the histograms.
function isStreamResponse(res) {
  try {
    const type = typeof res.getHeader === 'function' ? res.getHeader('content-type') : null;
    return typeof type === 'string' && type.toLowerCase().includes('text/event-stream');
  } catch {
    return false;
  }
}

function record(req, res, startNs) {
  const status = res.statusCode;
  const durationMs = Number(process.hrtime.bigint() - startNs) / 1e6;
  const streamed = isStreamResponse(res);

  totalRequests += 1;
  const statusKey = String(status);
  byStatus[statusKey] = (byStatus[statusKey] || 0) + 1;

  const key = keyFor(routeKeyOf(req));
  let entry = routes.get(key);
  if (!entry) {
    entry = newRoute();
    routes.set(key, entry);
  }
  entry.count += 1;
  if (status >= 500) entry.errors5xx += 1;
  else if (status >= 400) entry.errors4xx += 1;
  if (status === 429) entry.r429 += 1;
  if (!streamed) {
    entry.timed += 1;
    if (durationMs > entry.max) entry.max = durationMs;
    entry.buckets[bucketIndex(durationMs)] += 1;
  }
}

/** Express middleware factory. Records on response finish, never on error. */
function middleware() {
  return function metricsMiddleware(req, res, next) {
    const startNs = process.hrtime.bigint();
    res.on('finish', () => {
      try {
        record(req, res, startNs);
      } catch {
        // Metrics must never break a request.
      }
    });
    next();
  };
}

/** Call from a rate limiter when it refuses a request. */
function countRateLimit(route) {
  const name = typeof route === 'string' ? route : 'other';
  rateLimits[name] = (rateLimits[name] || 0) + 1;
}

function percentile(entry, p) {
  // Only timed (non-streamed) requests contribute; see record().
  const total = entry.timed;
  if (!total) return 0;
  // Ceil so the rank is a 1-based count of samples. Without it a single sample
  // (total * 0.5 = 0.5) is satisfied by the first bucket, reporting ~1ms
  // regardless of the real latency.
  const target = Math.ceil(total * p);
  let seen = 0;
  for (let i = 0; i <= OVERFLOW_INDEX; i++) {
    seen += entry.buckets[i];
    if (seen >= target) {
      if (i === OVERFLOW_INDEX) return Math.round(entry.max);
      return BUCKETS[i];
    }
  }
  return Math.round(entry.max);
}

function snapshot() {
  const routeRows = [];
  for (const [route, e] of routes) {
    routeRows.push({
      route,
      count: e.count,
      errors4xx: e.errors4xx,
      errors5xx: e.errors5xx,
      r429: e.r429,
      p50: percentile(e, 0.5),
      p95: percentile(e, 0.95),
      max: Math.round(e.max),
    });
  }
  routeRows.sort((a, b) => b.count - a.count);

  return {
    ok: true,
    since,
    totals: {
      requests: totalRequests,
      byStatus: { ...byStatus },
    },
    routes: routeRows,
    rateLimits: { ...rateLimits },
  };
}

/** Tests only: wipe counters. */
function reset() {
  totalRequests = 0;
  for (const key of Object.keys(byStatus)) delete byStatus[key];
  routes.clear();
  for (const name of Object.keys(rateLimits)) rateLimits[name] = 0;
}

module.exports = {
  MAX_ROUTE_KEYS,
  BUCKETS,
  middleware,
  countRateLimit,
  snapshot,
  reset,
};
