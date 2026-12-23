#!/usr/bin/env node
// Repairs double-encoded UTF-8 (mojibake) and strips BOMs across the repo.
// Run once:  node scripts/fix-encoding.mjs
// Safe to re-run: files without mojibake are left untouched.

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SKIP_ROOT = new Set(['.git', 'node_modules', 'data', 'dist', 'build']);
const SKIP_REL = new Set(['public/vendor']);
const TEXT_EXT = /\.(js|mjs|cjs|json|css|html?|md|txt|toml|yml|yaml|svg|example|gitignore|gitattributes)$/i;

// cp1252 characters that map to bytes 0x80–0x9F (the rest of Latin-1 is identity).
const CP1252 = new Map([
  ['\u20AC', 0x80], ['\u201A', 0x82], ['\u0192', 0x83], ['\u201E', 0x84],
  ['\u2026', 0x85], ['\u2020', 0x86], ['\u2021', 0x87], ['\u02C6', 0x88],
  ['\u2030', 0x89], ['\u0160', 0x8A], ['\u2039', 0x8B], ['\u0152', 0x8C],
  ['\u017D', 0x8E], ['\u2018', 0x91], ['\u2019', 0x92], ['\u201C', 0x93],
  ['\u201D', 0x94], ['\u2022', 0x95], ['\u2013', 0x96], ['\u2014', 0x97],
  ['\u02DC', 0x98], ['\u2122', 0x99], ['\u0161', 0x9A], ['\u203A', 0x9B],
  ['\u0153', 0x9C], ['\u017E', 0x9E], ['\u0178', 0x9F],
]);

const SUSPECT = /[\u0080-\u00FF\u0152\u0153\u0160\u0161\u017D\u017E\u0178\u0192\u02C6\u02DC\u2013\u2014\u2018\u2019\u201A\u201C\u201D\u201E\u2020\u2021\u2022\u2026\u2030\u2039\u203A\u20AC\u2122]+/g;
const decoder = new TextDecoder('utf-8', { fatal: true });

function repairRun(run) {
  const bytes = [];
  for (const ch of run) {
    const code = ch.codePointAt(0);
    if (code <= 0xff) bytes.push(code);
    else if (CP1252.has(ch)) bytes.push(CP1252.get(ch));
    else return null;
  }
  try {
    const decoded = decoder.decode(Buffer.from(bytes));
    if (decoded === run || decoded.includes('\uFFFD')) return null;
    // Only accept repairs that produce plausible text (no new control chars).
    if (/[\u0000-\u0008\u000B\u000C\u000E-\u001F]/.test(decoded)) return null;
    return decoded;
  } catch { return null; }
}

function repair(text) {
  let out = text;
  for (let pass = 0; pass < 2; pass += 1) {
    const next = out.replace(SUSPECT, (run) => repairRun(run) ?? run);
    if (next === out) break;
    out = next;
  }
  return out;
}

const changed = [];
let replacements = 0;

function walk(rel) {
  const abs = path.join(root, rel);
  let entries;
  try { entries = fs.readdirSync(abs, { withFileTypes: true }); } catch { return; }
  for (const entry of entries) {
    const childRel = rel ? `${rel}/${entry.name}` : entry.name;
    if (entry.isDirectory()) {
      if (!rel && SKIP_ROOT.has(entry.name)) continue;
      if (SKIP_REL.has(childRel)) continue;
      walk(childRel);
    } else if (entry.isFile()) {
      if (entry.name.endsWith('-source.txt') || entry.name === 'package-lock.json') continue;
      if (!TEXT_EXT.test(entry.name) && !entry.name.startsWith('.')) continue;
      const file = path.join(root, childRel);
      let text;
      try { text = fs.readFileSync(file, 'utf8'); } catch { continue; }
      let next = text;
      if (next.charCodeAt(0) === 0xfeff) next = next.slice(1);
      const before = next;
      next = repair(next);
      if (next !== text) {
        const count = (before.match(SUSPECT) || []).length;
        replacements += count || 1;
        fs.writeFileSync(file, next, 'utf8');
        changed.push(childRel);
      }
    }
  }
}

walk('');

if (!changed.length) {
  console.log('[fix-encoding] OK — no mojibake or BOMs found.');
} else {
  console.log(`[fix-encoding] repaired ${changed.length} file(s):`);
  for (const f of changed.slice(0, 60)) console.log(`  - ${f}`);
  if (changed.length > 60) console.log(`  … and ${changed.length - 60} more`);
  console.log('[fix-encoding] done. Re-run scripts/check-encoding.mjs to verify.');
}