// Seeds the employee directory into a running config server.
//
// Source format, one person per line, pipe-delimited:
//   01. Shaxboz                   | Employee ID: 225 | Match ID: l8w70DUySOONnjpL |
//
// Parsed into { name, operatorId, internalId, email: null } records and PUT
// (full replace) to /api/employees. Idempotent-ish: re-running REPLACES the
// whole directory, so any manually linked rtelogs emails are wiped - the
// script prints that warning loudly on every run.
//
// The seed file is an INPUT, not part of the server tree: point ELD_SEED_FILE
// at it. With no override, a random.txt at the repo root is used if present.
//
// Usage: node server/scripts/seed-employees.mjs
// Reads the admin password from ELD_ADMIN_PASSWORD or falls back to the
// default for this deployment.

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const BASE_URL = process.env.ELD_BASE_URL || 'http://127.0.0.1:8787';
// No default password: a hardcoded fallback let a mistaken run authenticate
// against a real server and wipe the directory. The password must be supplied.
const PASSWORD = process.env.ELD_ADMIN_PASSWORD || '';
// A --replace/--yes flag (or ELD_SEED_CONFIRM=1) is required to write. Without
// it the script previews what it WOULD do and changes nothing.
const CONFIRM =
  process.argv.includes('--replace') ||
  process.argv.includes('--yes') ||
  process.env.ELD_SEED_CONFIRM === '1';

const here = path.dirname(fileURLToPath(import.meta.url));
// scripts/ -> server/ -> repo root
const REPO_ROOT = path.resolve(here, '..', '..');
const SOURCE_FILE = process.env.ELD_SEED_FILE || path.join(REPO_ROOT, 'random.txt');

// "01. Name  | Employee ID: 225 | Match ID: l8w70DUySOONnjpL |"
const LINE_RE = /^\s*(\d+)\.\s+(.+?)\s*\|\s*Employee ID:\s*(\S+)\s*\|\s*Match ID:\s*([A-Za-z0-9]{16})\s*\|?\s*$/;

function parse(source) {
  const lines = source.split(/\r?\n/);
  const records = [];
  const failures = [];

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (!line.trim()) continue;
    const m = LINE_RE.exec(line);
    if (!m) {
      failures.push(`line ${i + 1}: ${JSON.stringify(line)}`);
      continue;
    }
    const [, num, rawName, employeeId, matchId] = m;
    // Name is kept verbatim apart from the outer trim (regex already trimmed);
    // doubles like "Xojiakbar 2", suffixes like "NEW"/"TR" and double spaces
    // stay exactly as written in the file.
    const name = rawName.trim();
    if (!name) {
      failures.push(`line ${i + 1}: empty name`);
      continue;
    }
    if (!/^\d+$/.test(employeeId)) {
      failures.push(`line ${i + 1}: Employee ID is not numeric: ${employeeId}`);
      continue;
    }
    records.push({
      name,
      operatorId: employeeId,
      internalId: matchId,
      email: null,
    });
    void num;
  }

  return { records, failures };
}

function checkUniqueness(records) {
  const errors = [];
  const byOp = new Map();
  const byInternal = new Map();
  for (const r of records) {
    if (byOp.has(r.operatorId)) {
      errors.push(`duplicate Employee ID ${r.operatorId} (${byOp.get(r.operatorId)} vs ${r.name})`);
    } else {
      byOp.set(r.operatorId, r.name);
    }
    if (byInternal.has(r.internalId)) {
      errors.push(`duplicate Match ID ${r.internalId} (${byInternal.get(r.internalId)} vs ${r.name})`);
    } else {
      byInternal.set(r.internalId, r.name);
    }
  }
  return errors;
}

async function api(method, urlPath, { token, body } = {}) {
  const res = await fetch(BASE_URL + urlPath, {
    method,
    headers: {
      'content-type': 'application/json',
      ...(token ? { 'x-admin-token': token } : {}),
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await res.text();
  let json = null;
  try { json = text ? JSON.parse(text) : null; } catch { json = { error: text }; }
  if (!res.ok) {
    throw new Error(`${method} ${urlPath} -> HTTP ${res.status}: ${(json && json.error) || text}`);
  }
  return json;
}

async function main() {
  console.log('');
  console.log('  ELD Tools Hub — seed employees from random.txt');
  console.log('  ────────────────────────────────────────────────');

  const source = fs.readFileSync(SOURCE_FILE, 'utf8');
  const lineCount = source.split(/\r?\n/).filter((l) => l.trim()).length;
  const { records, failures } = parse(source);

  if (failures.length) {
    console.error('  ABORT: lines failed to parse:');
    for (const f of failures) console.error(`    - ${f}`);
    process.exit(1);
  }
  console.log(`  parsed     ${records.length}/${lineCount} lines`);

  const dupErrors = checkUniqueness(records);
  if (dupErrors.length) {
    console.error('  ABORT: duplicates in the source file:');
    for (const e of dupErrors) console.error(`    - ${e}`);
    process.exit(1);
  }
  console.log('  unique     operatorId + internalId all distinct');

  console.log('');
  console.log('  WARNING: this is a FULL REPLACE. Re-running overwrites any');
  console.log('  rtelogs emails linked by hand via the API. Back those up');
  console.log('  (GET /api/export) before re-seeding.');
  console.log('');

  if (!CONFIRM) {
    console.log('  DRY RUN - nothing was written.');
    console.log(`  ${records.length} employees parsed and validated.`);
    console.log('  Re-run with --replace (or ELD_SEED_CONFIRM=1) to apply.');
    console.log('');
    return;
  }
  if (!PASSWORD) {
    console.error('  ABORT: set ELD_ADMIN_PASSWORD to the server admin password.');
    console.error('  (There is deliberately no default password.)');
    process.exit(1);
  }

  const login = await api('POST', '/api/admin/extension-token', {
    body: { password: PASSWORD, label: 'seed-script' },
  });
  const token = login.token;
  if (!token) throw new Error('extension-token returned no token');
  console.log(`  logged in  ${BASE_URL}`);

  const saved = await api('PUT', '/api/employees', { token, body: records });
  console.log(`  saved      ${saved.employees.length} employees (rev ${saved.revision})`);

  // Summary table
  const nameW = Math.max('Name'.length, ...saved.employees.map((e) => (e.name || '').length));
  const opW = 'Operator ID'.length;
  const intW = 'Internal app ID'.length;
  const emW = 'Rtelogs email'.length;
  const line = '─'.repeat(nameW + opW + intW + emW + 10);
  console.log('');
  console.log(`  ${'Name'.padEnd(nameW)}  ${'Operator ID'.padStart(opW)}  ${'Internal app ID'.padEnd(intW)}  ${'Rtelogs email'.padEnd(emW)}`);
  console.log(`  ${line}`);
  for (const e of saved.employees) {
    const email = e.email ? e.email : '(not linked)';
    console.log(
      `  ${String(e.name || '').padEnd(nameW)}  ${String(e.operatorId).padStart(opW)}  ${String(e.internalId).padEnd(intW)}  ${email.padEnd(emW)}`
    );
  }
  console.log(`  ${line}`);
  console.log('');
}

main().catch((e) => {
  console.error('  SEED FAILED:', e.message || e);
  process.exit(1);
});
