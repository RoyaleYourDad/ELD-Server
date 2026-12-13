'use strict';

// Copy Info content: templates and dropdown buttons.
//
//   GET    /api/templates   OPEN    GET /api/buttons   OPEN
//   PUT    /api/templates   admin   PUT /api/buttons   admin
//   POST   /api/templates   admin
//   PUT    /api/templates/:id  admin
//   DELETE /api/templates/:id  admin
//
// Templates are the one place content lives; the bundle ships none, so this is
// the single source the extension reads through /api/config.

const express = require('express');
const store = require('../core/store');
const { validateTemplate, validateTemplatesBundle } = require('../core/validate');
const { requireDevice, requireAdminOrDevice, jsonBody } = require('../middleware/device-auth');
const { auditActor, audit, touch, countsOf, diffCounts } = require('../spine');

const state = () => store.get();

const router = express.Router();

// ---------------------------------------------------------------- templates

router.get('/api/templates', requireDevice, (req, res) => {
  res.json({ ok: true, templates: state().templates });
});

router.put('/api/templates', requireAdminOrDevice, ...jsonBody('200kb'), (req, res) => {
  const r = validateTemplatesBundle(req.body);
  if (!r.ok) return res.status(400).json({ ok: false, error: r.error });

  const c = state();
  const merged = { ...c.templates, ...r.value };
  const check = validateTemplatesBundle(merged);
  if (!check.ok) return res.status(400).json({ ok: false, error: check.error });

  const before = countsOf(state());
  const saved = touch({ templates: merged }, auditActor(req));
  res.json({ ok: true, templates: saved.templates, revision: saved.revision });
  audit(req, { action: 'templates.replace', target: 'templates', summary: diffCounts(before, countsOf(saved)), revision: saved.revision });
});

router.post('/api/templates', requireAdminOrDevice, ...jsonBody('200kb'), (req, res) => {
  const r = validateTemplate(req.body);
  if (!r.ok) return res.status(400).json({ ok: false, error: r.error });

  const c = state();
  if (c.templates.templates.some((t) => t.id === r.value.id)) {
    return res.status(409).json({ ok: false, error: `Template id already exists: ${r.value.id}` });
  }
  const templates = { ...c.templates, templates: [...c.templates.templates, r.value] };
  const saved = touch({ templates }, auditActor(req));
  res.status(201).json({ ok: true, template: r.value, revision: saved.revision });
  audit(req, { action: 'templates.create', target: r.value.id, summary: { added: 1 }, revision: saved.revision });
});

router.put('/api/templates/:id', requireAdminOrDevice, ...jsonBody('200kb'), (req, res) => {
  const id = req.params.id;
  const r = validateTemplate({ ...req.body, id });
  if (!r.ok) return res.status(400).json({ ok: false, error: r.error });

  const c = state();
  const idx = c.templates.templates.findIndex((t) => t.id === id);
  if (idx === -1) return res.status(404).json({ ok: false, error: 'Template not found.' });

  const list = c.templates.templates.slice();
  list[idx] = r.value;
  const saved = touch({ templates: { ...c.templates, templates: list } }, auditActor(req));
  res.json({ ok: true, template: r.value, revision: saved.revision });
  audit(req, { action: 'templates.update', target: id, summary: { changed: 1 }, revision: saved.revision });
});

router.delete('/api/templates/:id', requireAdminOrDevice, (req, res) => {
  const id = req.params.id;
  const c = state();

  const usedByButton = c.templates.dropdownButtons.find((b) => b.templateId === id);
  if (usedByButton) {
    return res.status(409).json({
      ok: false,
      error: `Template "${id}" is still used by button "${usedByButton.id}". Remove or repoint the button first.`,
    });
  }
  if (c.templates.mainCopyTemplateId === id) {
    return res.status(409).json({
      ok: false,
      error: `Template "${id}" is the main copy template. Pick a different one first.`,
    });
  }

  const list = c.templates.templates.filter((t) => t.id !== id);
  if (list.length === c.templates.templates.length) {
    return res.status(404).json({ ok: false, error: 'Template not found.' });
  }
  const saved = touch({ templates: { ...c.templates, templates: list } }, auditActor(req));
  res.json({ ok: true, removed: id, revision: saved.revision });
  audit(req, { action: 'templates.delete', target: id, summary: { removed: 1 }, revision: saved.revision });
});

// ------------------------------------------------------------------ buttons

router.get('/api/buttons', requireDevice, (req, res) => {
  res.json({ ok: true, dropdownButtons: state().templates.dropdownButtons });
});

router.put('/api/buttons', requireAdminOrDevice, ...jsonBody('200kb'), (req, res) => {
  if (!Array.isArray(req.body)) {
    return res.status(400).json({ ok: false, error: 'Body must be an array of buttons.' });
  }
  const r = validateTemplatesBundle({ dropdownButtons: req.body });
  if (!r.ok) return res.status(400).json({ ok: false, error: r.error });

  const c = state();
  const merged = { ...c.templates, dropdownButtons: r.value.dropdownButtons };
  const check = validateTemplatesBundle(merged);
  if (!check.ok) return res.status(400).json({ ok: false, error: check.error });

  const before = countsOf(state());
  const saved = touch({ templates: merged }, auditActor(req));
  res.json({ ok: true, dropdownButtons: saved.templates.dropdownButtons, revision: saved.revision });
  audit(req, { action: 'buttons.replace', target: 'buttons', summary: diffCounts(before, countsOf(saved)), revision: saved.revision });
});

module.exports = router;
