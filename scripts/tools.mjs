#!/usr/bin/env node
// Terminal tool client for the config server tool source store.
//
//   node scripts/tools.mjs list                      [--server URL]
//   node scripts/tools.mjs pull <id> <folder>        [--server URL]
//   node scripts/tools.mjs push <folder> [--yes]     [--server URL] [--password PW]
//
// A tool folder looks like:
//   <folder>/tool.json      catalog metadata + runtime manifest
//   <folder>/files/...      every source file, relative to the tool root
//
// Push authenticates with the admin password (flag --password, env
// ELD_ADMIN_PASSWORD, or a prompt). It replaces the whole tool on the server
// and asks for confirmation unless --yes is given.

import fs from 'node:fs';
import path from 'node:path';
import readline from 'node:readline';

const DEFAULT_SERVER = process.env.ELD_SERVER || 'http://localhost:8787';
const TOOL_META_KEYS = [
  'id',
  'name',
  'shortName',
  'tagline',
  'description',
  'sites',
  'matches',
  'icon',
  'color',
  'auto',
  'optIn',
  'hidden',
  'builtIn',
  'maintenance',
  'folder',
  'version',
  'contentScripts',
  'backgroundScripts',
  'popup',
  'declarativeNetRequestRules',
];

function usage() {
  console.log(
    [
      'Usage:',
      '  node scripts/tools.mjs list [--server URL]',
      '  node scripts/tools.mjs pull <id> <folder> [--server URL]',
      '  node scripts/tools.mjs push <folder> [--yes] [--server URL] [--password PW]',
      '',
      'Server: --server URL or env ELD_SERVER (default http://localhost:8787).',
      'Access key: env ELD_ACCESS_KEY, when the server requires one.',
      'Password: --password PW, env ELD_ADMIN_PASSWORD, or prompt.',
      'Tool folder: tool.json (metadata + manifest) and files/ (all source files).',
    ].join('\n')
  );
}

function parseArgs(argv) {
  const args = { _: [], server: DEFAULT_SERVER, password: process.env.ELD_ADMIN_PASSWORD || '', yes: false };
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    if (a === '--server') args.server = argv[++i] || DEFAULT_SERVER;
    else if (a === '--password') args.password = argv[++i] || '';
    else if (a === '--yes' || a === '-y') args.yes = true;
    else if (a === '--help' || a === '-h') args.help = true;
    else args._.push(a);
  }
  args.server = String(args.server).replace(/\/+$/, '');
  return args;
}

function ask(question) {
  return new Promise((resolve) => {
    const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
    rl.question(question, (answer) => {
      rl.close();
      resolve(answer);
    });
  });
}

async function jsonRequest(url, options = {}) {
  const headers = { ...(options.headers || {}) };
  if (process.env.ELD_ACCESS_KEY) headers['x-access-key'] = process.env.ELD_ACCESS_KEY;
  const res = await fetch(url, { ...options, headers });
  const text = await res.text();
  let body = null;
  try {
    body = text ? JSON.parse(text) : null;
  } catch {
    body = null;
  }
  if (!res.ok) {
    const message = (body && body.error) || text || `HTTP ${res.status}`;
    const err = new Error(message);
    err.status = res.status;
    throw err;
  }
  return body;
}

async function getTool(server, id) {
  return jsonRequest(`${server}/api/tools/${encodeURIComponent(id)}`);
}

function sanitizeRelPath(rel) {
  const clean = String(rel || '').replace(/\\/g, '/').split('/').filter((part) => part && part !== '.' && part !== '..');
  return clean.join('/');
}

function readFolderFiles(filesDir) {
  const out = {};
  if (!fs.existsSync(filesDir)) return out;
  const walk = (dir, prefix) => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      const rel = prefix ? `${prefix}/${entry.name}` : entry.name;
      if (entry.isDirectory()) walk(full, rel);
      else if (entry.isFile()) out[sanitizeRelPath(rel)] = fs.readFileSync(full, 'utf8');
    }
  };
  walk(filesDir, '');
  return out;
}

function writeFolderFiles(filesDir, files) {
  fs.rmSync(filesDir, { recursive: true, force: true });
  for (const [rel, content] of Object.entries(files || {})) {
    const safe = sanitizeRelPath(rel);
    if (!safe) continue;
    const full = path.join(filesDir, safe);
    if (!full.startsWith(filesDir + path.sep) && full !== filesDir) {
      throw new Error(`Refusing unsafe path: ${rel}`);
    }
    fs.mkdirSync(path.dirname(full), { recursive: true });
    fs.writeFileSync(full, String(content), 'utf8');
  }
}

function diffFiles(before, after) {
  const prev = before || {};
  const next = after || {};
  const added = Object.keys(next).filter((p) => !(p in prev));
  const removed = Object.keys(prev).filter((p) => !(p in next));
  const changed = Object.keys(next).filter((p) => p in prev && prev[p] !== next[p]);
  return { added, removed, changed };
}

async function login(server, password) {
  if (!password) throw new Error('Admin password is required. Use --password, ELD_ADMIN_PASSWORD, or the prompt.');
  const res = await fetch(`${server}/api/admin/extension-token`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ password }),
  });
  const body = await res.json().catch(() => null);
  if (!res.ok || !body || !body.ok || !body.token) {
    throw new Error((body && body.error) || `Login failed (HTTP ${res.status}).`);
  }
  return body.token;
}

async function cmdList(args) {
  const payload = await jsonRequest(`${args.server}/api/tools`);
  const tools = Array.isArray(payload.tools) ? payload.tools : [];
  if (!tools.length) {
    console.log('No tools on the server.');
    return;
  }
  console.log(`Server: ${args.server} (revision ${payload.revision ?? '?'})`);
  for (const tool of tools) {
    const count = Object.keys(tool.files || {}).length;
    console.log(
      `${String(tool.id).padEnd(18)} ${String(tool.version || '').padEnd(8)} ${String(count).padStart(3)} files  ${tool.updatedAt || ''}  ${tool.name || ''}`
    );
  }
}

async function cmdPull(args) {
  const [id, folder] = args._.slice(1);
  if (!id || !folder) {
    usage();
    process.exitCode = 1;
    return;
  }
  const data = await getTool(args.server, id);
  const tool = data && data.tool;
  if (!tool) throw new Error('Tool not found.');
  const meta = {};
  for (const key of TOOL_META_KEYS) {
    if (tool[key] !== undefined) meta[key] = tool[key];
  }
  const root = path.resolve(folder);
  fs.mkdirSync(root, { recursive: true });
  writeFolderFiles(path.join(root, 'files'), tool.files || {});
  fs.writeFileSync(path.join(root, 'tool.json'), JSON.stringify(meta, null, 2) + '\n', 'utf8');
  const count = Object.keys(tool.files || {}).length;
  console.log(`Pulled "${id}" (${count} files) into ${root}`);
  console.log(`  ${path.join(root, 'tool.json')}`);
  console.log(`  ${path.join(root, 'files')}${path.sep}`);
  console.log('Edit files, then push with: npm run tools -- push ' + JSON.stringify(folder));
}

async function cmdPush(args) {
  const [folder] = args._.slice(1);
  if (!folder) {
    usage();
    process.exitCode = 1;
    return;
  }
  const root = path.resolve(folder);
  const metaFile = path.join(root, 'tool.json');
  if (!fs.existsSync(metaFile)) throw new Error(`Missing ${metaFile}`);
  let meta;
  try {
    meta = JSON.parse(fs.readFileSync(metaFile, 'utf8'));
  } catch (err) {
    throw new Error(`tool.json is not valid JSON: ${err.message}`);
  }
  if (!meta || typeof meta !== 'object' || !meta.id) throw new Error('tool.json needs an "id" field.');
  const files = readFolderFiles(path.join(root, 'files'));
  if (!Object.keys(files).length) throw new Error(`No files found in ${path.join(root, 'files')}`);

  let existing = null;
  try {
    const res = await getTool(args.server, meta.id);
    existing = res && res.tool ? res.tool : null;
  } catch (err) {
    if (err.status !== 404) throw err;
  }
  const diff = diffFiles(existing ? existing.files : {}, files);
  const action = existing ? 'Update' : 'Create';
  console.log(`${action} tool "${meta.id}" on ${args.server}`);
  console.log(`  files: ${Object.keys(files).length} (${diff.changed.length} changed, ${diff.added.length} added, ${diff.removed.length} removed)`);
  if (diff.added.length) console.log(`  added: ${diff.added.slice(0, 8).join(', ')}${diff.added.length > 8 ? ', ...' : ''}`);
  if (diff.removed.length) console.log(`  removed: ${diff.removed.slice(0, 8).join(', ')}${diff.removed.length > 8 ? ', ...' : ''}`);
  if (existing && !diff.changed.length && !diff.added.length && !diff.removed.length) {
    console.log('No file changes. Metadata changes still apply.');
  }
  if (!args.yes) {
    const answer = await ask('Push these changes to the server? [y/N] ');
    if (!/^y(es)?$/i.test(answer.trim())) {
      console.log('Cancelled. Nothing was changed.');
      return;
    }
  }

  let password = args.password;
  if (!password) {
    password = await ask('Admin password: ');
  }
  const token = await login(args.server, password);
  const payload = { ...meta, files };
  const headers = { 'Content-Type': 'application/json', 'x-admin-token': token };
  let result;
  if (existing) {
    result = await jsonRequest(`${args.server}/api/tools/${encodeURIComponent(meta.id)}`, {
      method: 'PUT',
      headers,
      body: JSON.stringify(payload),
    });
  } else {
    result = await jsonRequest(`${args.server}/api/tools`, {
      method: 'POST',
      headers,
      body: JSON.stringify(payload),
    });
  }
  const tool = result && result.tool;
  console.log(`Pushed "${meta.id}". Server revision is now ${result ? result.revision : '?'}.`);
  if (tool && tool.updatedAt) console.log(`  updatedAt: ${tool.updatedAt}`);
  console.log('The extension downloads the new revision on its next sync (hub open, Refresh tools, or the 5-minute alarm).');
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  if (args.help || !args._.length) {
    usage();
    if (!args._.length) process.exitCode = 1;
    return;
  }
  const command = args._[0];
  if (command === 'list') return cmdList(args);
  if (command === 'pull') return cmdPull(args);
  if (command === 'push') return cmdPush(args);
  usage();
  process.exitCode = 1;
}

main().catch((err) => {
  console.error(`Error: ${(err && err.message) || err}`);
  process.exitCode = 1;
});
