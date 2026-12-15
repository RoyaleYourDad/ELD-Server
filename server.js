'use strict';


const env = require('./src/core/env');
const ENV_INFO = env.loadEnv();

const express = require('express');
const path = require('path');
const fs = require('fs');
const net = require('net');

const bus = require('./src/core/events');
const store = require('./src/core/store');
const metrics = require('./src/core/metrics');
const { createRateLimiter } = require('./src/core/rate-limit');
const jobs = require('./src/core/jobs');
const backup = require('./src/core/backup');
const marksStore = require('./src/core/marks-store');
const crawler = require('./src/core/index-crawler');
const adminStore = require('./src/core/admin-store');

const PORT = Number(process.env.PORT) || 8787;
const HOST = process.env.HOST || '0.0.0.0';
const ADMIN_KEY = process.env.ADMIN_KEY || '';

const app = express();
app.disable('x-powered-by');
const TRUST_PROXY = (process.env.ELD_TRUST_PROXY || '').trim();
if (TRUST_PROXY) {
  app.set('trust proxy', /^\d+$/.test(TRUST_PROXY)
    ? Number(TRUST_PROXY)
    : TRUST_PROXY.split(',').map((s) => s.trim()).filter(Boolean));
}

app.use(metrics.middleware());
app.use(bus.middleware());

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
  if (host === 'admin.eld-tools.com') return true;
  if (ALLOWED_HOSTS.includes(host)) return true;
  const bare = host.startsWith('[') && host.endsWith(']') ? host.slice(1, -1) : host;
  if (/^\d{1,3}(\.\d{1,3}){3}$/.test(bare)) return true;
  if (net.isIPv6(bare)) return true;
  return false;
}

if (process.env.ELD_DISABLE_HOST_CHECK !== '1' && process.env.ELD_ALLOW_HOST_CHECK !== '1') {
  app.use((req, res, next) => {
    if (hostAllowed(req.headers.host)) return next();
    res.status(403).json({ ok: false, error: 'Host not allowed.' });
  });
}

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

const PUBLIC_DIR = path.join(__dirname, 'public');
const INDEX_HTML = path.join(PUBLIC_DIR, 'index.html');
const { isAdminAuthed } = require('./src/spine');

app.use('/ui', (req, res, next) => {
  let p = req.path;
  try { p = decodeURIComponent(p); } catch {   }
  p = p.replace(/\\/g, '/').toLowerCase();
  if (p !== '/kit.html' || isAdminAuthed(req)) return next();
  res.status(404).type('text/plain').send('Not found');
});

app.use('/ui', express.static(PUBLIC_DIR, { etag: true, maxAge: 0, index: 'index.html' }));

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

  server.listen(PORT, HOST, () => {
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
    console.log(`  admin key   ${ADMIN_KEY ? 'legacy value set (not enforced)' : 'not set (not required)'}`);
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
  });
}

if (require.main === module) {
  start();
}

module.exports = app;
