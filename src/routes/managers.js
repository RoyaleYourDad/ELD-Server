'use strict';

// Trucks Guard manager list.
//
//   GET    /api/managers          OPEN (extension pull)
//   PUT    /api/managers          admin - wholesale replace
//   POST   /api/managers          admin - add one
//   PUT    /api/managers/:email   admin - update one
//   DELETE /api/managers/:email   admin

const express = require('express');
const store = require('../core/store');
const { validateManager } = require('../core/validate');
const { requireDevice, jsonBody } = require('../middleware/device-auth');
const { auditActor, audit, requireServerAdminApi, touch, countsOf, diffCounts } = require('../spine');

const state = () => store.get();

const router = express.Router();

router.get('/api/managers', requireDevice, (req, res) => {
  res.json({ ok: true, managers: state().managers });
});

router.put('/api/managers', requireServerAdminApi, ...jsonBody('200kb'), (req, res) => {
  const body = req.body;
  if (!Array.isArray(body)) {
    return res.status(400).json({ ok: false, error: 'Body must be an array of managers.' });
  }

  const seen = new Set();
  const out = [];
  for (const raw of body) {
    const r = validateManager(raw);
    if (!r.ok) return res.status(400).json({ ok: false, error: r.error });
    if (seen.has(r.value.email)) {
      return res.status(400).json({ ok: false, error: `Duplicate manager email: ${r.value.email}` });
    }
    seen.add(r.value.email);
    out.push(r.value);
  }

  const before = countsOf(state());
  const saved = touch({ managers: out }, auditActor(req));
  res.json({ ok: true, managers: saved.managers, revision: saved.revision });
  audit(req, { action: 'managers.replace', target: 'managers', summary: diffCounts(before, countsOf(saved)), revision: saved.revision });
});

router.post('/api/managers', requireServerAdminApi, ...jsonBody('200kb'), (req, res) => {
  const r = validateManager(req.body);
  if (!r.ok) return res.status(400).json({ ok: false, error: r.error });

  const c = state();
  if (c.managers.some((m) => m.email === r.value.email)) {
    return res.status(409).json({ ok: false, error: `Manager already exists: ${r.value.email}` });
  }
  const saved = touch({ managers: [...c.managers, r.value] }, auditActor(req));
  res.status(201).json({ ok: true, manager: r.value, revision: saved.revision });
  audit(req, { action: 'managers.create', target: r.value.email, summary: { added: 1 }, revision: saved.revision });
});

router.delete('/api/managers/:email', requireServerAdminApi, (req, res) => {
  const email = String(req.params.email || '').toLowerCase();
  const c = state();
  const next = c.managers.filter((m) => m.email !== email);
  if (next.length === c.managers.length) {
    return res.status(404).json({ ok: false, error: 'Manager not found.' });
  }
  const saved = touch({ managers: next }, auditActor(req));
  res.json({ ok: true, removed: email, revision: saved.revision });
  audit(req, { action: 'managers.delete', target: email, summary: { removed: 1 }, revision: saved.revision });
});

// Single-manager update. Different method from DELETE, so order is irrelevant.
router.put('/api/managers/:email', requireServerAdminApi, ...jsonBody('200kb'), (req, res) => {
  const email = String(req.params.email || '').toLowerCase();
  const r = validateManager(req.body);
  if (!r.ok) return res.status(400).json({ ok: false, error: r.error });

  const c = state();
  const index = c.managers.findIndex((m) => m.email === email);
  if (index === -1) {
    return res.status(404).json({ ok: false, error: 'Manager not found.' });
  }
  if (r.value.email !== email && c.managers.some((m, i) => i !== index && m.email === r.value.email)) {
    return res.status(409).json({ ok: false, error: `Manager already exists: ${r.value.email}` });
  }

  const managers = c.managers.slice();
  managers[index] = r.value;
  const saved = touch({ managers }, auditActor(req));
  res.json({ ok: true, manager: r.value, revision: saved.revision });
  audit(req, {
    action: 'managers.update',
    target: r.value.email,
    summary: { emailChanged: r.value.email !== email, previousEmail: email === r.value.email ? null : email },
    revision: saved.revision,
  });
});

module.exports = router;
