'use strict';

// Health, audit log and the admin Server-Sent-Events stream.
//
//   GET /api/health   OPEN  - version, revision, counts
//   GET /api/audit    admin - append-only admin write log, newest first
//   GET /api/events   admin - SSE over the in-process bus
//
// The SSE stream is one connection per admin tab, capped at MAX_SUBSCRIBERS.
// The initial `retry:` + `hello` event lets a client confirm the stream, and a
// 15s `: ping` comment keeps proxies from idling the connection out.

const express = require('express');
const bus = require('../core/events');
const store = require('../core/store');
const auditStore = require('../core/audit-store');
const { requireServerAdminApi } = require('../spine');

const SERVER_VERSION = require('../../package.json').version;
const SSE_HEARTBEAT_MS = 15_000;

function countsOf(c) {
  return {
    employees: c.employees.length,
    managers: c.managers.length,
    templates: c.templates.templates.length,
    buttons: c.templates.dropdownButtons.length,
  };
}

const router = express.Router();

router.get('/api/health', (req, res) => {
  const c = store.get();
  res.json({
    ok: true,
    service: 'eld-tools-config-server',
    version: SERVER_VERSION,
    revision: c.revision,
    updatedAt: c.updatedAt,
    counts: countsOf(c),
    serverTime: new Date().toISOString(),
  });
});

// Read-only deployment flags for the console's legacy-client warning banner.
router.get('/api/system/info', (req, res) => {
  res.json({
    version: SERVER_VERSION,
    legacyClients: process.env.ELD_ALLOW_LEGACY_CLIENTS === '1',
    // Enforcement is ON unless explicitly disabled, so "=== '1'" would report
    // false on a default install. Report the effective default instead.
    deviceRequired: process.env.ELD_REQUIRE_DEVICE !== '0',
  });
});

router.get('/api/audit', requireServerAdminApi, (req, res) => {
  const q = req.query || {};
  const page = auditStore.readPage({
    limit: q.limit,
    offset: q.offset,
    action: typeof q.action === 'string' ? q.action : undefined,
    target: typeof q.target === 'string' ? q.target : undefined,
    since: typeof q.since === 'string' ? q.since : undefined,
  });
  res.json({ ok: true, count: page.entries.length, entries: page.entries, total: page.total, offset: page.offset });
});

router.get('/api/events', requireServerAdminApi, (req, res) => {
  const subscriber = bus.subscribe();
  if (!subscriber) {
    return res.status(503).json({ ok: false, error: 'Too many event subscribers. Try again later.' });
  }

  res.status(200);
  res.setHeader('Content-Type', 'text/event-stream; charset=utf-8');
  res.setHeader('Cache-Control', 'no-store');
  res.setHeader('Connection', 'keep-alive');
  res.setHeader('X-Accel-Buffering', 'no');
  if (res.flushHeaders) res.flushHeaders();

  // Initial control lines: reconnect delay + a hello marker.
  res.write('retry: 3000\n\n');
  res.write(`event: hello\ndata: ${JSON.stringify({ at: new Date().toISOString(), subscribers: bus.subscriberCount() })}\n\n`);

  const heartbeat = setInterval(() => {
    try {
      res.write(': ping\n\n');
    } catch {
      cleanup();
    }
  }, SSE_HEARTBEAT_MS);
  if (heartbeat.unref) heartbeat.unref();

  let alive = true;
  function cleanup() {
    if (!alive) return;
    alive = false;
    clearInterval(heartbeat);
    try { subscriber.close(); } catch {}
  }

  // Pump the subscriber's bounded queue onto the socket. A write failure (client
  // gone) just closes this subscriber; it never bubbles up to the process.
  (async () => {
    try {
      for await (const msg of subscriber) {
        if (!msg) continue;
        const payload = msg.data === undefined ? '' : JSON.stringify(msg.data);
        res.write(`event: ${msg.event}\ndata: ${payload}\n\n`);
      }
    } catch {
      // Ignore: the socket is gone.
    } finally {
      cleanup();
    }
  })();

  req.on('close', cleanup);
  req.on('error', cleanup);
  res.on('error', cleanup);
});

module.exports = router;
