'use strict';

// The whole employee surface, one router.
//
//   GET    /api/employees                    OPEN (extension pull)
//   PUT    /api/employees                    admin  - wholesale replace
//   POST   /api/employees                    admin  - add one
//   POST   /api/employees/bulk-link          admin  - link many emails, one rev
//   PUT    /api/employees/merge              admin  - merge-by-operatorId upsert
//   POST   /api/employees/dry-run            admin  - preview replace or merge
//   POST   /api/import/dry-run               admin  - validate an import
//   PUT    /api/employees/by-id/:operatorId  admin
//   DELETE /api/employees/by-id/:operatorId  admin
//   PUT    /api/employees/:email             admin  - legacy, by email
//   DELETE /api/employees/:email             admin  - legacy, by email
//
// ROUTE ORDER IS LOAD-BEARING. Express matches in registration order, so every
// literal path (bulk-link, merge, dry-run, by-id/...) MUST come before the
// `/api/employees/:email` pair, or `:email` swallows it and 400s on a bogus
// email. That shadowing bug is exactly why server.js and employees-extra.js
// had to be mounted in a specific sequence before the merge.
//
// JSON caveat: `undefined` disappears when a body is serialised, so omit a
// field to preserve it; an explicit `null` clears it. Clients that always
// serialise full rows with nulls can instead send { clear: ['email'] }: the
// field list is the unambiguous "clear this" signal (null still clears, for
// backwards compatibility with hand-written payloads).

const express = require('express');
const store = require('../core/store');
const { validateEmployee, validateManager, validateTemplatesBundle, diffEmployees } = require('../core/validate');
const { requireDevice, jsonBody } = require('../middleware/device-auth');
const { writeHelpers, auditActor, audit, requireServerAdminApi, touch, countsOf, diffCounts } = require('../spine');

const CLEARABLE = new Set(['name', 'internalId', 'email', 'zmsEmail']);

const state = () => store.get();

function has(obj, key) {
  return Object.prototype.hasOwnProperty.call(obj, key);
}

function localCounts(c) {
  return {
    employees: Array.isArray(c.employees) ? c.employees.length : 0,
    managers: Array.isArray(c.managers) ? c.managers.length : 0,
    templates: c.templates && Array.isArray(c.templates.templates) ? c.templates.templates.length : 0,
    buttons: c.templates && Array.isArray(c.templates.dropdownButtons) ? c.templates.dropdownButtons.length : 0,
  };
}

// ---------------------------------------------------------------------------
// import validation shared by POST /api/import/dry-run
// ---------------------------------------------------------------------------

/**
 * Validate an import body exactly like POST /api/import does, but collect
 * every error instead of stopping at the first one, and never write.
 */
function planImport(body) {
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    return { ok: false, errors: ['Body must be a JSON object.'], counts: null, diff: null, next: null };
  }
  const isExtensionExport = body.settings && typeof body.settings === 'object';
  const settings = isExtensionExport ? body.settings : body;
  const bundle = isExtensionExport ? settings : body.templates;

  const errors = [];
  const next = { ...state() };
  const employeesGiven = Array.isArray(body.employees);
  const managersGiven = Array.isArray(body.managers);

  if (employeesGiven) {
    const out = [];
    const seenOp = new Set();
    const seenEmail = new Set();
    const seenZmsEmail = new Set();
    const seenInternal = new Set();
    body.employees.forEach((raw, i) => {
      const r = validateEmployee(raw);
      if (!r.ok) {
        errors.push(`employees[${i}]: ${r.error}`);
        return;
      }
      if (seenOp.has(r.value.operatorId)) {
        errors.push(`employees[${i}]: duplicate operatorId ${r.value.operatorId}`);
        return;
      }
      if (r.value.email && seenEmail.has(r.value.email)) {
        errors.push(`employees[${i}]: duplicate email ${r.value.email}`);
        return;
      }
      if (r.value.zmsEmail && seenZmsEmail.has(r.value.zmsEmail)) {
        errors.push(`employees[${i}]: duplicate zmsEmail ${r.value.zmsEmail}`);
        return;
      }
      if (r.value.internalId && seenInternal.has(r.value.internalId)) {
        errors.push(`employees[${i}]: duplicate internalId ${r.value.internalId}`);
        return;
      }
      seenOp.add(r.value.operatorId);
      if (r.value.email) seenEmail.add(r.value.email);
      if (r.value.zmsEmail) seenZmsEmail.add(r.value.zmsEmail);
      if (r.value.internalId) seenInternal.add(r.value.internalId);
      out.push(r.value);
    });
    next.employees = out;
  }

  if (managersGiven) {
    const out = [];
    const seen = new Set();
    body.managers.forEach((raw, i) => {
      const r = validateManager(raw);
      if (!r.ok) {
        errors.push(`managers[${i}]: ${r.error}`);
        return;
      }
      if (seen.has(r.value.email)) {
        errors.push(`managers[${i}]: duplicate email ${r.value.email}`);
        return;
      }
      seen.add(r.value.email);
      out.push(r.value);
    });
    next.managers = out;
  }

  if (bundle !== undefined && bundle !== null) {
    if (typeof bundle !== 'object' || Array.isArray(bundle)) {
      errors.push('templates must be an object.');
    } else {
      const r = validateTemplatesBundle(bundle);
      if (!r.ok) errors.push(`templates: ${r.error}`);
      else next.templates = { ...state().templates, ...r.value };
    }
  }

  const diff = employeesGiven ? diffEmployees(state().employees, next.employees) : null;
  if (diff && diff.errors.length) errors.push(...diff.errors.map((e) => `employees: ${e}`));

  return {
    ok: errors.length === 0,
    errors,
    next,
    counts: localCounts(next),
    diff,
    touched: { employees: employeesGiven, managers: managersGiven, templates: bundle !== undefined && bundle !== null },
  };
}

// ---------------------------------------------------------------------------
// merge
// ---------------------------------------------------------------------------

/**
 * Merge patches into the current employee list keyed by operatorId.
 * Omitted fields are preserved; null (or a `clear` entry) clears.
 */
function mergeEmployees(current, patches) {
  const errors = [];
  const list = current.slice();
  const index = new Map();
  list.forEach((e, i) => {
    if (e && e.operatorId != null) index.set(String(e.operatorId), i);
  });

  for (let i = 0; i < patches.length; i++) {
    const patch = patches[i];
    if (!patch || typeof patch !== 'object' || Array.isArray(patch)) {
      errors.push(`patches[${i}]: must be an object.`);
      continue;
    }
    const operatorId =
      typeof patch.operatorId === 'number' && Number.isFinite(patch.operatorId)
        ? String(patch.operatorId)
        : typeof patch.operatorId === 'string'
          ? patch.operatorId.trim()
          : '';
    if (!operatorId) {
      errors.push(`patches[${i}]: operatorId is required.`);
      continue;
    }

    let clear = [];
    if (patch.clear !== undefined) {
      if (!Array.isArray(patch.clear) || patch.clear.some((k) => !CLEARABLE.has(k))) {
        errors.push(`patches[${i}]: clear must be an array of ${[...CLEARABLE].join('/')}.`);
        continue;
      }
      clear = patch.clear;
    }

    const existingIdx = index.get(operatorId);
    const base = existingIdx === undefined
      ? { name: null, operatorId, internalId: null, email: null, zmsEmail: null }
      : { ...list[existingIdx] };

    for (const key of ['name', 'internalId', 'email', 'zmsEmail']) {
      if (!has(patch, key)) continue;
      if (patch[key] === null) {
        base[key] = null;
      } else if (patch[key] !== undefined) {
        base[key] = patch[key];
      }
    }
    for (const key of clear) base[key] = null;
    base.operatorId = operatorId;

    const r = validateEmployee(base);
    if (!r.ok) {
      errors.push(`patches[${i}] (${operatorId}): ${r.error}`);
      continue;
    }
    if (existingIdx === undefined) {
      index.set(operatorId, list.length);
      list.push(r.value);
    } else {
      list[existingIdx] = r.value;
    }
  }

  return { employees: list, errors };
}

// ---------------------------------------------------------------------------

const router = express.Router();

// ---- read ----------------------------------------------------------------
router.get('/api/employees', requireDevice, (req, res) => {
  res.json({ ok: true, employees: state().employees });
});

// ---- replace / add (literal paths first) ---------------------------------
router.put('/api/employees', requireServerAdminApi, ...jsonBody('5mb'), (req, res) => {
  const body = req.body;
  if (!Array.isArray(body)) {
    return res.status(400).json({ ok: false, error: 'Body must be an array of employees.' });
  }

  // email/internalId are optional (null = unlinked); uniqueness applies only
  // among the rows that actually carry a value.
  const seenEmail = new Set();
  const seenZmsEmail = new Set();
  const seenOpId = new Set();
  const seenInternalId = new Set();
  const out = [];

  for (const raw of body) {
    const r = validateEmployee(raw);
    if (!r.ok) return res.status(400).json({ ok: false, error: r.error });
    if (seenOpId.has(r.value.operatorId)) {
      return res.status(400).json({ ok: false, error: `Duplicate operatorId: ${r.value.operatorId}` });
    }
    if (r.value.email && seenEmail.has(r.value.email)) {
      return res.status(400).json({ ok: false, error: `Duplicate email: ${r.value.email}` });
    }
    if (r.value.zmsEmail && seenZmsEmail.has(r.value.zmsEmail)) {
      return res.status(400).json({ ok: false, error: `Duplicate zmsEmail: ${r.value.zmsEmail}` });
    }
    if (r.value.internalId && seenInternalId.has(r.value.internalId)) {
      return res.status(400).json({ ok: false, error: `Duplicate internalId: ${r.value.internalId}` });
    }
    seenOpId.add(r.value.operatorId);
    if (r.value.email) seenEmail.add(r.value.email);
    if (r.value.zmsEmail) seenZmsEmail.add(r.value.zmsEmail);
    if (r.value.internalId) seenInternalId.add(r.value.internalId);
    out.push(r.value);
  }

  const before = countsOf(state());
  const saved = touch({ employees: out }, auditActor(req));
  res.json({ ok: true, employees: saved.employees, revision: saved.revision });
  audit(req, { action: 'employees.replace', target: 'employees', summary: diffCounts(before, countsOf(saved)), revision: saved.revision });
});

router.post('/api/employees', requireServerAdminApi, ...jsonBody('5mb'), (req, res) => {
  const r = validateEmployee(req.body);
  if (!r.ok) return res.status(400).json({ ok: false, error: r.error });

  const c = state();
  if (c.employees.some((e) => e.operatorId === r.value.operatorId)) {
    return res.status(409).json({ ok: false, error: `operatorId already used: ${r.value.operatorId}` });
  }
  if (r.value.email && c.employees.some((e) => e.email === r.value.email)) {
    return res.status(409).json({ ok: false, error: `Employee email already used: ${r.value.email}` });
  }
  if (r.value.zmsEmail && c.employees.some((e) => e.zmsEmail === r.value.zmsEmail)) {
    return res.status(409).json({ ok: false, error: `Employee zmsEmail already used: ${r.value.zmsEmail}` });
  }
  if (r.value.internalId && c.employees.some((e) => e.internalId === r.value.internalId)) {
    return res.status(409).json({ ok: false, error: `internalId already used: ${r.value.internalId}` });
  }

  const saved = touch({ employees: [...c.employees, r.value] }, auditActor(req));
  res.status(201).json({ ok: true, employee: r.value, revision: saved.revision });
  audit(req, { action: 'employees.create', target: r.value.operatorId, summary: { added: 1 }, revision: saved.revision });
});

// ---- bulk link ----------------------------------------------------------
router.post('/api/employees/bulk-link', requireServerAdminApi, ...jsonBody('5mb'), (req, res) => {
  const body = req.body;
  if (!Array.isArray(body)) {
    return res.status(400).json({ ok: false, error: 'Body must be an array of { operatorId, email }.' });
  }
  if (!body.length) {
    return res.status(400).json({ ok: false, error: 'Body must not be empty.' });
  }

  const c = state();
  const byOp = new Map();
  c.employees.forEach((e, i) => {
    if (e && e.operatorId != null) byOp.set(String(e.operatorId), i);
  });

  const batchEmails = new Set();
  const batchOps = new Set();
  const planned = [];
  const errors = [];

  for (let i = 0; i < body.length; i++) {
    const raw = body[i];
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
      errors.push(`rows[${i}]: must be an object.`);
      continue;
    }
    const operatorId =
      typeof raw.operatorId === 'number' && Number.isFinite(raw.operatorId)
        ? String(raw.operatorId)
        : typeof raw.operatorId === 'string'
          ? raw.operatorId.trim()
          : '';
    if (!operatorId) {
      errors.push(`rows[${i}]: operatorId is required.`);
      continue;
    }
    if (!byOp.has(operatorId)) {
      errors.push(`rows[${i}]: unknown operatorId ${operatorId}.`);
      continue;
    }
    if (batchOps.has(operatorId)) {
      return res.status(409).json({ ok: false, error: `Duplicate operatorId in batch: ${operatorId}` });
    }
    batchOps.add(operatorId);

    // Validate only the email; full rows are not required.
    const v = validateEmployee({
      operatorId,
      name: c.employees[byOp.get(operatorId)].name,
      internalId: c.employees[byOp.get(operatorId)].internalId,
      email: raw.email,
    });
    if (!v.ok) {
      errors.push(`rows[${i}]: ${v.error}`);
      continue;
    }
    if (!v.value.email) {
      errors.push(`rows[${i}]: email is required.`);
      continue;
    }
    if (batchEmails.has(v.value.email)) {
      return res.status(409).json({ ok: false, error: `Duplicate email in batch: ${v.value.email}` });
    }
    batchEmails.add(v.value.email);
    planned.push({ operatorId, email: v.value.email, idx: byOp.get(operatorId) });
  }

  if (errors.length) return res.status(400).json({ ok: false, error: errors[0], errors });

  // Uniqueness against existing rows (excluding the rows being updated).
  const touchedIdx = new Set(planned.map((p) => p.idx));
  const otherEmails = new Set();
  c.employees.forEach((e, i) => {
    if (!touchedIdx.has(i) && e && e.email) otherEmails.add(e.email);
  });
  for (const p of planned) {
    if (otherEmails.has(p.email)) {
      return res.status(409).json({ ok: false, error: `Employee email already used: ${p.email}` });
    }
  }

  const employees = c.employees.slice();
  for (const p of planned) {
    employees[p.idx] = { ...employees[p.idx], email: p.email };
  }
  const saved = writeHelpers.writeConfig(
    req,
    { action: 'employees.bulk-link', target: 'employees', section: 'employees', summary: { linked: planned.length } },
    { employees }
  );
  res.json({
    ok: true,
    linked: planned.map((p) => ({ operatorId: p.operatorId, email: p.email })),
    linkedCount: planned.length,
    revision: saved.revision,
  });
});

// ---- merge --------------------------------------------------------------
router.put('/api/employees/merge', requireServerAdminApi, ...jsonBody('5mb'), (req, res) => {
  const body = req.body;
  if (!Array.isArray(body)) {
    return res.status(400).json({ ok: false, error: 'Body must be an array of employee patches.' });
  }
  const dryRun = req.query.dryRun === '1' || req.query.dryRun === 'true';
  const c = state();
  const merged = mergeEmployees(c.employees, body);
  const diff = diffEmployees(c.employees, merged.employees);
  const allErrors = [...merged.errors, ...diff.errors];

  if (dryRun) {
    const payload = {
      ok: allErrors.length === 0,
      dryRun: true,
      diff,
      errors: allErrors,
      counts: localCounts({ ...c, employees: merged.employees }),
      revision: c.revision,
    };
    return res.status(allErrors.length ? 400 : 200).json(
      allErrors.length ? { ...payload, error: 'Validation failed.' } : payload
    );
  }
  if (allErrors.length) {
    return res.status(400).json({ ok: false, error: allErrors[0], errors: allErrors, diff });
  }

  const saved = writeHelpers.writeConfig(
    req,
    {
      action: 'employees.merge',
      target: 'employees',
      section: 'employees',
      summary: { added: diff.added.length, changed: diff.changed.length, removed: diff.removed.length },
    },
    { employees: merged.employees }
  );
  res.json({
    ok: true,
    dryRun: false,
    diff,
    employees: saved.employees,
    revision: saved.revision,
  });
});

// ---- dry-run (replace OR merge) ----------------------------------------
router.post('/api/employees/dry-run', requireServerAdminApi, ...jsonBody('5mb'), (req, res) => {
  const body = req.body || {};
  const mode = body.mode === 'merge' ? 'merge' : 'replace';
  const c = state();

  if (mode === 'merge') {
    if (!Array.isArray(body.employees)) {
      return res.status(400).json({ ok: false, error: 'employees must be an array.' });
    }
    const merged = mergeEmployees(c.employees, body.employees);
    const diff = diffEmployees(c.employees, merged.employees);
    const errors = [...merged.errors, ...diff.errors];
    const payload = {
      ok: errors.length === 0,
      mode,
      dryRun: true,
      diff,
      errors,
      counts: localCounts({ ...c, employees: merged.employees }),
      revision: c.revision,
    };
    return res.status(errors.length ? 400 : 200).json(
      errors.length ? { ...payload, error: 'Validation failed.' } : payload
    );
  }

  if (!Array.isArray(body.employees)) {
    return res.status(400).json({ ok: false, error: 'employees must be an array.' });
  }
  const out = [];
  const errors = [];
  // Cross-row uniqueness: a per-row validateEmployee() cannot see the other
  // rows, so duplicates (operatorId, and the two optional link emails) must be
  // rejected here or a dry-run would promise a replace the real PUT refuses.
  const seenOp = new Set();
  const seenEmail = new Set();
  const seenZmsEmail = new Set();
  const seenInternal = new Set();
  body.employees.forEach((raw, i) => {
    const r = validateEmployee(raw);
    if (!r.ok) {
      errors.push(`employees[${i}]: ${r.error}`);
      return;
    }
    if (seenOp.has(r.value.operatorId)) {
      errors.push(`employees[${i}]: duplicate operatorId ${r.value.operatorId}`);
      return;
    }
    if (r.value.email && seenEmail.has(r.value.email)) {
      errors.push(`employees[${i}]: duplicate email ${r.value.email}`);
      return;
    }
    if (r.value.zmsEmail && seenZmsEmail.has(r.value.zmsEmail)) {
      errors.push(`employees[${i}]: duplicate zmsEmail ${r.value.zmsEmail}`);
      return;
    }
    if (r.value.internalId && seenInternal.has(r.value.internalId)) {
      errors.push(`employees[${i}]: duplicate internalId ${r.value.internalId}`);
      return;
    }
    seenOp.add(r.value.operatorId);
    if (r.value.email) seenEmail.add(r.value.email);
    if (r.value.zmsEmail) seenZmsEmail.add(r.value.zmsEmail);
    if (r.value.internalId) seenInternal.add(r.value.internalId);
    out.push(r.value);
  });
  const diff = diffEmployees(c.employees, out);
  const all = [...errors, ...diff.errors];
  const payload = {
    ok: all.length === 0,
    mode: 'replace',
    dryRun: true,
    diff,
    errors: all,
    counts: localCounts({ ...c, employees: out }),
    revision: c.revision,
  };
  res.status(all.length ? 400 : 200).json(
    all.length ? { ...payload, error: 'Validation failed.' } : payload
  );
});

// ---- import dry-run -----------------------------------------------------
router.post('/api/import/dry-run', requireServerAdminApi, ...jsonBody('5mb'), (req, res) => {
  const plan = planImport(req.body);
  const payload = {
    ok: plan.ok,
    dryRun: true,
    counts: plan.counts,
    diff: plan.diff,
    errors: plan.errors,
    touched: plan.touched || null,
    revision: state().revision,
  };
  const failed = !plan.ok || (Array.isArray(plan.errors) && plan.errors.length > 0);
  res.status(failed ? 400 : 200).json(
    failed ? { ...payload, error: 'Validation failed.' } : payload
  );
});

// ---- by operatorId (single segment + literal prefix) ---------------------
router.put('/api/employees/by-id/:operatorId', requireServerAdminApi, ...jsonBody('5mb'), (req, res) => {
  const operatorId = String(req.params.operatorId || '').trim();
  if (!operatorId) return res.status(400).json({ ok: false, error: 'operatorId is required.' });

  const c = state();
  const idx = c.employees.findIndex((e) => e.operatorId === operatorId);
  if (idx === -1) return res.status(404).json({ ok: false, error: 'Employee not found.' });

  const r = validateEmployee(req.body);
  if (!r.ok) return res.status(400).json({ ok: false, error: r.error });

  if (c.employees.some((e, i) => i !== idx && e.operatorId === r.value.operatorId)) {
    return res.status(409).json({ ok: false, error: `operatorId already used: ${r.value.operatorId}` });
  }
  if (r.value.internalId && c.employees.some((e, i) => i !== idx && e.internalId === r.value.internalId)) {
    return res.status(409).json({ ok: false, error: `internalId already used: ${r.value.internalId}` });
  }
  if (r.value.email && c.employees.some((e, i) => i !== idx && e.email === r.value.email)) {
    return res.status(409).json({ ok: false, error: `Employee email already used: ${r.value.email}` });
  }
  if (r.value.zmsEmail && c.employees.some((e, i) => i !== idx && e.zmsEmail === r.value.zmsEmail)) {
    return res.status(409).json({ ok: false, error: `Employee zmsEmail already used: ${r.value.zmsEmail}` });
  }

  const employees = c.employees.slice();
  employees[idx] = r.value;
  const saved = touch({ employees }, auditActor(req));
  res.json({ ok: true, employee: r.value, revision: saved.revision });
  audit(req, { action: 'employees.update', target: operatorId, summary: { changed: 1 }, revision: saved.revision });
});

router.delete('/api/employees/by-id/:operatorId', requireServerAdminApi, (req, res) => {
  const operatorId = String(req.params.operatorId || '').trim();
  const c = state();
  const next = c.employees.filter((e) => e.operatorId !== operatorId);
  if (next.length === c.employees.length) {
    return res.status(404).json({ ok: false, error: 'Employee not found.' });
  }
  const saved = touch({ employees: next }, auditActor(req));
  res.json({ ok: true, removed: operatorId, revision: saved.revision });
  audit(req, { action: 'employees.delete', target: operatorId, summary: { removed: 1 }, revision: saved.revision });
});

// ---- legacy, by email (registered last: see ROUTE ORDER note) -----------
router.put('/api/employees/:email', requireServerAdminApi, ...jsonBody('5mb'), (req, res) => {
  const email = String(req.params.email || '').toLowerCase();
  // The path email IDENTIFIES the row. A body email that differs would pass
  // validation against the new address while the update targets the old row,
  // silently renaming it to an unrelated address. Reject a mismatch; renaming
  // is done through /api/employees/merge or /by-id.
  const bodyEmail =
    req.body && typeof req.body.email === 'string' ? req.body.email.trim().toLowerCase() : null;
  if (bodyEmail && bodyEmail !== email) {
    return res.status(400).json({
      ok: false,
      error: 'Body email must match the :email path parameter. Use PUT /api/employees/merge to change an address.',
    });
  }
  const r = validateEmployee({ ...req.body, email });
  if (!r.ok) return res.status(400).json({ ok: false, error: r.error });

  const c = state();
  const idx = c.employees.findIndex((e) => e.email === email);
  if (idx === -1) return res.status(404).json({ ok: false, error: 'Employee not found.' });

  if (c.employees.some((e, i) => i !== idx && e.operatorId === r.value.operatorId)) {
    return res.status(409).json({ ok: false, error: `operatorId already used: ${r.value.operatorId}` });
  }
  if (r.value.internalId && c.employees.some((e, i) => i !== idx && e.internalId === r.value.internalId)) {
    return res.status(409).json({ ok: false, error: `internalId already used: ${r.value.internalId}` });
  }
  if (r.value.email && c.employees.some((e, i) => i !== idx && e.email === r.value.email)) {
    return res.status(409).json({ ok: false, error: `Employee email already used: ${r.value.email}` });
  }
  if (r.value.zmsEmail && c.employees.some((e, i) => i !== idx && e.zmsEmail === r.value.zmsEmail)) {
    return res.status(409).json({ ok: false, error: `Employee zmsEmail already used: ${r.value.zmsEmail}` });
  }

  const employees = c.employees.slice();
  employees[idx] = r.value;
  const saved = touch({ employees }, auditActor(req));
  res.json({ ok: true, employee: r.value, revision: saved.revision });
  audit(req, { action: 'employees.update', target: email, summary: { changed: 1 }, revision: saved.revision });
});

router.delete('/api/employees/:email', requireServerAdminApi, (req, res) => {
  const email = String(req.params.email || '').toLowerCase();
  const c = state();
  const next = c.employees.filter((e) => e.email !== email);
  if (next.length === c.employees.length) {
    return res.status(404).json({ ok: false, error: 'Employee not found.' });
  }
  const saved = touch({ employees: next }, auditActor(req));
  res.json({ ok: true, removed: email, revision: saved.revision });
  audit(req, { action: 'employees.delete', target: email, summary: { removed: 1 }, revision: saved.revision });
});

module.exports = router;
module.exports.planImport = planImport;
module.exports.mergeEmployees = mergeEmployees;
