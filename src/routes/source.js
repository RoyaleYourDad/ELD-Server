'use strict';

// Read-only source browser for Code Studio.
// Mount in server.js alongside the other routers:
//   app.use(require('./src/routes/source'));

const express = require('express');
const fs = require('fs');
const path = require('path');
const spine = require('../spine');

const ROOT = path.join(__dirname, '..', '..');
const MAX_FILE_BYTES = 1024 * 1024;
const MAX_TREE_ENTRIES = 4000;

const ALLOWED_DIRS = ['src', 'public', 'scripts'];
const ALLOWED_ROOT_FILES = new Set([
  'server.js', 'package.json', 'README.md', '.env.example', '.gitattributes', '.gitignore',
]);
const ALLOWED_SEED = new Set(['seed/tools.json']);
const TEXT_EXT = /\.(js|mjs|cjs|json|css|html?|md|txt|toml|yml|yaml|svg|example|gitignore|gitattributes)$/i;

const router = express.Router();

function guard(req, res, next) {
  if (typeof spine.requireServerAdminApi === 'function') return spine.requireServerAdminApi(req, res, next);
  if (spine.isAdminAuthed && spine.isAdminAuthed(req)) return next();
  return res.status(401).json({ ok: false, error: 'Admin authentication required.' });
}

function isAllowedRel(rel) {
  if (!rel || rel.includes('\0')) return false;
  if (rel.startsWith('public/vendor/')) return false;
  if (rel === '.env' || rel.startsWith('data/') || rel.startsWith('node_modules/') || rel.startsWith('.git/')) return false;
  if (ALLOWED_ROOT_FILES.has(rel)) return true;
  if (ALLOWED_SEED.has(rel)) return true;
  return ALLOWED_DIRS.some((dir) => rel === dir || rel.startsWith(`${dir}/`));
}

function safeResolve(rel) {
  const clean = String(rel || '').replace(/\\/g, '/').replace(/^\/+/, '');
  if (!clean || clean.split('/').includes('..') || path.isAbsolute(clean)) return null;
  if (!isAllowedRel(clean)) return null;
  const abs = path.resolve(ROOT, clean);
  if (!abs.startsWith(ROOT + path.sep) && abs !== ROOT) return null;
  let real;
  try { real = fs.realpathSync(abs); } catch { return null; }
  const realRoot = fs.realpathSync(ROOT);
  if (!real.startsWith(realRoot + path.sep)) return null;
  return { abs: real, rel: clean };
}

function walk(dirRel, out) {
  const abs = path.join(ROOT, dirRel);
  let entries;
  try { entries = fs.readdirSync(abs, { withFileTypes: true }); } catch { return; }
  entries.sort((a, b) => a.name.localeCompare(b.name));
  for (const entry of entries) {
    if (out.length >= MAX_TREE_ENTRIES) return;
    const rel = `${dirRel}/${entry.name}`;
    if (entry.isDirectory()) {
      if (entry.name === 'node_modules' || entry.name === '.git' || rel === 'public/vendor') continue;
      walk(rel, out);
    } else if (entry.isFile()) {
      if (!TEXT_EXT.test(entry.name) && !ALLOWED_ROOT_FILES.has(entry.name)) continue;
      if (!isAllowedRel(rel)) continue;
      try {
        const st = fs.statSync(path.join(ROOT, rel));
        if (st.size <= MAX_FILE_BYTES) out.push({ path: rel, bytes: st.size });
      } catch {}
    }
  }
}

router.get('/api/source/tree', guard, (req, res) => {
  const files = [];
  for (const dir of ALLOWED_DIRS) walk(dir, files);
  for (const rel of [...ALLOWED_ROOT_FILES, ...ALLOWED_SEED]) {
    const abs = path.join(ROOT, rel);
    try {
      const st = fs.statSync(abs);
      if (st.isFile() && st.size <= MAX_FILE_BYTES) files.push({ path: rel, bytes: st.size });
    } catch {}
  }
  files.sort((a, b) => a.path.localeCompare(b.path));
  res.set('cache-control', 'no-store');
  res.json({ ok: true, files });
});

router.get('/api/source/file', guard, (req, res) => {
  const target = safeResolve(req.query.path);
  if (!target) return res.status(404).json({ ok: false, error: 'File not found.' });
  let st;
  try { st = fs.statSync(target.abs); } catch { return res.status(404).json({ ok: false, error: 'File not found.' }); }
  if (!st.isFile()) return res.status(404).json({ ok: false, error: 'File not found.' });
  if (st.size > MAX_FILE_BYTES) return res.status(413).json({ ok: false, error: 'File is too large to browse (limit 1 MB).' });
  let content;
  try { content = fs.readFileSync(target.abs, 'utf8'); }
  catch { return res.status(500).json({ ok: false, error: 'Could not read the file.' }); }
  if (content.includes('\0')) return res.status(415).json({ ok: false, error: 'Binary files cannot be browsed.' });
  res.set('cache-control', 'no-store');
  res.json({ ok: true, path: target.rel, bytes: st.size, content });
});

module.exports = router;