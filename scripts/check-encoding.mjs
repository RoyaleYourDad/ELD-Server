#!/usr/bin/env node
// Fails on BOMs or double-encoded UTF-8 (mojibake) in source files.
//   node scripts/check-encoding.mjs          exit 1 on findings
//   node scripts/check-encoding.mjs --warn   print findings, exit 0

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const warnOnly = process.argv.includes('--warn');
const SKIP_DIRS = new Set(['.git', 'node_modules', 'data', 'dist', 'build']);
const TEXT_EXT = /\.(js|mjs|cjs|jsx|ts|tsx|json|css|html|htm|md|toml|txt|example|svg|gitignore|gitattributes)$/;
const EXTRA = new Set(['.env.example', '.gitignore', '.gitattributes']);

// Sequences that mean UTF-8 was decoded as Latin-1/Windows-1252 and re-encoded.
// Written as \u escapes so this file never contains the bad bytes itself.
const PATTERNS = [
  ['\u00c3\u00a2\u00e2\u201a\u00ac', 'double-encoded UTF-8 (euro sequence)'],
  ['\u00c3\u201a\u00c2\u00b7', 'double-encoded middle dot'],
  ['\u00ef\u00bb\u00bf', 'BOM text (three glyphs)'],
  ['\u00c3\u00af\u00c2\u00bb\u00c2\u00bf', 'double-encoded BOM'],
  ['\u00e2\u20ac\u201d', 'mojibake em dash'],
  ['\u00e2\u20ac\u00a6', 'mojibake ellipsis'],
  ['\u00e2\u2020\u2019', 'mojibake arrow'],
  ['\u00c2\u00b7', 'mojibake middle dot'],
  ['\u00f0\u0178', 'mojibake emoji'],
  ['\u00e2\u0161', 'mojibake warning sign'],
];

function includeFile(name) {
  if (name.endsWith('-source.txt')) return false;
  if (name === 'package-lock.json') return false;
  if (EXTRA.has(name)) return true;
  if (name.startsWith('.')) return false;
  return TEXT_EXT.test(name);
}

const findings = [];

function scanText(file, rel) {
  let text;
  try {
    text = fs.readFileSync(file, 'utf8');
  } catch {
    return;
  }
  if (text.charCodeAt(0) === 0xfeff) findings.push(`${rel}: starts with a BOM`);
  const lines = text.split('\n');
  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i];
    for (const [needle, label] of PATTERNS) {
      if (line.includes(needle)) {
        findings.push(`${rel}:${i + 1}: ${label}`);
        break;
      }
    }
    if (line.includes('\ufeff')) {
      findings.push(`${rel}:${i + 1}: contains a BOM character`);
    }
  }
}

function walk(dir, prefix) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const rel = prefix ? `${prefix}/${entry.name}` : entry.name;
    if (entry.isDirectory()) {
      if (prefix === '' && SKIP_DIRS.has(entry.name)) continue;
      if (entry.name === 'node_modules' || entry.name === '.git') continue;
      walk(path.join(dir, entry.name), rel);
    } else if (entry.isFile() && includeFile(entry.name)) {
      scanText(path.join(dir, entry.name), rel);
    }
  }
}

walk(root, '');

// Also check the source strings embedded inside seed/tools.json.
const seedFile = path.join(root, 'seed', 'tools.json');
if (fs.existsSync(seedFile)) {
  try {
    const seed = JSON.parse(fs.readFileSync(seedFile, 'utf8'));
    const visit = (value, where) => {
      if (typeof value === 'string') {
        if (value.includes('\ufeff')) findings.push(`seed/tools.json ${where}: contains a BOM character`);
        for (const [needle, label] of PATTERNS) {
          if (value.includes(needle)) findings.push(`seed/tools.json ${where}: ${label}`);
        }
      } else if (Array.isArray(value)) {
        value.forEach((v, i) => visit(v, `${where}[${i}]`));
      } else if (value && typeof value === 'object') {
        for (const [k, v] of Object.entries(value)) visit(v, `${where}.${k}`);
      }
    };
    visit(seed, '$');
  } catch (err) {
    findings.push(`seed/tools.json: invalid JSON (${err.message})`);
  }
}

if (!findings.length) {
  console.log('[encoding] OK — no BOMs or mojibake found.');
  process.exit(0);
}

const shown = findings.slice(0, 40);
console.error(`[encoding] ${findings.length} problem${findings.length === 1 ? '' : 's'} found:`);
for (const f of shown) console.error(`  - ${f}`);
if (findings.length > shown.length) console.error(`  ... and ${findings.length - shown.length} more`);
process.exit(warnOnly ? 0 : 1);
