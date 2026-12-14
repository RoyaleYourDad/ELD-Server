'use strict';

// Location Review checked marks, held per portal account, plus the admin
// forensics and gardening surface. Previously split between server.js and
// routes/marks-extra.js; one router now owns the whole /api/lr/marks tree.
//
// OPEN (identity-scoped, rate limited, device-signed or legacy):
//   GET  /api/lr/marks
//   PUT  /api/lr/marks
//
// ADMIN:
//   GET    /api/lr/marks/status
//   GET    /api/lr/marks/history/:email
//   GET    /api/lr/marks/export-all
//   POST   /api/lr/marks/prune
//   GET    /api/lr/marks/file/:email
//   POST   /api/lr/marks/restore/:email
//   GET    /api/lr/marks/detail/:email
//   GET    /api/lr/marks/bucket/:email
//   GET    /api/lr/marks/alarms
//   GET    /api/lr/marks/join-report
//   POST   /api/lr/marks/prune-drivers
//   DELETE /api/lr/marks/:email
//
// IDENTITY MODEL: a PC is never bound to an employee. The actor for marks is
// whoever is signed in to the portal on that machine, reported per request as
// x-lr-email (+ x-lr-source for the product). The email is read from the
// portal page by the approved device, so it is identity-by-page, not a
// credential — the device signature is what authenticates the request, and the
// per-device history of who was present and what they did lives in
// device-activity.js.

const express = require('express');
const bus = require('../core/events');
const store = require('../core/store');
const marks = require('../core/marks-store');
const registry = require('../core/registry-store');
const activity = require('../core/device-activity');
const metrics = require('../core/metrics');
const { createRateLimiter } = require('../core/rate-limit');
const { requireDeviceOrLegacy, jsonBody } = require('../middleware/device-auth');
const { clientIp, auditActor, audit, isAdminAuthed, requireServerAdminApi } = require('../spine');

const state = () => store.get();

// GET+PUT together, per IP per window. Far above any real install's needs (a
// pull at shift start, debounced pushes every few minutes) and far below
// disk-stress levels.
const marksRateLimited = createRateLimiter({
  limit: 60,
  windowMs: 60_000,
  maxKeys: 10_000,
  onLimit: () => metrics.countRateLimit('marks'),
});

// Identity for the OPEN endpoints: the employee email from the x-lr-email
// header. NEVER accepts tokens or credentials.
//
// `x-lr-source: zms` selects the ZMS bucket for that employee. The SAME header
// email is sent for both products - one employee, two mark sets - and the
// source only decides which bucket is read or written.
function lrEmailOf(req) {
  const raw = req.get && req.get('x-lr-email');
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim().toLowerCase();
  if (!trimmed || trimmed.length > 254 || !registry.EMAIL_RE.test(trimmed)) return null;
  return trimmed;
}

/** 'zms' when the client asked for the ZMS bucket, else 'rtelogs'. */
function lrSourceOf(req) {
  const raw = req.get && req.get('x-lr-source');
  return typeof raw === 'string' && raw.trim().toLowerCase() === 'zms' ? 'zms' : 'rtelogs';
}

// Identity for the marks endpoints. A PC is NEVER bound to an employee: the
// actor is whoever is signed in to the portal on that machine, which the
// extension reports per request as x-lr-email (+ x-lr-source for the product).
// An admin session names the employee with ?as=. The email is read from the
// portal page, so it is identity-by-page, not a credential — the device
// signature is what authenticates the request.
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

// Filename-safe form of a bucket key for Content-Disposition. Anything outside
// this set (quotes, semicolons, whitespace, CR/LF) collapses to `_` so the
// header value cannot carry extra parameters or inject a second header.
function safeFilenamePart(raw) {
  return String(raw == null ? '' : raw).replace(/[^A-Za-z0-9._@-]/g, '_');
}

/**
 * Accept a BUCKET key from an admin URL: either "<email>" (Rtelogs) or
 * "zms:<email>" (ZMS). Returns the normalized key, or null when invalid.
 */
function validBucketKey(raw) {
  const key = String(raw || '').trim().toLowerCase();
  if (!key || key.length > 260) return null;
  const identity = marks.bucketIdentity(key);
  if (!identity.email || !registry.EMAIL_RE.test(identity.email) || identity.email.length > 254) {
    return null;
  }
  return identity.key;
}

// Admin-session marks calls name the employee with ?as=. The per-employee
// admin routes use it instead of the path segment, so the console keeps working
// after x-lr-email stops being a credential.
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

// A known employee for this product: Rtelogs matches `email`, ZMS matches
// `zmsEmail`. Both resolve to the SAME employee record.
function linkedEmployee(email, source = 'rtelogs') {
  if (!email) return null;
  const field = source === 'zms' ? 'zmsEmail' : 'email';
  return (
    state().employees.find(
      (e) => e && typeof e[field] === 'string' && e[field].trim().toLowerCase() === email
    ) || null
  );
}

// Real session actor for marks-store history.
function marksActor(req) {
  return { by: auditActor(req), actorDetail: `ip:${clientIp(req)}` };
}

// Item-level key set for a marks object: `driverUid\0itemId`, the same identity
// marks-store.js uses internally. Used only to compute the SSE delta for a push.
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

// ---------------------------------------------------------------- open surface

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
  // Buckets exist for any portal account an approved device reports, linked to
  // the directory or not — the actor is the signed-in user, and the per-device
  // activity log is what makes that attributable.

  const bucketKey = marks.bucketKeyFor(email, source);
  const bucket = marks.getBucket(bucketKey);

  // Historically this GET migrated legacy "zms:" keys out of the Rtelogs
  // bucket, which meant a READ could write to disk and bump the revision (so
  // two concurrent readers raced and ETag clients saw phantom changes). The
  // migration now lives on the explicit admin route below:
  //   POST /api/lr/marks/migrate-zms
  // Reading stays a pure read.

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
    // An empty object when the employee has never pushed: a fresh install
    // starts with zero marks and must not error.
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
  // Same rule as the GET: any portal account an approved device reports gets a
  // bucket, linked or not. The signed-in account is the actor; the directory
  // only adds the display name.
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
  // Only an authenticated admin may override the conflict check. force from an
  // unauthenticated caller is ignored so one request cannot wipe a bucket.
  const force = body.force === true && isAdminAuthed(req);

  // Existing bucket: the caller must name the revision it based this push on.
  // Without it there is no safe merge and a force push must never be implicit.
  if (serverRevision > 0 && baseRevision === null) {
    return res.status(409).json({
      ok: false,
      error: 'baseRevision is required when the bucket already exists.',
      serverRevision,
    });
  }

  // Conflict: the caller must base the push on exactly the revision it last
  // saw. Checking only `serverRevision > baseRevision` let any caller send a
  // large number and skip the check, so an unauthenticated push could replace
  // the whole bucket. Admins may still force; everyone else must be current.
  if (!force && baseRevision !== null && baseRevision !== serverRevision) {
    return res.status(409).json({
      ok: false,
      error: 'Marks changed elsewhere since your last pull.',
      serverRevision,
    });
  }

  // putMarks() exposes revision + counts but NOT an item delta. Snapshot the
  // pre-push bucket key set here and diff it after the write so the SSE event
  // can carry the real added/removed counts.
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

// ---------------------------------------------------------- admin: per-employee

// Per-driver rows for one employee, joined to the driver index.
router.get('/api/lr/marks/detail/:email', requireServerAdminApi, (req, res) => {
  const target = adminMarksTarget(req);
  if (target.error) return res.status(400).json({ ok: false, error: target.error });
  res.json(marks.detailFor(target.key));
});

// Raw marks bucket for one employee, JSON in place (no attachment header).
// Two path segments, so it can never be shadowed by /api/lr/marks/:email.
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

// Every alarm across every employee, joined and newest-first.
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

// Data-quality view of marks-key -> index-uid matching.
router.get('/api/lr/marks/join-report', requireServerAdminApi, (req, res) => {
  res.json(marks.joinReport());
});

// ---------------------------------------------------------- admin: bulk actions

router.post('/api/lr/marks/prune', requireServerAdminApi, ...jsonBody('64kb'), (req, res) => {
  const days = req.body ? req.body.days : undefined;
  if (!Number.isFinite(Number(days)) || Number(days) <= 0) {
    return res.status(400).json({ ok: false, error: 'days must be a positive number.' });
  }
  const r = marks.pruneOlderThan(Number(days), marksActor(req));
  res.json({ ok: true, pruned: r.pruned, count: r.pruned.length, days: r.days });
  audit(req, { action: 'marks.prune', target: 'location-marks', summary: { pruned: r.pruned.length, days: r.days } });
});

// Per-driver prune. Body: { email?, ttlDays, dryRun? }.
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

// ---------------------------------------------------- admin: file / restore / wipe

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
  // Resolve the employee for the bucket's OWN product: a "zms:<email>" bucket
  // must match on zmsEmail, not the Rtelogs email field.
  const identity = marks.bucketIdentity(key);
  const employee = linkedEmployee(identity.email, identity.source);
  if (!employee) {
    return res.status(404).json({ ok: false, error: 'Unknown or unlinked employee.' });
  }
  const body = req.body || {};
  // Accept a bare marks object and both download envelopes (/file/:email and
  // export-all).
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

// Registered last: the two-segment admin paths above can never be captured by
// this one, but `/api/lr/marks/<anything>` must only ever reach it as a wipe.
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

/**
 * POST /api/lr/marks/migrate-zms
 *
 * One-shot: move every legacy "zms:" driver key out of its employee's RTELOGS
 * bucket and into that employee's ZMS bucket. Before ZMS had its own bucket,
 * ZMS marks were pushed into the Rtelogs bucket, told apart only by that key
 * prefix, where they polluted the orphan report.
 *
 * Idempotent: a second call finds nothing to move. dryRun: true reports what
 * WOULD move without writing.
 */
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
// Exported for the routes that need the same "linked employee" rule.
module.exports.linkedEmployee = linkedEmployee;
module.exports.validEmail = validEmail;
module.exports.validBucketKey = validBucketKey;
