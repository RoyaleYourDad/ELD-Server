'use strict';


const env = require('./src/core/env');
const ENV_INFO = env.loadEnv();

const express = require('express');
const path = require('path');
const fs = require('fs');

const bus = require('./src/core/events');
const store = require('./src/core/store');
const metrics = require('./src/core/metrics');
const { createRateLimiter } = require('./src/core/rate-limit');
const jobs = require('./src/core/jobs');
const backup = require('./src/core/backup');
const marksStore = require('./src/core/marks-store');
const crawler = require('./src/core/index-crawler');
const adminStore = require('./src/core/admin-store');
const accessKey = require('./src/middleware/access-key');
const { isAdminAuthed } = require('./src/spine');

const PORT = Number(process.env.PORT) || 8787;
const HOST = process.env.HOST || '0.0.0.0';
const TLS_ON = Boolean(process.env.ELD_TLS_CERT && process.env.ELD_TLS_KEY);

const app = express();
app.disable('x-powered-by');
const TRUST_PROXY = (process.env.ELD_TRUST_PROXY || '').trim();
if (TRUST_PROXY) {
  app.set('trust proxy', /^\d+$/.test(TRUST_PROXY)
    ? Number(TRUST_PROXY)
    : TRUST_PROXY.split(',').map((s) => s.trim()).filter(Boolean));
}

app.use(metrics.middleware());

// Any Host header is accepted. The server may be reached through any custom
// DNS name, proxy or port; access control lives on the admin password, not on
// the URL it was reached through. Reads are public unless ELD_ACCESS_KEY is set;
// every write is admin-gated.
const PUBLIC_JSON_PATHS = new Set([
  '/api/admin/setup',
  '/api/admin/login',
  '/api/admin/extension-token',
  '/api/admin/logout',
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

app.use((req, res, next) => {
  res.setHeader('X-Frame-Options', 'DENY');
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Referrer-Policy', 'no-referrer');
  res.setHeader('Content-Security-Policy', "frame-ancestors 'none'");
  next();
});


// Without "trust proxy" every proxied client shares one rate limit and one
// login lockout, so point it out once.
let proxyWarned = Boolean(TRUST_PROXY);
app.use((req, res, next) => {
  if (!proxyWarned && req.get('x-forwarded-for')) {
    proxyWarned = true;
    console.warn('[server] Requests arrive through a proxy but ELD_TRUST_PROXY is not set. All clients share one rate limit and login lockout. Set ELD_TRUST_PROXY=1 for one proxy.');
  }
  next();
});

app.use(accessKey.requireAccessKey(isAdminAuthed));

app.use(require('./src/routes/admin'));
app.use(require('./src/routes/tools'));
app.use(require('./src/routes/employees'));
app.use(require('./src/routes/content'));
app.use(require('./src/routes/config'));
app.use(require('./src/routes/marks'));
app.use(require('./src/routes/registry'));
app.use(require('./src/routes/index'));
app.use(require('./src/routes/ops'));
app.use(require('./src/routes/source'));
app.use(require('./src/routes/system'));

const PUBLIC_DIR = path.join(__dirname, 'public');
const INDEX_HTML = path.join(PUBLIC_DIR, 'index.html');

app.use('/ui', (req, res, next) => {
  let p = req.path;
  try { p = decodeURIComponent(p); } catch {   }
  p = p.replace(/\\/g, '/').toLowerCase();
  if (p !== '/kit.html' || isAdminAuthed(req)) return next();
  res.status(404).type('text/plain').send('Not found');
});

// The admin console gets a strict CSP (self only). Tool files keep their
// frame-permissive headers. Inline styles remain allowed until page cleanup.
app.use('/ui', (req, res, next) => {
  res.setHeader(
    'Content-Security-Policy',
    "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; connect-src 'self'; frame-ancestors 'none'"
  );
  if (TLS_ON) res.setHeader('Strict-Transport-Security', 'max-age=15552000');
  next();
});

app.use('/ui', express.static(PUBLIC_DIR, { etag: true, maxAge: 0, index: 'index.html' }));

const FAVICON_SVG = path.join(PUBLIC_DIR, 'favicon.svg');
app.get('/favicon.svg', (req, res) => res.type('image/svg+xml').sendFile(FAVICON_SVG));
app.get('/favicon.ico', (req, res) => res.type('image/svg+xml').sendFile(FAVICON_SVG));

const HAS_INDEX_HTML = fs.existsSync(INDEX_HTML);
app.use((req, res, next) => {
  if (req.method !== 'GET') return next();
  if (req.path === '/api' || req.path.startsWith('/api/')) return next();
  if (req.path === '/ui' || req.path.startsWith('/ui/')) return next();
  if (!HAS_INDEX_HTML) return next();
  res.sendFile(INDEX_HTML);
});


app.use((req, res) => {
  if (req.path === '/api' || req.path.startsWith('/api/')) {
    return res.status(404).json({ ok: false, error: `No route for ${req.method} ${req.path}` });
  }
  res.status(404).type('text/plain').send('Not found');
});


app.use((err, req, res, next) => {
  const status = err.status || 500;
  console.error(`[server] ${req.method} ${req.path} -> ${status}: ${err.message}`);
  if (res.headersSent) return next(err);
  const message = status >= 500 ? 'Internal server error.' : err.message || 'Request failed';
  res.status(status).json({ ok: false, error: message });
});


function start() {
  const accessKeyError = accessKey.configError();
  if (accessKeyError) {
    console.error(`[server] ${accessKeyError} Refusing to start.`);
    process.exit(1);
  }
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
      console.error(`[server] TLS setup failed (${err.message}); refusing to start.`);
      process.exit(1);
    }
  } else {
    server = require('http').createServer(app);
  }

  const onListening = () => {
    const c = store.get();
    console.log('');
    console.log('  ELD Tools Hub — config server');
    console.log('  ------------------------------');
    console.log(`  listening   ${scheme}://${HOST === '0.0.0.0' ? 'localhost' : HOST}:${PORT}`);
    console.log(`  LAN clients ${scheme}://<this-machine-ip>:${PORT}`);
    console.log(`  tls         ${useTls ? `on (${TLS_CERT})` : 'off (set ELD_TLS_CERT + ELD_TLS_KEY)'}`);
    console.log(`  data file   ${store.CONFIG_FILE}`);
    console.log(
      `  env file    ${
        ENV_INFO.loaded
          ? `${ENV_INFO.file} (${ENV_INFO.count} var${ENV_INFO.count === 1 ? '' : 's'} loaded)`
          : 'not found (using process env + defaults)'
      }`
    );
    console.log(`  revision    ${c.revision}${c.updatedAt ? ` (updated ${c.updatedAt})` : ' (empty)'}`);
    console.log(`  access key  ${process.env.ELD_ACCESS_KEY ? 'SET (reads need it)' : 'not set (reads are public)'}`);
    console.log(`  admin pw    ${adminStore.hasPassword() ? 'SET (write APIs gated)' : 'NOT SET — POST /api/admin/setup to set it'}`);
    console.log('');

    crawler.startScheduler();

    jobs.register({
      name: 'backup-nightly',
      intervalMs: 24 * 60 * 60 * 1000,
      run: async () => backup.create(),
    });

    try {
      marksStore.pruneMarksOlderThan(marksStore.MARK_RETENTION_DAYS);
    } catch (err) {
      console.error(`[marks] startup prune failed (${err.message})`);
    }

    jobs.register({
      name: 'marks-prune-daily',
      intervalMs: 24 * 60 * 60 * 1000,
      run: async () => marksStore.pruneMarksOlderThan(marksStore.MARK_RETENTION_DAYS),
    });

    jobs.start();
  };

  // Graceful shutdown: stop jobs and SSE streams, close the listener, and
  // force-exit after 5s if something still hangs.
  let shuttingDown = false;
  const shutdown = (signal) => {
    if (shuttingDown) return;
    shuttingDown = true;
    console.log(`[server] ${signal} received; shutting down`);
    try { crawler.stopScheduler(); } catch {}
    try { jobs.stop(); } catch {}
    try { bus.closeAll(); } catch {}
    try { server.close(); } catch {}
    setTimeout(() => process.exit(0), 5000).unref();
  };
  process.once('SIGINT', () => shutdown('SIGINT'));
  process.once('SIGTERM', () => shutdown('SIGTERM'));

  // "0.0.0.0" listens on IPv4 only. Chrome resolves "localhost" to IPv6 ::1
  // first, so bind dual-stack "::" to serve both localhost and LAN clients.
  const primaryHost = HOST === '0.0.0.0' ? '::' : HOST;
  server.once('error', (err) => {
    if (primaryHost !== HOST && ['EAFNOSUPPORT', 'EADDRNOTAVAIL', 'EINVAL'].includes(err.code)) {
      server.listen(PORT, HOST, onListening);
      return;
    }
    throw err;
  });
  server.listen(PORT, primaryHost, onListening);
}

if (require.main === module) {
  start();
}

module.exports = app;
