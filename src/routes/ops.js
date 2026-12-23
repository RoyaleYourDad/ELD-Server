'use strict';


const express = require('express');
const fs = require('fs');
const path = require('path');

const bus = require('../core/events');
const store = require('../core/store');
const toolsStore = require('../core/tools-store');
const registry = require('../core/registry-store');
const marks = require('../core/marks-store');
const audit = require('../core/audit-store');
const metrics = require('../core/metrics');
const jobs = require('../core/jobs');
const backup = require('../core/backup');
const search = require('../core/search');
const crawler = require('../core/index-crawler');
const writeHelpers = require('../core/write-helpers');
const { DATA_DIR } = require('../core/paths');
const { jsonBody } = require('../middleware/access');
const { requireServerAdminApi } = require('../spine');
const { validateConfig } = require('./config');

const audit_ = writeHelpers.audit;
const router = express.Router();
const TOKEN_PROBE_TIMEOUT_MS = 10000;

function fileStats(file) {
  try {
    const st = fs.statSync(file);
    return { file: path.basename(file), bytes: st.size, exists: true, lastModified: st.mtime.toISOString() };
  } catch {
    return { file: path.basename(file), bytes: 0, exists: false, lastModified: null };
  }
}

function safeReadDir(dir) {
  try {
    return fs.readdirSync(dir, { withFileTypes: true });
  } catch {
    return [];
  }
}

function driverIndexMatches(email, name) {
  let idx;
  try {
    idx = JSON.parse(fs.readFileSync(crawler.INDEX_FILE, 'utf8'));
  } catch {
    return [];
  }
  const companies = Array.isArray(idx && idx.companies) ? idx.companies : [];
  const needleEmail = (email || '').toLowerCase();
  const needleName = (name || '').toLowerCase();
  const out = [];
  for (const company of companies) {
    const dr = Array.isArray(company && company.dr) ? company.dr : [];
    for (const d of dr) {
      if (!Array.isArray(d)) continue;
      const uid = d[0];
      const full = `${d[1] || ''} ${d[2] || ''}`.trim();
      const username = d[3] || '';
      const matches =
        (needleName && full.toLowerCase() === needleName) ||
        (needleEmail && username.toLowerCase() === needleEmail);
      if (matches) {
        out.push({ uid: uid || null, name: full || null, username: username || null, company: company.n || null });
      }
    }
  }
  return out.slice(0, 20);
}

async function probeToken(email, fetchImpl) {
  const entry = registry.get(email);
  if (!entry || !entry.token) return { status: 404, body: { ok: false, error: 'No token for that email.' } };

  const impl = typeof fetchImpl === 'function' ? fetchImpl : fetch;
  const url = `${crawler.API_BASE}/api/dashboards/v3/getcompanies?isActive=true`;
  const headers = crawler.authHeaders(entry.token, null);
  const signal = typeof AbortSignal !== 'undefined' && AbortSignal.timeout
    ? AbortSignal.timeout(TOKEN_PROBE_TIMEOUT_MS)
    : undefined;

  let res;
  try {
    res = await impl(url, { headers, signal });
  } catch (err) {
    const aborted = err && (err.name === 'AbortError' || err.name === 'TimeoutError');
    return {
      status: aborted ? 504 : 502,
      body: {
        ok: false,
        status: null,
        unauthorized: false,
        companies: 0,
        error: aborted ? 'Rtelogs did not answer within 10s.' : 'Could not reach Rtelogs.',
      },
    };
  }

  const status = Number(res.status) || 0;
  const unauthorized = status === 401 || status === 403;

  let companies = 0;
  if (!unauthorized && res.ok) {
    try {
      const payload = await res.json();
      const list = (payload && payload.companies) || [];
      companies = Array.isArray(list) ? list.length : 0;
    } catch {
      companies = 0;
    }
  }

  return {
    status: 200,
    body: {
      ok: !unauthorized && status >= 200 && status < 300,
      status,
      unauthorized,
      companies,
    },
  };
}

const emit = (req, event, data) => {
  try {
    bus.emit(event, data);
  } catch {}
};

const writeAudit = (req, entry) => {
  try {
    audit_(req, entry);
  } catch {}
};

const applyRestore = async (plan, req) => {
  const rawConfig = plan.config && typeof plan.config === 'object' ? plan.config : {};
  const candidate = {
    ...rawConfig,
    employees: Array.isArray(rawConfig.employees) ? rawConfig.employees : [],
    templates:
      rawConfig.templates && typeof rawConfig.templates === 'object' && !Array.isArray(rawConfig.templates)
        ? rawConfig.templates
        : {},
  };
  const configCheck = validateConfig(candidate);
  if (!configCheck.ok) {
    throw new Error(`Backup config failed validation: ${configCheck.errors.join('; ')}`);
  }

  const marksPlan = [];
  let marksSkipped = 0;
  for (const [email, bucket] of Object.entries(plan.marks || {})) {
    if (!bucket || typeof bucket !== 'object') {
      marksSkipped += 1;
      continue;
    }
    // Same key rule as routes/marks.js validBucketKey: plain emails and
    // zms:<email> buckets are both valid.
    const rawKey = String(email || '').trim().toLowerCase();
    const identity = marks.bucketIdentity(rawKey);
    if (!rawKey || rawKey.length > 260 || !identity.email || !registry.EMAIL_RE.test(identity.email) || identity.email.length > 254) {
      marksSkipped += 1;
      continue;
    }
    const checked = marks.validateMarks(bucket.marks || {});
    if (!checked.ok) {
      throw new Error(`Backup marks for ${email} failed validation: ${checked.error}`);
    }
    marksPlan.push({ email, bucket, marks: checked.marks });
  }

  const saved = writeHelpers.saveWithHistory(configCheck.value, {
    actor: writeHelpers.auditActor(req),
    action: 'backup.restore',
  });

  const marksApplied = [];
  const historyLimitations = [];
  for (const { email, bucket, marks: validMarks } of marksPlan) {
    const result = marks.restore(email, validMarks, {
      by: 'admin',
      actorDetail: 'backup restore',
    });

    let historyRestored = false;
    if (Array.isArray(bucket.history) && bucket.history.length) {
      try {
        const full = marks.load();
        const live = full[String(email).toLowerCase()];
        if (live) {
          const fresh = live.history[live.history.length - 1] || null;
          const merged = bucket.history
            .filter((h) => h && typeof h === 'object')
            .concat(fresh ? [fresh] : []);
          live.history = merged.slice(-marks.MAX_HISTORY);
          marks.save(full);
          historyRestored = true;
        }
      } catch {
        historyRestored = false;
      }
      if (!historyRestored) historyLimitations.push(email);
    }

    marksApplied.push({
      email,
      revision: result.revision,
      markCount: result.markCount,
      historyRestored,
    });
    emit(req, 'marks.pushed', {
      email,
      revision: result.revision,
      markCount: result.markCount,
      delta: null,
    });
  }

  let toolsRestored = null;
  if (plan.tools != null) {
    const restoredTools = toolsStore.restore(plan.tools);
    if (!restoredTools.ok) {
      throw new Error(`Backup tools failed validation: ${restoredTools.error}`);
    }
    toolsRestored = {
      count: restoredTools.tools.length,
      ids: restoredTools.tools.map((tool) => tool.id),
      revision: restoredTools.state.revision,
    };
  }

  emit(req, 'config.changed', {
    revision: saved ? saved.revision : null,
    action: 'backup.restore',
    section: 'config',
  });
  if (toolsRestored) emit(req, 'tools.changed', { revision: toolsRestored.revision, action: 'restore', id: null });

  return {
    configRevision: saved ? saved.revision : null,
    marks: marksApplied,
    marksSkipped,
    tools: toolsRestored,
    historyLimitations,
  };
};

router.get('/api/metrics', requireServerAdminApi, (req, res) => {
  res.json(metrics.snapshot());
});

router.get('/api/jobs', requireServerAdminApi, (req, res) => {
  res.json({ ok: true, jobs: jobs.status() });
});

router.post('/api/jobs/:name/run', requireServerAdminApi, async (req, res) => {
  const name = String(req.params.name || '');
  const result = await jobs.runNow(name);
  if (result && result.code === 'NOT_FOUND') {
    return res.status(404).json({ ok: false, error: 'Unknown job.' });
  }
  if (result && result.code === 'ALREADY_RUNNING') {
    return res.status(409).json({ ok: false, error: 'Job is already running.' });
  }
  if (!result || !result.ok) {
    return res.status(500).json({
      ok: false,
      error: (result && result.error) || 'Job failed.',
      result,
    });
  }
  res.json({ ok: true, result });
});

router.post('/api/backup', requireServerAdminApi, (req, res) => {
  const created = backup.create();
  if (!created.ok) return res.status(500).json(created);
  writeAudit(req, {
    action: 'backup.create',
    target: created.name || null,
    summary: { bytes: created.bytes || 0, tokensExcluded: true },
  });
  res.json({ ok: true, ...created });
});

router.get('/api/backups', requireServerAdminApi, (req, res) => {
  const files = backup.list();
  res.json({
    ok: true,
    count: files.length,
    max: backup.MAX_BACKUPS,
    backups: files,
    tokensExcluded: true,
  });
});

router.get('/api/backups/:name', requireServerAdminApi, (req, res) => {
  const name = String(req.params.name || '');
  if (!backup.safeName(name)) {
    return res.status(400).json({ ok: false, error: 'Invalid backup name.' });
  }
  const read = backup.readBackup(name);
  if (!read.ok) {
    if (read.notFound) return res.status(404).json({ ok: false, error: 'Backup not found.' });
    return res.status(400).json({ ok: false, error: read.error });
  }
  let size = null;
  let modified = null;
  try {
    const st = fs.statSync(path.join(backup.BACKUP_DIR, read.name));
    size = st.size;
    modified = st.mtime.toISOString();
  } catch {}
  res.json({
    ok: true,
    backup: { file: read.name, size, modified, bundle: read.backup },
  });
});

router.delete('/api/backups/:name', requireServerAdminApi, (req, res) => {
  const name = String(req.params.name || '');
  if (!backup.safeName(name)) {
    return res.status(400).json({ ok: false, error: 'Invalid backup name.' });
  }
  try {
    fs.unlinkSync(path.join(backup.BACKUP_DIR, name));
  } catch (err) {
    if (err && err.code === 'ENOENT') {
      return res.status(404).json({ ok: false, error: 'Backup not found.' });
    }
    return res.status(500).json({ ok: false, error: `Could not delete backup: ${(err && err.message) || err}` });
  }
  writeAudit(req, { action: 'backup.delete', target: name, summary: { removed: 1 } });
  res.json({ ok: true, removed: name });
});

router.post('/api/backups/:name/restore', requireServerAdminApi, ...jsonBody('64kb'), async (req, res) => {
  const body = req.body || {};
  const confirm = body.confirm === true;
  const apply = confirm ? (plan) => applyRestore(plan, req) : null;
  const result = await backup.restore(req.params.name, { confirm, apply });
  if (result.notFound) return res.status(404).json(result);
  if (!result.ok) {
    return res.status(400).json(result);
  }
  if (result.appliedOk) {
    writeAudit(req, {
      action: 'backup.restore',
      target: result.plan && result.plan.name ? result.plan.name : req.params.name,
      summary: {
        configRevision: result.applied ? result.applied.configRevision : null,
        marks: result.applied ? result.applied.marks.length : 0,
        marksSkipped: result.applied && Number.isFinite(result.applied.marksSkipped) ? result.applied.marksSkipped : 0,
        tools: result.applied && result.applied.tools ? result.applied.tools.count : 0,
        historyLimitations: result.applied ? result.applied.historyLimitations : [],
      },
      revision: result.applied ? result.applied.configRevision : null,
    });
  }
  res.json(result);
});

// Backups embed full tool sources and marks, so this route accepts much larger
// bodies than other routes. Memory tradeoff: JSON parsing holds the whole body.
router.post('/api/backups/import', requireServerAdminApi, ...jsonBody('64mb'), async (req, res) => {
  const body = req.body || {};
  const bundle = body.bundle;
  const confirm = body.confirm === true;
  const v = backup.validate(bundle);
  const plan = {
    name: 'Uploaded backup',
    dryRun: confirm !== true,
    valid: v.ok,
    errors: v.errors,
    summary: v.summary,
    actions: v.ok
      ? [
          'save the file into the backup list',
          'replace config (bumps revision via store.save)',
          'restore marks buckets per email',
        ]
      : [],
  };
  if (!v.ok) {
    return res.status(400).json({ ok: false, error: 'Backup failed validation.', plan });
  }
  if (!confirm) return res.json({ ok: true, plan });

  let applied;
  try {
    applied = await applyRestore(
      { config: bundle.config, marks: bundle.marks || {}, tools: bundle.tools != null ? bundle.tools : null, backup: bundle },
      req,
    );
  } catch (err) {
    return res.status(400).json({
      ok: false,
      error: (err && err.message) || 'Restore failed.',
      plan: { ...plan, dryRun: false },
    });
  }

  const saved = backup.importBundle(bundle);
  writeAudit(req, {
    action: 'backup.import',
    target: saved.ok ? saved.name : null,
    summary: {
      configRevision: applied.configRevision,
      marks: applied.marks.length,
      marksSkipped: applied.marksSkipped || 0,
      tools: applied.tools ? applied.tools.count : 0,
      historyLimitations: applied.historyLimitations,
      saved: saved.ok === true,
    },
    revision: applied.configRevision,
  });
  res.json({
    ok: true,
    applied,
    saved: saved.ok ? { name: saved.name, bytes: saved.bytes } : null,
    plan: { ...plan, dryRun: false },
  });
});

router.get('/api/search', requireServerAdminApi, (req, res) => {
  const q = typeof req.query.q === 'string' ? req.query.q : '';
  if (!q.trim()) {
    return res.status(400).json({ ok: false, error: 'q is required.' });
  }
  const limit = req.query.limit;
  const groups = search.search(q, { limit });
  res.json({
    ok: true,
    q,
    limit: Math.max(1, Math.min(search.MAX_LIMIT, Math.floor(Number(limit) || search.DEFAULT_LIMIT))),
    ...groups,
  });
});

router.get('/api/people/:email/overview', requireServerAdminApi, (req, res) => {
  const email = String(req.params.email || '').toLowerCase();
  if (!registry.EMAIL_RE.test(email)) {
    return res.status(400).json({ ok: false, error: 'Invalid email.' });
  }

  const c = store.get();
  const employee = (c.employees || []).find((e) => e && typeof e.email === 'string' && e.email.toLowerCase() === email) || null;

  const entry = registry.get(email);
  const token = entry
    ? {
        registered: true,
        masked: registry.maskToken(entry.token),
        host: entry.host || '',
        updatedAt: entry.updatedAt || null,
        stale: registry.isStale(entry),
      }
    : { registered: false, masked: null, host: null, updatedAt: null, stale: false };

  const bucket = marks.getBucket(email);
  let marksSummary = { drivers: 0, items: 0, alarms: 0, lastMarkAt: null, revision: 0 };
  if (bucket) {
    const counts = marks.countBucket(bucket.marks || {});
    let alarms = 0;
    let lastMarkAt = null;
    for (const driverBucket of Object.values(bucket.marks || {})) {
      if (!driverBucket || typeof driverBucket !== 'object') continue;
      const at = driverBucket.__meta && driverBucket.__meta.at;
      if (Number.isFinite(at) && (!lastMarkAt || at > lastMarkAt)) lastMarkAt = at;
      for (const [itemId, val] of Object.entries(driverBucket)) {
        if (itemId === '__meta') continue;
        const state = typeof val === 'string' ? val : val && val.s;
        if (state === 'alarm') alarms += 1;
      }
    }
    marksSummary = {
      drivers: counts.driverCount,
      items: counts.markCount,
      alarms,
      lastMarkAt: lastMarkAt ? new Date(lastMarkAt).toISOString() : bucket.updatedAt || null,
      revision: Number.isFinite(bucket.revision) ? bucket.revision : 0,
    };
  }

  const auditEntries = audit.read({ limit: 500, target: email });

  res.json({
    ok: true,
    email,
    employee,
    token,
    marks: marksSummary,
    audit: {
      count: auditEntries.length,
      lastAt: auditEntries.length ? auditEntries[0].at || null : null,
    },
    driverIndexMatches: driverIndexMatches(email, employee && employee.name),
  });
});

router.get('/api/storage', requireServerAdminApi, (req, res) => {
  const rows = [];
  let totalBytes = 0;

  const walk = (dir, depth) => {
    for (const entry of safeReadDir(dir)) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        if (depth > 0) walk(full, depth - 1);
      } else if (entry.isFile()) {
        const st = fileStats(full);
        const rel = path.relative(DATA_DIR, full).split(path.sep).join('/');
        rows.push({ ...st, file: rel });
        totalBytes += st.bytes;
      }
    }
  };
  walk(DATA_DIR, 1);

  for (const known of ['config.json', 'token-registry.json', 'drivers-index.json', 'index-status.json', 'audit.jsonl', 'config-history.jsonl']) {
    if (!rows.some((r) => r.file === known)) rows.push(fileStats(path.join(DATA_DIR, known)));
  }
  rows.sort((a, b) => b.bytes - a.bytes);

  res.json({ ok: true, files: rows, totalBytes });
});

router.post('/api/registry/test/:email', requireServerAdminApi, ...jsonBody('64kb'), async (req, res) => {
  const email = String(req.params.email || '').toLowerCase();
  if (!registry.EMAIL_RE.test(email)) {
    return res.status(400).json({ ok: false, error: 'Invalid email.' });
  }
  const body = req.body || {};
  const probe = await probeToken(email);
  let staleMarked = false;
  if (body.markStale === true && probe.body && probe.body.unauthorized === true) {
    const marked = registry.markStale(email);
    if (marked) {
      staleMarked = true;
      emit(req, 'registry.stale', { email });
    }
  }
  res.status(probe.status).json({ ...probe.body, staleMarked });
});

module.exports = router;
module.exports.probeToken = probeToken;
