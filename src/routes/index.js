'use strict';


const express = require('express');
const crawler = require('../core/index-crawler');
const registry = require('../core/registry-store');
const { requireDevice } = require('../middleware/device-auth');
const { audit, requireServerAdminApi } = require('../spine');
const { createRateLimiter } = require('../core/rate-limit');

const router = express.Router();

const driversIndexRateLimited = createRateLimiter({ limit: 120, windowMs: 60_000, maxKeys: 10_000 });

router.get('/api/drivers-index', requireDevice, (req, res) => {
  const ip = req.ip || (req.socket && req.socket.remoteAddress) || 'unknown';
  if (driversIndexRateLimited(ip)) {
    return res.status(429).json({ ok: false, error: 'Too many index requests. Slow down.' });
  }
  const idx = crawler.readIndexCached();
  if (!idx) {
    return res.status(404).json({ ok: false, error: 'Index not built yet.' });
  }
  const hash = idx.meta && idx.meta.hash ? idx.meta.hash.slice(0, 32) : `rev-${(idx.meta && idx.meta.revision) || 0}`;
  const etag = `"${hash}"`;
  res.set('etag', etag);
  res.set('cache-control', 'no-store');
  if (req.get('if-none-match') === etag) {
    res.status(304).end();
    return;
  }
  res.json({
    ok: true,
    index: {
      v: idx.v,
      fetchedAt: Date.parse(idx.builtAt || '') || 0,
      incomplete: idx.incomplete || [],
      companies: idx.companies || [],
      truncated: idx.truncated || [],
    },
    meta: idx.meta || null,
  });
});

router.get('/api/rtelogs-index/progress', requireDevice, (req, res) => {
  res.set('cache-control', 'no-store');
  res.json(crawler.progressPayload());
});

router.post('/api/rtelogs-index/rebuild', requireServerAdminApi, (req, res) => {
  crawler.build();
  res.json({ ok: true, started: true });
  audit(req, { action: 'index.rebuild', target: 'drivers-index' });
});

router.get('/api/rtelogs-index/status', requireServerAdminApi, (req, res) => {
  const payload = crawler.statusPayload((s) => s);
  const real = payload.tokenUsedEmail || null;
  res.json({
    ok: true,
    ...payload,
    tokenUsedEmail: real,
    tokenUsedEmailMasked: real ? registry.maskToken(real) : null,
  });
});

router.get('/api/rtelogs-index/history', requireServerAdminApi, (req, res) => {
  const limit = req.query && req.query.limit;
  const entries = crawler.readHistory(limit);
  res.json({ ok: true, count: entries.length, entries });
});

module.exports = router;
