#!/usr/bin/env node
// Writes server-source.txt in the project root:
//   1. a file tree of the project
//   2. every source file, path and full contents
// Skips data/, node_modules/, .git/, logs, .env, binary files and lockfiles.

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const outName = 'server-source.txt';
const outFile = path.join(root, outName);

const SKIP_DIRS = new Set(['.git', 'node_modules', 'data', 'dist', 'build']);
const EXTRA_FILES = new Set(['.env.example', '.gitignore', '.gitattributes']);
const TEXT_EXT = new Set([
  '.js', '.mjs', '.cjs', '.jsx', '.ts', '.tsx',
  '.html', '.htm', '.css', '.json', '.md', '.toml',
  '.yml', '.yaml', '.txt', '.sh', '.ps1',
]);

function include(name) {
  if (name === outName) return false;
  if (EXTRA_FILES.has(name)) return true;
  if (name.startsWith('.')) return false;
  const ext = path.extname(name).toLowerCase();
  return TEXT_EXT.has(ext);
}

const rels = [];
function walk(dir, prefix) {
  const entries = fs.readdirSync(dir, { withFileTypes: true });
  for (const entry of entries) {
    const rel = prefix ? `${prefix}/${entry.name}` : entry.name;
    if (entry.isDirectory()) {
      // Skip root-level data/, node_modules/, .git/, dist/, build/ only.
      // Nested folders named data/ (such as public/data/) are real source.
      const rootLevel = prefix === '';
      if (rootLevel && SKIP_DIRS.has(entry.name)) continue;
      if (entry.name === 'node_modules' || entry.name === '.git') continue;
      // Build artifact (npm run build:ui); regenerate, not source.
      if (rel === 'public/vendor') continue;
      walk(path.join(dir, entry.name), rel);
    } else if (entry.isFile() && include(entry.name)) {
      rels.push(rel);
    }
  }
}
walk(root, '');
rels.sort((a, b) => a.localeCompare(b));

function buildTree(paths) {
  const tree = { dirs: new Map(), files: [] };
  for (const rel of paths) {
    const parts = rel.split('/');
    let node = tree;
    for (let i = 0; i < parts.length - 1; i += 1) {
      if (!node.dirs.has(parts[i])) node.dirs.set(parts[i], { dirs: new Map(), files: [] });
      node = node.dirs.get(parts[i]);
    }
    node.files.push(parts[parts.length - 1]);
  }
  return tree;
}

function renderTree(node, prefix, lines) {
  const dirs = Array.from(node.dirs.keys()).sort();
  const files = node.files.slice().sort();
  const entries = [
    ...dirs.map((name) => ({ name, dir: true })),
    ...files.map((name) => ({ name, dir: false })),
  ];
  entries.forEach((entry, i) => {
    const last = i === entries.length - 1;
    lines.push(`${prefix}${last ? '`-- ' : '|-- '}${entry.name}${entry.dir ? '/' : ''}`);
    if (entry.dir) renderTree(node.dirs.get(entry.name), prefix + (last ? '    ' : '|   '), lines);
  });
}

const treeLines = [];
renderTree(buildTree(rels), '', treeLines);

const chunks = [];
chunks.push(`${path.basename(root)} source dump`);
chunks.push(`files: ${rels.length}`);
chunks.push('');
chunks.push('FILE TREE');
chunks.push(treeLines.join('\n'));
chunks.push('');

let totalBytes = 0;
for (const rel of rels) {
  const full = path.join(root, rel);
  const content = fs.readFileSync(full, 'utf8').replace(/\r\n/g, '\n');
  totalBytes += content.length;
  chunks.push('='.repeat(79));
  chunks.push(`FILE: ${rel}`);
  chunks.push('='.repeat(79));
  chunks.push(content.endsWith('\n') ? content.slice(0, -1) : content);
  chunks.push('');
}

fs.writeFileSync(outFile, chunks.join('\n'), 'utf8');
console.log(`Wrote ${outFile}`);
console.log(`${rels.length} files, ${totalBytes} chars of source.`);
