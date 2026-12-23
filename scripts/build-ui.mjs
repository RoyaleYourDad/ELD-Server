#!/usr/bin/env node
// Bundles the vendored CodeMirror editor entry into public/vendor/editor.bundle.js.
// Run: npm run build:ui

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import esbuild from 'esbuild';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const outfile = path.join(root, 'public', 'vendor', 'editor.bundle.js');
fs.mkdirSync(path.dirname(outfile), { recursive: true });

await esbuild.build({
  entryPoints: [path.join(root, 'scripts', 'editor-entry.js')],
  bundle: true,
  format: 'esm',
  target: ['chrome110'],
  minify: true,
  legalComments: 'none',
  outfile,
});

const bytes = fs.statSync(outfile).size;
console.log(`[build-ui] wrote public/vendor/editor.bundle.js (${(bytes / 1024).toFixed(0)} KB)`);
