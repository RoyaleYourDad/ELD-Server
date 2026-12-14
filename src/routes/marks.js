'use strict';


const express = require('express');
const bus = require('../core/events');
const store = require('../core/store');
const marks = require('../core/marks-store');
const registry = require('../core/registry-store');
const activity = require('../core/device-activity');
const deviceStore = require('../core/device-store');
const metrics = require('../core/metrics');
const { createRateLimiter } = require('../core/rate-limit');
const { requireDeviceOrLegacy, jsonBody } = require('../middleware/device-auth');
const { clientIp, auditActor, audit, isAdminAuthed, requireServerAdminApi } = require('../spine');

const state = () => store.get();

const marksRateLimited = createRateLimiter({
  limit: 60,
  windowMs: 60_000,
  maxKeys: 10_000,
  onLimit: () => metrics.countRateLimit('marks'),
});

function lrEmailOf(req) {
  const raw = req.get && req.get('x-lr-email');
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim().toLowerCase();
  if (!trimmed || trimmed.length > 254 || !registry.EMAIL_RE.test(trimmed)) return null;
  return trimmed;
}

function lrSourceOf(req) {
  const raw = req.get && req.get('x-lr-source');
  return typeof raw === 'string' && raw.trim().toLowerCase() === 'zms' ? 'zms' : 'rtelogs';
}

function bindingOf(req) {
  if (req.device) {
    const email = lrEmailOf(req);
    if (!email) {
      return {
        error: {
          status: 400,
          code: 'IDENTITY_REQUIRED',
          message: 'Signed marks requests must carry the signed-in portal account in x-lr-email.',
        },
      };
    }
    // Scope: a device may only touch the portal account it is actually signed
    // in as. The signed-in account is what the device reports via
    // /api/device/identity (and the Rtelogs handoff); letting the header name
    // any bucket would let one PC read or write another account's marks by
    // accident (a stale tab, a copied profile).
    const source = lrSourceOf(req);
    const device = deviceStore.getDevice(req.device.deviceId);
    const reported = device && device.identities && device.identities[source];
    if (!reported || String(reported.email || '').trim().toLowerCase() !== email) {
      return {
        error: {
          status: 403,
          code: 'IDENTITY_MISMATCH',
          message: `This device is signed in as ${
            (reported && reported.email) || 'no known account'
          } on ${source}; it may not access ${email}'s marks. The signed-in account is vouched automatically - retry.`,
        },
      };
    }
    return { email };
  }

  if (isAdminAuthed(req)) {
    const email = validEmail(req.query && req.query.as);
    if (!email) {
      return {
        error: { status: 400, message: 'Admin marks requests require ?as=<employee email>.' },
      };
    }
    return { email };
  }

  const email = lrEmailOf(req);
  if (!email) {
    return { error: { status: 400, message: 'Missing or invalid x-lr-email header.' } };
  }
  return { email };
}

function validEmail(raw) {
  const email = String(raw || '').toLowerCase();
  if (!registry.EMAIL_RE.test(email) || email.length > 254) return null;
  return email;
}

function safeFilenamePart(raw) {
  return String(raw == null ? '' : raw).replace(/[^A-Za-z0-9._@-]/g, '_');
}

function validBucketKey(raw) {
  const key = String(raw || '').trim().toLowerCase();
  if (!key || key.length > 260) return null;
  const identity = marks.bucketIdentity(key);
  if (!identity.email || !registry.EMAIL_RE.test(identity.email) || identity.email.length > 254) {
    return null;
  }
  return identity.key;
}

function adminMarksTarget(req) {
  const raw = req.query && typeof req.query.as === 'string' ? req.query.as.trim() : '';
  if (!raw) {
    return { error: 'Admin marks requests require ?as=<employee email>.' };
  }
  const key = validBucketKey(raw);
  if (!key) {
    return { error: 'Invalid ?as employee email or bucket key.' };
  }
  return { key };
}

function linkedEmployee(email, source = 'rtelogs') {
  if (!email) return null;
  const field = source === 'zms' ? 'zmsEmail' : 'email';
  return (
    state().employees.find(
      (e) => e && typeof e[field] === 'string' && e[field].trim().toLowerCase() === email
    ) || null
  );
}

function marksActor(req) {
  return { by: auditActor(req), actorDetail: `ip:${clientIp(req)}` };
}

function markItemKeys(marksObj) {
  const keys = new Set();
  if (!marksObj || typeof marksObj !== 'object' || Array.isArray(marksObj)) return keys;
  for (const [uid, bucket] of Object.entries(marksObj)) {
    if (!bucket || typeof bucket !== 'object' || Array.isArray(bucket)) continue;
    for (const itemId of Object.keys(bucket)) {
      if (itemId === '__meta') continue;
      keys.add(`${uid}\u0000${itemId}`);
    }
  }
  return keys;
}

const router = express.Router();


router.get('/api/lr/marks', requireDeviceOrLegacy, (req, res) => {
  const ip = req.ip || (req.socket && req.socket.remoteAddress) || 'unknown';
  if (marksRateLimited(ip)) {
    return res.status(429).json({ ok: false, error: 'Too many marks requests. Slow down.' });
  }

  const binding = bindingOf(req);
  if (binding.error) {
    const payload = { ok: false, error: binding.error.message };
    if (binding.error.code) payload.code = binding.error.code;
    return res.status(binding.error.status).json(payload);
  }
  const email = binding.email;
  const source = lrSourceOf(req);

  const bucketKey = marks.bucketKeyFor(email, source);
  const bucket = marks.getBucket(bucketKey);


  const revision = bucket ? bucket.revision : 0;
  const updatedAt = bucket ? bucket.updatedAt : null;
  const etag = marks.etagFor(bucketKey, revision, updatedAt);
  res.set('etag', etag);
  res.set('cache-control', 'no-store');
  if (req.get('if-none-match') === etag) {
    res.status(304).end();
    return;
  }

  res.json({
    ok: true,
    source,
    revision,
    updatedAt,
    marks: bucket ? bucket.marks : {},
  });
});

router.put('/api/lr/marks', requireDeviceOrLegacy, ...jsonBody('2mb'), (req, res) => {
  const ip = req.ip || (req.socket && req.socket.remoteAddress) || 'unknown';
  if (marksRateLimited(ip)) {
    return res.status(429).json({ ok: false, error: 'Too many marks requests. Slow down.' });
  }

  const binding = bindingOf(req);
  if (binding.error) {
    const payload = { ok: false, error: binding.error.message };
    if (binding.error.code) payload.code = binding.error.code;
    return res.status(binding.error.status).json(payload);
  }
  const email = binding.email;
  const source = lrSourceOf(req);
  const bucketKey = marks.bucketKeyFor(email, source);

  const body = req.body || {};
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    return res.status(400).json({ ok: false, error: 'Body must be a JSON object.' });
  }
  if (body.marks === undefined || body.marks === null) {
    return res.status(400).json({ ok: false, error: 'marks is required.' });
  }
  const v = marks.validateMarks(body.marks);
  if (!v.ok) {
    return res.status(v.oversized ? 413 : 400).json({ ok: false, error: v.error });
  }

  const existing = marks.getBucket(bucketKey);
  const serverRevision = existing ? existing.revision : 0;
  const rawBase = body.baseRevision;
  const baseRevision =
    rawBase === undefined || rawBase === null || rawBase === ''
      ? null
      : Number.isFinite(Number(rawBase))
        ? Number(rawBase)
        : null;
  const force = body.force === true && isAdminAuthed(req);

  if (serverRevision > 0 && baseRevision === null) {
    return res.status(409).json({
      ok: false,
      error: 'baseRevision is required when the bucket already exists.',
      serverRevision,
    });
  }

  if (!force && baseRevision !== null && baseRevision !== serverRevision) {
    return res.status(409).json({
      ok: false,
      error: 'Marks changed elsewhere since your last pull.',
      serverRevision,
    });
  }

  const prevKeys = markItemKeys(existing ? existing.marks : null);
  const result = marks.putMarks(bucketKey, v.marks, { action: 'push', by: email });
  const nextKeys = markItemKeys(v.marks);
  const delta = { added: 0, removed: 0 };
  for (const k of nextKeys) if (!prevKeys.has(k)) delta.added += 1;
  for (const k of prevKeys) if (!nextKeys.has(k)) delta.removed += 1;

  res.json({ ok: true, revision: result.revision, updatedAt: result.updatedAt });
  audit(req, { action: 'marks.push', target: email, summary: { markCount: result.markCount }, revision: result.revision });
  if (req.device) {
    activity.append({
      deviceId: req.device.deviceId,
      kind: 'marks',
      portal: source,
      email,
      detail: { markCount: result.markCount, revision: result.revision },
    });
  }
  try {
    bus.emit('marks.pushed', { email, revision: result.revision, markCount: result.markCount, delta });
  } catch {}
});


router.get('/api/lr/marks/detail/:email', requireServerAdminApi, (req, res) => {
  const target = adminMarksTarget(req);
  if (target.error) return res.status(400).json({ ok: false, error: target.error });
  res.json(marks.detailFor(target.key));
});

router.get('/api/lr/marks/bucket/:email', requireServerAdminApi, (req, res) => {
  const target = adminMarksTarget(req);
  if (target.error) return res.status(400).json({ ok: false, error: target.error });
  const email = target.key;
  const bucket = marks.getBucket(email);
  if (!bucket) {
    return res.status(404).json({ ok: false, error: 'No marks bucket for this employee.' });
  }
  const counts = marks.countBucket(bucket.marks || {});
  res.json({
    ok: true,
    email,
    revision: Number.isFinite(bucket.revision) ? bucket.revision : 0,
    updatedAt: bucket.updatedAt || null,
    marks: bucket.marks || {},
    driverCount: counts.driverCount,
    markCount: counts.markCount,
  });
});

router.get('/api/lr/marks/status', requireServerAdminApi, (req, res) => {
  const { rows, totals, lastPrune } = marks.statusRows(state().employees);
  res.json({ ok: true, rows, totals, lastPrune });
});

router.get('/api/lr/marks/history/:email', requireServerAdminApi, (req, res) => {
  const target = adminMarksTarget(req);
  if (target.error) return res.status(400).json({ ok: false, error: target.error });
  const email = target.key;
  const history = marks.historyOf(email);
  if (history === null) {
    return res.status(404).json({ ok: false, error: 'No marks bucket for this employee.' });
  }
  const bucket = marks.getBucket(email);
  res.json({ ok: true, email, history, revision: bucket.revision, updatedAt: bucket.updatedAt });
});

router.get('/api/lr/marks/export-all', requireServerAdminApi, (req, res) => {
  res.setHeader('content-type', 'application/json; charset=utf-8');
  res.setHeader('content-disposition', `attachment; filename="location-marks-all-${new Date().toISOString().slice(0, 10)}.json"`);
  res.json(marks.exportAll());
});

router.get('/api/lr/marks/alarms', requireServerAdminApi, (req, res) => {
  const raw = req.query ? req.query.limit : undefined;
  let limit = 200;
  if (raw !== undefined) {
    const n = Number(raw);
    if (!Number.isFinite(n) || n <= 0) {
      return res.status(400).json({ ok: false, error: 'limit must be a positive number.' });
    }
    limit = Math.min(1000, Math.floor(n));
  }
  const rows = marks.alarmsAcrossAll({ limit });
  res.json({ ok: true, rows, count: rows.length });
});

router.get('/api/lr/marks/join-report', requireServerAdminApi, (req, res) => {
  res.json(marks.joinReport());
});


router.post('/api/lr/marks/prune', requireServerAdminApi, ...jsonBody('64kb'), (req, res) => {
  const days = req.body ? req.body.days : undefined;
  if (!Number.isFinite(Number(days)) || Number(days) <= 0) {
    return res.status(400).json({ ok: false, error: 'days must be a positive number.' });
  }
  const r = marks.pruneOlderThan(Number(days), marksActor(req));
  res.json({ ok: true, pruned: r.pruned, count: r.pruned.length, days: r.days });
  audit(req, { action: 'marks.prune', target: 'location-marks', summary: { pruned: r.pruned.length, days: r.days } });
});

router.post('/api/lr/marks/prune-drivers', requireServerAdminApi, ...jsonBody('64kb'), (req, res) => {
  const body = req.body || {};
  const ttlDays = Number(body.ttlDays);
  if (!Number.isFinite(ttlDays) || ttlDays <= 0) {
    return res.status(400).json({ ok: false, error: 'ttlDays must be a positive finite number.' });
  }
  const dryRun = body.dryRun === true;
  const actor = auditActor(req);
  const actorDetail = `ip:${clientIp(req)}`;

  if (body.email === undefined || body.email === null || body.email === '') {
    const all = marks.pruneDriversAll({ ttlDays, dryRun, by: actor, actorDetail });
    if (!dryRun) {
      audit(req, {
        action: 'marks.prune-drivers',
        target: 'location-marks',
        summary: { ttlDays, removedTotal: all.removedTotal, buckets: all.results.length },
      });
    }
    return res.json({
      ok: true,
      dryRun,
      ttlDays,
      removedTotal: all.removedTotal,
      results: all.results,
    });
  }

  const email = validBucketKey(body.email);
  if (!email) return res.status(400).json({ ok: false, error: 'Invalid email or bucket key.' });
  const r = marks.pruneDrivers(email, { ttlDays, dryRun, by: actor, actorDetail });
  if (!r.ok) return res.status(400).json({ ok: false, error: r.error });
  if (!dryRun) {
    audit(req, {
      action: 'marks.prune-drivers',
      target: email,
      summary: { ttlDays, removed: r.removed.length },
    });
  }
  res.json({ ok: true, ttlDays, ...r });
});


router.get('/api/lr/marks/file/:email', requireServerAdminApi, (req, res) => {
  const target = adminMarksTarget(req);
  if (target.error) return res.status(400).json({ ok: false, error: target.error });
  const email = target.key;
  const bucket = marks.getBucket(email);
  if (!bucket) {
    return res.status(404).json({ ok: false, error: 'No marks bucket for this employee.' });
  }
  res.setHeader('content-type', 'application/json; charset=utf-8');
  res.setHeader('content-disposition', `attachment; filename="location-marks-${safeFilenamePart(email)}.json"`);
  res.json({
    ok: true,
    kind: 'location-review-marks',
    app: 'eld-tools-config-server',
    exportedAt: new Date().toISOString(),
    email,
    marks: bucket.marks,
    revision: bucket.revision,
    updatedAt: bucket.updatedAt,
  });
});

router.post('/api/lr/marks/restore/:email', requireServerAdminApi, ...jsonBody('2mb'), (req, res) => {
  const target = adminMarksTarget(req);
  if (target.error) return res.status(400).json({ ok: false, error: target.error });
  const key = target.key;
  const identity = marks.bucketIdentity(key);
  const employee = linkedEmployee(identity.email, identity.source);
  if (!employee) {
    return res.status(404).json({ ok: false, error: 'Unknown or unlinked employee.' });
  }
  const body = req.body || {};
  let candidate = body;
  if (body && typeof body === 'object' && !Array.isArray(body)) {
    if (body.marks && typeof body.marks === 'object') candidate = body.marks;
    else if (body.employees && typeof body.employees === 'object') {
      const one = body.employees[key];
      candidate = one && typeof one === 'object' ? one.marks : undefined;
    }
  }
  if (candidate === undefined || candidate === null || typeof candidate !== 'object' || Array.isArray(candidate)) {
    return res.status(400).json({ ok: false, error: 'Body must contain a marks object.' });
  }
  const v = marks.validateMarks(candidate);
  if (!v.ok) {
    return res.status(v.oversized ? 413 : 400).json({ ok: false, error: v.error });
  }
  const result = marks.restore(key, v.marks, marksActor(req));
  res.json({ ok: true, revision: result.revision, updatedAt: result.updatedAt, driverCount: result.driverCount, markCount: result.markCount });
  audit(req, { action: 'marks.restore', target: key, summary: { markCount: result.markCount, driverCount: result.driverCount } });
  try {
    bus.emit('marks.pushed', { email: key, revision: result.revision, markCount: result.markCount, delta: null });
  } catch {}
});

router.delete('/api/lr/marks/:email', requireServerAdminApi, (req, res) => {
  const target = adminMarksTarget(req);
  if (target.error) return res.status(400).json({ ok: false, error: target.error });
  const email = target.key;
  const wiped = marks.wipe(email, marksActor(req));
  if (!wiped) {
    return res.status(404).json({ ok: false, error: 'No marks bucket for this employee.' });
  }
  res.json({ ok: true, revision: wiped.revision, updatedAt: wiped.updatedAt });
  audit(req, { action: 'marks.wipe', target: email, summary: { markCount: 0 } });
  try {
    bus.emit('marks.pushed', { email, revision: wiped.revision, markCount: 0, delta: null });
  } catch {}
});

router.post('/api/lr/marks/migrate-zms', requireServerAdminApi, ...jsonBody('64kb'), (req, res) => {
  if (typeof marks.migrateLegacyZms !== 'function') {
    return res.status(501).json({ ok: false, error: 'This marks store cannot migrate.' });
  }
  const dryRun = !!(req.body && req.body.dryRun === true);
  const r = marks.migrateLegacyZms(state().employees, {
    dryRun,
    by: auditActor(req),
    actorDetail: `ip:${clientIp(req)}`,
  });
  if (!r.ok) return res.status(400).json(r);
  audit(req, {
    action: dryRun ? 'marks.migrate_zms.dry_run' : 'marks.migrate_zms',
    target: 'marks',
    summary: { moved: r.totalMoved, employees: r.migrated.length, skipped: r.skipped.length },
  });
  res.json(r);
});

module.exports = router;
module.exports.linkedEmployee = linkedEmployee;
module.exports.validEmail = validEmail;
module.exports.validBucketKey = validBucketKey;
