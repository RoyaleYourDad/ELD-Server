'use strict';

// ELD Tools Hub — config server
//
// Serves configuration the Chrome extension pulls hourly:
//   - employee directory (email -> operator ID)
//   - Trucks Guard manager list
//   - Copy Info templates + dropdown buttons
//   - Location Review marks, the driver index, alerts and the admin console
//
// Data lives in ./data and starts empty.
//
//   node server.js
//   http://localhost:8787
//
// This file is wiring only: middleware order, router mounting, static files,
// 404/error handling and the scheduler. Every route lives in src/routes/.

const express = require('express');
const path = require('path');
const fs = require('fs');

const bus = require('./src/core/events');
const store = require('./src/core/store');
const metrics = require('./src/core/metrics');
const { createRateLimiter } = require('./src/core/rate-limit');
const jobs = require('./src/core/jobs');
const backup = require('./src/core/backup');
const crawler = require('./src/core/index-crawler');
const adminStore = require('./src/core/admin-store');

const PORT = Number(process.env.PORT) || 8787;
const HOST = process.env.HOST || '0.0.0.0';
const ADMIN_KEY = process.env.ADMIN_KEY || '';

const app = express();
app.disable('x-powered-by');
// Behind a reverse proxy, req.ip and the rate-limit keys are only correct if
// Express is told how many hops of X-Forwarded-For to trust. Off by default:
// trusting that header blindly lets any client spoof its IP. Accepts a numeric
// hop count or a comma-separated list of proxy addresses/subnets.
const TRUST_PROXY = (process.env.ELD_TRUST_PROXY || '').trim();
if (TRUST_PROXY) {
  app.set('trust proxy', /^\d+$/.test(TRUST_PROXY)
    ? Number(TRUST_PROXY)
    : TRUST_PROXY.split(',').map((s) => s.trim()).filter(Boolean));
}

// Request metrics FIRST: it must observe body-parse failures (400s raised by
// express.json) and auth rejections, which happen before any route runs.
app.use(metrics.middleware());
// Expose the in-process event bus as req.bus for any handler that prefers it.
app.use(bus.middleware());

// ---------------------------------------------------------------- host allowlist
//
// DNS-rebinding guard: a page on an attacker-controlled hostname pointed at
// 127.0.0.1 reaches this server with that hostname in the Host header, which
// would make "same-origin" reads possible. Accept only localhost, raw IP
// literals (v4/v6 — this is what keeps LAN access by IP working) and explicit
// ELD_ALLOWED_HOSTS entries (comma-separated, e.g. "eld.example.com").
// ELD_DISABLE_HOST_CHECK=1 turns the check off entirely. The older
// ELD_ALLOW_HOST_CHECK name is kept as an alias for existing deployments.
const ALLOWED_HOSTS = (process.env.ELD_ALLOWED_HOSTS || '')
  .split(',').map((h) => h.trim().toLowerCase()).filter(Boolean);

function hostnameOf(hostHeader) {
  const host = String(hostHeader || '').trim().toLowerCase();
  if (host.startsWith('[')) {
    const end = host.indexOf(']');
    return end === -1 ? host : host.slice(0, end + 1);
  }
  const colon = host.indexOf(':');
  return colon === -1 ? host : host.slice(0, colon);
}

function hostAllowed(hostHeader) {
  const host = hostnameOf(hostHeader);
  if (!host) return false;
  if (host === 'localhost') return true;
  // The extension's shipped default. A company points this name at whichever
  // machine runs the server, so the Host header arrives as this domain.
  if (host === 'admin.eld-tools.com') return true;
  if (ALLOWED_HOSTS.includes(host)) return true;
  const bare = host.startsWith('[') && host.endsWith(']') ? host.slice(1, -1) : host;
  if (/^\d{1,3}(\.\d{1,3}){3}$/.test(bare)) return true; // IPv4 literal
  if (bare.includes(':')) return true; // IPv6 literal
  return false;
}

if (process.env.ELD_DISABLE_HOST_CHECK !== '1' && process.env.ELD_ALLOW_HOST_CHECK !== '1') {
  app.use((req, res, next) => {
    if (hostAllowed(req.headers.host)) return next();
    res.status(403).json({ ok: false, error: 'Host not allowed.' });
  });
}

// Body parsing comes after the host check so a request with a bad Host header
// is rejected before the body is read and parsed.
//
// The global parser is for public routes only (64kb). Protected routes mount
// their own parser AFTER authentication: marks 2mb, import 5mb, alerts 16kb,
// templates 200kb, and smaller limits for the remaining admin writes. This is
// what lets a device signature bind the exact raw body bytes.
const PUBLIC_JSON_PATHS = new Set([
  '/api/admin/setup',
  '/api/admin/login',
  '/api/admin/extension-token',
  '/api/admin/logout',
  '/api/enroll/start',
]);

function isPublicJsonRequest(req) {
  const method = String(req.method || '').toUpperCase();
  if (method === 'GET' || method === 'HEAD' || method === 'OPTIONS') return true;
  return PUBLIC_JSON_PATHS.has(req.path);
}

const publicJson = express.json({ limit: '64kb' });
app.use((req, res, next) => {
  if (!isPublicJsonRequest(req)) return next();
  return publicJson(req, res, next);
});

// Global API limiter: 300 requests / minute / IP.
const apiRateLimited = createRateLimiter({
  limit: 300,
  windowMs: 60_000,
  maxKeys: 10_000,
  onLimit: () => metrics.countRateLimit('api'),
});
app.use('/api', (req, res, next) => {
  const ip = req.ip || (req.socket && req.socket.remoteAddress) || 'unknown';
  if (apiRateLimited(ip)) {
    return res.status(429).json({ ok: false, error: 'Too many requests. Slow down.' });
  }
  return next();
});

// ---------------------------------------------------------------- security headers
//
// Framing is denied at both the legacy and the CSP layer. No script-src: the
// console's index.html carries an inline theme bootstrap script, and a CSP
// without 'unsafe-inline' would break the first paint (flash of wrong theme).
app.use((req, res, next) => {
  res.setHeader('X-Frame-Options', 'DENY');
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Referrer-Policy', 'no-referrer');
  res.setHeader('Content-Security-Policy', "frame-ancestors 'none'");
  next();
});

// ---------------------------------------------------------------- routes
//
// Mount order matters in exactly one place: /api/employees must come before
// nothing else (its router owns its own literal-before-param ordering), but the
// marks router must precede the 404 handler like every other. Routers that
// define full paths are mounted at the root.

app.use(require('./src/routes/enroll'));
app.use(require('./src/routes/device-session'));
app.use(require('./src/routes/device-history'));
app.use(require('./src/routes/admin'));
app.use(require('./src/routes/employees'));
app.use(require('./src/routes/managers'));
app.use(require('./src/routes/content'));
app.use(require('./src/routes/config'));
app.use(require('./src/routes/marks'));
app.use(require('./src/routes/alerts'));
app.use(require('./src/routes/registry'));
app.use(require('./src/routes/index'));
app.use(require('./src/routes/ops'));
app.use(require('./src/routes/system'));

// ---------------------------------------------------------------- admin console (static)
//
// Plain static files served by THIS server on the SAME ORIGIN as the API, so
// everything stays CORS-free and credentials-simple:
//   - the HttpOnly `admin_token` cookie is sent automatically on same-origin
//     fetches to /api/* (Path=/, SameSite=Strict);
//   - `new EventSource('/api/events')` works with the cookie and no CORS;
//   - assets and API share one origin, so relative URLs just work.
//
// No view engine, no templating, no build step: just express.static.
const PUBLIC_DIR = path.join(__dirname, 'public');
const INDEX_HTML = path.join(PUBLIC_DIR, 'index.html');
const { isAdminAuthed } = require('./src/spine');

// /ui/kit.html is the internal style inventory: not part of the product UI.
// Gate it BEFORE the static mount so it 404s (not 401/403) for anyone without
// an admin session, exactly like a file that does not exist. The path is
// decoded and lowercased first so encoded or differently-cased variants cannot
// slip past the check on a case-insensitive filesystem.
app.use('/ui', (req, res, next) => {
  let p = req.path;
  try { p = decodeURIComponent(p); } catch { /* malformed escape: use raw path */ }
  p = p.replace(/\\/g, '/').toLowerCase();
  if (p !== '/kit.html' || isAdminAuthed(req)) return next();
  res.status(404).type('text/plain').send('Not found');
});

app.use('/ui', express.static(PUBLIC_DIR, { etag: true, maxAge: 0, index: 'index.html' }));

// SPA fallback: client-side routes (e.g. /people) must boot the console. Never
// for /api/*, never for a missing /ui asset, never for non-GET.
// The index file's existence is probed once at startup, not per request: a
// synchronous fs.existsSync() in the hot path is needless disk I/O.
const HAS_INDEX_HTML = fs.existsSync(INDEX_HTML);
app.use((req, res, next) => {
  if (req.method !== 'GET') return next();
  if (req.path === '/api' || req.path.startsWith('/api/')) return next();
  if (req.path === '/ui' || req.path.startsWith('/ui/')) return next();
  if (!HAS_INDEX_HTML) return next();
  res.sendFile(INDEX_HTML);
});

// ---------------------------------------------------------------- 404

app.use((req, res) => {
  if (req.path === '/api' || req.path.startsWith('/api/')) {
    return res.status(404).json({ ok: false, error: `No route for ${req.method} ${req.path}` });
  }
  res.status(404).type('text/plain').send('Not found');
});

// ---------------------------------------------------------------- errors

app.use((err, req, res, next) => {
  const status = err.status || 500;
  console.error(`[server] ${req.method} ${req.path} -> ${status}: ${err.message}`);
  if (res.headersSent) return next(err);
  // 5xx is an internal failure: log the detail, return a generic message so
  // stack/implementation detail never leaks to clients. 4xx messages are
  // intentionally client-facing and pass through.
  const message = status >= 500 ? 'Internal server error.' : err.message || 'Request failed';
  res.status(status).json({ ok: false, error: message });
});

// ---------------------------------------------------------------- start

function start() {
  if (process.env.ELD_ALLOW_LEGACY_CLIENTS === '1') {
    console.warn(
      '[server] WARNING: ELD_ALLOW_LEGACY_CLIENTS=1 — unsigned marks and alerts are accepted for migration. Turn this off once every device is enrolled.'
    );
  }
  if (process.env.ELD_REQUIRE_DEVICE === '0' && process.env.NODE_ENV !== 'production') {
    console.warn(
      '[server] WARNING: ELD_REQUIRE_DEVICE=0 — non-production servers accept unsigned requests where device signatures are optional.'
    );
  }

  // Optional TLS: set both ELD_TLS_CERT and ELD_TLS_KEY to serve HTTPS
  // directly (no proxy needed). Any other combination stays plain HTTP.
  const TLS_CERT = process.env.ELD_TLS_CERT || '';
  const TLS_KEY = process.env.ELD_TLS_KEY || '';
  const useTls = Boolean(TLS_CERT && TLS_KEY);
  const scheme = useTls ? 'https' : 'http';

  let server;
  if (useTls) {
    try {
      server = require('https').createServer(
        { cert: fs.readFileSync(TLS_CERT), key: fs.readFileSync(TLS_KEY) },
        app,
      );
    } catch (err) {
      // Bad path/permission/format: fail loudly instead of silently falling
      // back to HTTP, which would expose the console in cleartext.
      console.error(`[server] TLS setup failed (${err.message}); refusing to start.`);
      process.exit(1);
    }
  } else {
    server = require('http').createServer(app);
  }

  server.listen(PORT, HOST, () => {
    const c = store.get();
    console.log('');
    console.log('  ELD Tools Hub — config server');
    console.log('  ------------------------------');
    console.log(`  listening   ${scheme}://${HOST === '0.0.0.0' ? 'localhost' : HOST}:${PORT}`);
    console.log(`  LAN clients ${scheme}://<this-machine-ip>:${PORT}`);
    console.log(`  tls         ${useTls ? `on (${TLS_CERT})` : 'off (set ELD_TLS_CERT + ELD_TLS_KEY)'}`);
    console.log(`  data file   ${store.CONFIG_FILE}`);
    console.log(`  revision    ${c.revision}${c.updatedAt ? ` (updated ${c.updatedAt})` : ' (empty)'}`);
    console.log(`  admin key   ${ADMIN_KEY ? 'legacy value set (not enforced)' : 'not set (not required)'}`);
    console.log(`  admin pw    ${adminStore.hasPassword() ? 'SET (write APIs gated)' : 'NOT SET — POST /api/admin/setup to set it'}`);
    console.log('');

    // Driver-index crawler: builds now if the index is missing/older than the
    // interval, then every INDEX_INTERVAL_MS. All failures are caught inside.
    crawler.startScheduler();

    // Jobs scheduler: ONLY here, never on module require (tests import the app
    // and must not schedule anything). One safe job: a nightly unified backup,
    // exactly the same call POST /api/backup makes (capped at 10 files, never
    // touches tokens). No automatic marks prune is registered: deleting mark
    // data on a timer without an operator-chosen retention period would be
    // destructive, so pruning stays an explicit admin action.
    jobs.register({
      name: 'backup-nightly',
      intervalMs: 24 * 60 * 60 * 1000,
      run: async () => backup.create(),
    });
    jobs.start();
  });
}

// Run directly (`node server.js`) -> start. Required by tests -> export the
// express app so they can boot it on an ephemeral port with an isolated data
// dir; requiring this module must not bind a port.
if (require.main === module) {
  start();
}

module.exports = app;
