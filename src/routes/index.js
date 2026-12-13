'use strict';

// Server-built driver index for FX Console.
//
//   GET  /api/drivers-index              OPEN - extensions download it
//   GET  /api/rtelogs-index/progress     OPEN - live build counters
//   POST /api/rtelogs-index/rebuild      admin
//   GET  /api/rtelogs-index/status       admin
//   GET  /api/rtelogs-index/history      admin
//
// The index is server-exclusive: the crawler builds it, extensions download
// it. No client ever crawls.

const express = require('express');
const crawler = require('../core/index-crawler');
const registry = require('../core/registry-store');
const { requireDevice } = require('../middleware/device-auth');
const { audit, requireServerAdminApi } = require('../spine');
const { createRateLimiter } = require('../core/rate-limit');

const router = express.Router();

// 120 requests / minute / IP is far above a real extension's poll cadence and
// well below disk-stress levels. The progress endpoint is intentionally NOT
// limited (the extension polls it during a build).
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
  // ETag = content hash of the index: an unchanged crawl leaves the ETag (and
  // the revision) untouched, so clients keep getting 304s (~0 KB polls).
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
    // fx-console index shape exactly (index-store.js normalizeIndex fields).
    index: {
      v: idx.v,
      fetchedAt: Date.parse(idx.builtAt || '') || 0,
      incomplete: idx.incomplete || [],
      companies: idx.companies || [],
      // Additive: companies whose driver list hit the paging ceiling.
      truncated: idx.truncated || [],
    },
    meta: idx.meta || null,
  });
});

// OPEN live progress (the extension polls it while a build runs, without auth).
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
  // `tokenUsedEmail` must be the REAL account email (a UI shows "token used:
  // <email>"). statusPayload routes that field through the supplied masker, so
  // pass an identity masker and compute the masked display form here.
  const payload = crawler.statusPayload((s) => s);
  const real = payload.tokenUsedEmail || null;
  res.json({
    ok: true,
    ...payload,
    tokenUsedEmail: real,
    tokenUsedEmailMasked: real ? registry.maskToken(real) : null,
  });
});

// Crawl build history (newest first). Admin-gated, capped at 500.
router.get('/api/rtelogs-index/history', requireServerAdminApi, (req, res) => {
  const limit = req.query && req.query.limit;
  const entries = crawler.readHistory(limit);
  res.json({ ok: true, count: entries.length, entries });
});

module.exports = router;
