'use strict';

const express = require('express');
const fs = require('fs');
const path = require('path');
const bus = require('../core/events');
const toolsStore = require('../core/tools-store');
const toolBundle = require('../core/tool-bundle');
const { jsonBody } = require('../middleware/access');
const { audit, requireServerAdminApi } = require('../spine');

const router = express.Router();
const BRIDGE_FILE = path.join(__dirname, '..', '..', 'public', 'tool-runtime', 'bridge.js');
const TOOL_MIME = {
  '.html': 'text/html; charset=utf-8',
  '.htm': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.mjs': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.toml': 'text/plain; charset=utf-8',
};

function payload(state) {
  return {
    ok: true,
    revision: state.revision,
    updatedAt: state.updatedAt,
    count: state.tools.length,
    tools: state.tools,
  };
}

function emitChanged(action, id, state) {
  try {
    bus.emit('tools.changed', { revision: state.revision, action, id: id || null });
  } catch {}
}

// Popup pages and their source files are served from the tool source store.
// The small bridge script gives the popup a controlled chrome.* API through
// the extension hub (storage, runtime messages, tabs, fetch).
router.use('/tool-files', async (req, res, next) => {
  if (req.method !== 'GET' && req.method !== 'HEAD') return next();
  let parts;
  try {
    parts = String(req.path || '')
      .split('/')
      .filter(Boolean)
      .map((part) => decodeURIComponent(part));
  } catch {
    return res.status(400).type('text/plain').send('Bad path');
  }
  res.removeHeader('X-Frame-Options');
  res.setHeader('Content-Security-Policy', 'frame-ancestors *');
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Cache-Control', 'no-store');

  if (parts.length === 2 && parts[0] === '_runtime' && parts[1] === 'bridge.js') {
    try {
      res.type('application/javascript; charset=utf-8').send(fs.readFileSync(BRIDGE_FILE, 'utf8'));
    } catch {
      res.status(404).type('text/plain').send('Bridge not found');
    }
    return;
  }
  if (parts.length < 2) return res.status(404).type('text/plain').send('Not found');
  const toolId = parts[0];
  if (parts.length === 3 && parts[1] === '_bundle' && parts[2] === 'background.js') {
    const result = await toolBundle.getBundle(toolId);
    if (result.notFound) return res.status(404).type('text/plain').send('Tool not found');
    if (!result.ok) return res.status(422).type('text/plain').send(`Tool background bundle failed: ${result.error}`);
    return res.type('application/javascript; charset=utf-8').send(result.code || '/* no background scripts */');
  }
  const rel = parts.slice(1).join('/');
  const tool = toolsStore.find(toolId);
  if (!tool) return res.status(404).type('text/plain').send('Tool not found');
  if (!Object.prototype.hasOwnProperty.call(tool.files || {}, rel)) {
    return res.status(404).type('text/plain').send('File not found');
  }
  let body = tool.files[rel];
  const ext = path.extname(rel).toLowerCase();
  if (ext === '.html' || ext === '.htm') {
    body = body.replace(/<head([^>]*)>/i, '<head$1>\n    <script src="/tool-files/_runtime/bridge.js"></script>');
  }
  res.type(TOOL_MIME[ext] || 'text/plain; charset=utf-8').send(body);
});

// Public read endpoints. The extension syncs the catalog and source files from them.
router.get('/api/tools/meta', (req, res) => {
  const state = toolsStore.get();
  res.set('cache-control', 'no-store');
  res.json({
    ok: true,
    revision: state.revision,
    updatedAt: state.updatedAt,
    count: state.tools.length,
    check: state.tools.map((tool) => `${tool.id}@${tool.updatedAt || ''}`).join('|'),
  });
});

router.get('/api/tools', (req, res) => {
  res.set('cache-control', 'no-store');
  res.json(payload(toolsStore.get()));
});

router.get('/api/tools/:id', (req, res) => {
  const tool = toolsStore.find(req.params.id);
  if (!tool) return res.status(404).json({ ok: false, error: 'Tool not found.' });
  res.set('cache-control', 'no-store');
  res.json({ ok: true, tool });
});


// Remote terminal source endpoints. Pull one tool with all of its source
// files, or push source files back. Push needs admin auth (x-admin-token or
// the admin session cookie), like the other write routes.
router.get('/api/tools/:id/source', (req, res) => {
  const state = toolsStore.get();
  const tool = toolsStore.find(req.params.id);
  if (!tool) return res.status(404).json({ ok: false, error: 'Tool not found.' });
  res.set('cache-control', 'no-store');
  res.json({ ok: true, revision: state.revision, updatedAt: state.updatedAt, tool });
});

function pushSourcePayload(id, body) {
  const raw = body && typeof body === 'object' && !Array.isArray(body) ? body : {};
  const nested = raw.tool && typeof raw.tool === 'object' && !Array.isArray(raw.tool)
    ? raw.tool
    : raw.meta && typeof raw.meta === 'object' && !Array.isArray(raw.meta)
      ? raw.meta
      : null;
  const meta = nested ? { ...nested } : { ...raw };
  const files = raw.files !== undefined ? raw.files : nested ? nested.files : undefined;
  delete meta.tool;
  delete meta.meta;
  delete meta.files;
  const existing = toolsStore.find(id);
  // A push can send only files. Missing fields fall back to the saved tool.
  const merged = { ...(existing || {}), ...meta, id };
  if (files !== undefined) merged.files = files;
  else if (existing) merged.files = existing.files;
  return merged;
}

function pushSource(req, res) {
  const id = String(req.params.id || '');
  if (!/^[a-z0-9][a-z0-9_-]{0,63}$/.test(id)) {
    return res.status(400).json({ ok: false, error: 'Invalid tool id.' });
  }
  const existing = toolsStore.find(id);
  const body = pushSourcePayload(id, req.body);
  const r = existing ? toolsStore.update(id, body) : toolsStore.create(body);
  if (!r.ok) {
    return res.status(r.conflict ? 409 : r.notFound ? 404 : 400).json({ ok: false, error: r.error });
  }
  audit(req, {
    action: existing ? 'tools.update' : 'tools.create',
    target: r.tool.id,
    summary: { runtime: r.tool.runtime, source: 'endpoint' },
    revision: r.state.revision,
  });
  emitChanged(existing ? 'update' : 'create', r.tool.id, r.state);
  res.status(existing ? 200 : 201).json({ ok: true, tool: r.tool, revision: r.state.revision });
}

router.put('/api/tools/:id/source', requireServerAdminApi, ...jsonBody('5mb'), pushSource);
router.post('/api/tools/:id/source', requireServerAdminApi, ...jsonBody('5mb'), pushSource);

// Bundled classic background script for the extension vessel's sandboxed
// runtime. Built on demand from the stored source files with esbuild.
router.get('/api/tools/:id/background-bundle', async (req, res) => {
  let result;
  try {
    result = await toolBundle.getBundle(req.params.id);
  } catch (err) {
    result = { ok: false, error: String((err && err.message) || err) };
  }
  if (result.notFound) return res.status(404).json({ ok: false, error: 'Tool not found.' });
  if (!result.ok) return res.status(422).json({ ok: false, error: result.error });
  res.set('cache-control', 'no-store');
  res.type('application/javascript; charset=utf-8').send(result.code || '/* no background scripts */');
});

// Self-contained popup HTML (inlined CSS/JS plus the bridge) for local caching
// in the extension. The extension writes it into its sandboxed host page.
router.get('/api/tools/:id/popup-bundle', async (req, res) => {
  let result;
  try {
    result = await toolBundle.getPopupBundle(req.params.id);
  } catch (err) {
    result = { ok: false, error: String((err && err.message) || err) };
  }
  if (result.notFound) return res.status(404).json({ ok: false, error: 'Tool not found.' });
  if (!result.ok) return res.status(422).json({ ok: false, error: result.error });
  res.removeHeader('X-Frame-Options');
  res.setHeader('Content-Security-Policy', 'frame-ancestors *');
  res.set('cache-control', 'no-store');
  res.type('text/html; charset=utf-8').send(result.html || '');
});

// Admin-only writes. requireServerAdminApi checks the admin session cookie or
// x-admin-token header and rejects every request when no admin password is set.
router.post('/api/tools/import', requireServerAdminApi, ...jsonBody('32mb'), (req, res) => {
  const r = toolsStore.importTools(req.body);
  if (!r.ok) return res.status(400).json({ ok: false, error: r.error });
  audit(req, {
    action: 'tools.import',
    target: 'tools',
    summary: { count: r.tools.length, ids: r.tools.map((tool) => tool.id) },
    revision: r.state.revision,
  });
  emitChanged('import', null, r.state);
  res.json({ ...payload(r.state), imported: r.tools.map((tool) => tool.id) });
});

router.post('/api/tools', requireServerAdminApi, ...jsonBody('5mb'), (req, res) => {
  const r = toolsStore.create(req.body);
  if (!r.ok) return res.status(r.conflict ? 409 : 400).json({ ok: false, error: r.error });
  audit(req, { action: 'tools.create', target: r.tool.id, summary: { runtime: r.tool.runtime }, revision: r.state.revision });
  emitChanged('create', r.tool.id, r.state);
  res.status(201).json({ ok: true, tool: r.tool, revision: r.state.revision });
});

router.put('/api/tools/:id', requireServerAdminApi, ...jsonBody('5mb'), (req, res) => {
  const r = toolsStore.update(req.params.id, req.body);
  if (!r.ok) return res.status(r.notFound ? 404 : 400).json({ ok: false, error: r.error });
  audit(req, { action: 'tools.update', target: r.tool.id, summary: { runtime: r.tool.runtime }, revision: r.state.revision });
  emitChanged('update', r.tool.id, r.state);
  res.json({ ok: true, tool: r.tool, revision: r.state.revision });
});

router.delete('/api/tools/:id', requireServerAdminApi, (req, res) => {
  const r = toolsStore.remove(req.params.id);
  if (!r.ok) return res.status(r.notFound ? 404 : 400).json({ ok: false, error: r.error });
  audit(req, { action: 'tools.delete', target: req.params.id, summary: { removed: 1 }, revision: r.state.revision });
  emitChanged('delete', req.params.id, r.state);
  res.json({ ok: true, removed: req.params.id, revision: r.state.revision });
});

module.exports = router;
