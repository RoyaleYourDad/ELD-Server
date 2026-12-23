'use strict';


const express = require('express');
const bus = require('../core/events');
const store = require('../core/store');
const auditStore = require('../core/audit-store');
const recoveries = require('../core/recoveries');
const { adminStore, clientIp, userAgentOf, requireServerAdminApi } = require('../spine');

const SERVER_VERSION = require('../../package.json').version;
const SSE_HEARTBEAT_MS = 15_000;

function countsOf(c) {
  return {
    employees: c.employees.length,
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
    recoveries: recoveries.list(),
    serverTime: new Date().toISOString(),
  });
});

router.get('/api/system/info', (req, res) => {
  res.json({
    version: SERVER_VERSION,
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

  res.write('retry: 3000\n\n');
  res.write(`event: hello\ndata: ${JSON.stringify({ at: new Date().toISOString(), subscribers: bus.subscriberCount() })}\n\n`);

  let beats = 0;
  const heartbeat = setInterval(() => {
    beats += 1;
    // Re-check the session every 60s (every 4th 15s beat) so revoked sessions
    // stop receiving events within a minute.
    if (beats % 4 === 0) {
      const token = req.adminToken;
      const meta = { ip: clientIp(req), userAgent: userAgentOf(req) };
      if (!token || !adminStore.isValidToken(token, meta)) {
        try { res.end(); } catch {}
        cleanup();
        return;
      }
    }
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

  (async () => {
    try {
      for await (const msg of subscriber) {
        if (!msg) continue;
        const payload = msg.data === undefined ? '' : JSON.stringify(msg.data);
        res.write(`event: ${msg.event}\ndata: ${payload}\n\n`);
      }
    } catch {
    } finally {
      cleanup();
    }
  })();

  req.on('close', cleanup);
  req.on('error', cleanup);
  res.on('error', cleanup);
});

module.exports = router;
