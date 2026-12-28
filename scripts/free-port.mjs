#!/usr/bin/env node

import { execFile } from 'node:child_process';
import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
require('../src/core/env').loadEnv();

const HERE = path.dirname(fileURLToPath(import.meta.url));
const SERVER_ENTRY = path.join(HERE, '..', 'server.js');

const PORT = Number(process.argv[2] || process.env.PORT) || 8787;
const IS_WIN = process.platform === 'win32';

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function run(cmd, args) {
  return new Promise((resolve) => {
    execFile(cmd, args, { windowsHide: true, maxBuffer: 4 * 1024 * 1024 }, (err, stdout, stderr) => {
      resolve({ ok: !err, stdout: stdout || '', stderr: stderr || '' });
    });
  });
}

// The server binds "::", which on Windows does not clash with a probe on
// 0.0.0.0, so both addresses are checked.
async function portInUse(port) {
  return (await hostInUse(port, '0.0.0.0')) || (await hostInUse(port, '::'));
}

function hostInUse(port, host) {
  return new Promise((resolve) => {
    const srv = net.createServer();
    let settled = false;
    const finish = (inUse) => {
      if (settled) return;
      settled = true;
      srv.removeAllListeners();
      try {
        srv.close(() => resolve(inUse));
      } catch {
        resolve(inUse);
      }
    };
    srv.once('error', (err) => {
      finish(err && (err.code === 'EADDRINUSE' || err.code === 'EACCES'));
    });
    srv.once('listening', () => finish(false));
    try {
      srv.listen({ port, host, exclusive: true });
    } catch {
      finish(false);
    }
  });
}

async function listeningPids(port) {
  if (IS_WIN) {
    const { stdout } = await run('netstat', ['-ano']);
    const pids = new Set();
    for (const line of stdout.split(/\r?\n/)) {
      const m = /^\s*TCP\s+(?:\[[^\]]*\]|[^\s]*):(\d+)\s+\S+\s+LISTENING\s+(\d+)\s*$/i.exec(line);
      if (!m) continue;
      if (Number(m[1]) !== port) continue;
      const pid = Number(m[2]);
      if (pid > 0) pids.add(pid);
    }
    return [...pids];
  }

  const lsof = await run('lsof', ['-nP', `-iTCP:${port}`, '-sTCP:LISTEN', '-t']);
  if (lsof.ok && lsof.stdout.trim()) {
    return [
      ...new Set(
        lsof.stdout
          .split(/\s+/)
          .map(Number)
          .filter((n) => Number.isFinite(n) && n > 0)
      ),
    ];
  }
  const ss = await run('ss', ['-ltnpH', `sport = :${port}`]);
  const pids = new Set();
  for (const m of ss.stdout.matchAll(/pid=(\d+)/g)) pids.add(Number(m[1]));
  return [...pids];
}

async function commandLineOf(pid) {
  if (IS_WIN) {
    const { stdout } = await run('powershell', [
      '-NoProfile',
      '-NonInteractive',
      '-Command',
      `(Get-CimInstance Win32_Process -Filter "ProcessId=${pid}").CommandLine`,
    ]);
    return stdout.trim();
  }
  const { stdout } = await run('ps', ['-o', 'command=', '-p', String(pid)]);
  return stdout.trim();
}

const SERVER_ENTRY_RESOLVED = path.resolve(SERVER_ENTRY);

function normalizePath(p) {
  return String(p)
    .replace(/^\\\\\?\\/, '')
    .replace(/[\\/]+/g, '\\')
    .replace(/\\+$/, '')
    .toLowerCase();
}

function realPathOf(p) {
  try {
    return fs.realpathSync.native(p);
  } catch {
    return null;
  }
}

function splitWindowsArgv(cmdline) {
  const args = [];
  let i = 0;
  while (i < cmdline.length) {
    while (i < cmdline.length && (cmdline[i] === ' ' || cmdline[i] === '\t')) i++;
    if (i >= cmdline.length) break;

    let arg = '';
    let inQuotes = false;
    while (i < cmdline.length) {
      const ch = cmdline[i];
      if (ch === '\\') {
        let slashes = 0;
        while (i < cmdline.length && cmdline[i] === '\\') {
          slashes++;
          i++;
        }
        if (i < cmdline.length && cmdline[i] === '"') {
          arg += '\\'.repeat(Math.floor(slashes / 2));
          if (slashes % 2 === 1) {
            arg += '"';
            i++;
          }
        } else {
          arg += '\\'.repeat(slashes);
        }
        continue;
      }
      if (ch === '"') {
        if (inQuotes && cmdline[i + 1] === '"') {
          arg += '"';
          i += 2;
          continue;
        }
        inQuotes = !inQuotes;
        i++;
        continue;
      }
      if (!inQuotes && (ch === ' ' || ch === '\t')) break;
      arg += ch;
      i++;
    }
    args.push(arg);
  }
  return args;
}

function splitPosixArgv(cmdline) {
  const args = [];
  const re = /"([^"]*)"|'([^']*)'|(\S+)/g;
  let m;
  while ((m = re.exec(cmdline))) args.push(m[1] ?? m[2] ?? m[3]);
  return args;
}

function isNodeExecutable(exe) {
  if (!exe) return false;
  const base = (IS_WIN ? path.win32.basename(exe) : path.basename(exe)).toLowerCase();
  if (base === 'node' || base === 'node.exe') return true;
  const self = path.resolve(process.execPath);
  return normalizePath(exe) === normalizePath(self) || normalizePath(path.resolve(exe)) === normalizePath(self);
}

function resolvesToServerEntry(arg) {
  if (!arg) return false;
  const target = normalizePath(SERVER_ENTRY_RESOLVED);
  const targetReal = normalizePath(realPathOf(SERVER_ENTRY_RESOLVED) || SERVER_ENTRY_RESOLVED);

  const candidates = [];
  if (path.isAbsolute(arg)) {
    candidates.push(arg);
  } else {
    candidates.push(path.resolve(process.cwd(), arg));
    candidates.push(path.resolve(path.dirname(SERVER_ENTRY_RESOLVED), arg));
  }

  for (const candidate of candidates) {
    if (normalizePath(candidate) === target) return true;
    const real = realPathOf(candidate);
    if (real && normalizePath(real) === targetReal) return true;
  }
  return false;
}

function looksLikeThisServer(cmdline) {
  if (!cmdline) return false;
  const argv = IS_WIN ? splitWindowsArgv(cmdline) : splitPosixArgv(cmdline);
  if (argv.length < 2) return false;
  if (!isNodeExecutable(argv[0])) return false;
  return argv.slice(1).some((arg) => !arg.startsWith('-') && resolvesToServerEntry(arg));
}

async function killPid(pid) {
  if (IS_WIN) {
    const res = await run('taskkill', ['/PID', String(pid), '/T', '/F']);
    return res.ok;
  }
  let res = await run('kill', ['-TERM', String(pid)]);
  if (!res.ok) res = await run('kill', ['-KILL', String(pid)]);
  return res.ok;
}

async function main() {
  if (process.env.NODE_ENV === 'production' && !process.argv.includes('--force')) {
    console.log('[free-port] NODE_ENV=production and no --force - not killing anything');
    return 0;
  }
  const inUse = await portInUse(PORT);
  if (!inUse) {
    console.log(`[free-port] :${PORT} already free`);
    return 0;
  }

  const pids = await listeningPids(PORT);
  if (!pids.length) {
    console.log(`[free-port] :${PORT} is in use but the owner could not be identified`);
    return 1;
  }

  const self = process.pid;
  let killed = 0;
  let refused = 0;

  for (const pid of pids) {
    if (!pid || pid === self || pid === 4) continue;

    const cmdline = await commandLineOf(pid);
    if (!looksLikeThisServer(cmdline)) {
      refused++;
      console.log(
        `[free-port] :${PORT} is held by PID ${pid}, which is not this server - leaving it alone`
      );
      if (cmdline) console.log(`[free-port]   ${cmdline.slice(0, 160)}`);
      continue;
    }

    console.log(`[free-port] stopping previous instance (PID ${pid})`);
    const ok = await killPid(pid);
    if (ok) killed++;
    else console.log(`[free-port] could not stop PID ${pid}`);
  }

  for (let i = 0; i < 40; i++) {
    if (!(await portInUse(PORT))) {
      if (killed) console.log(`[free-port] :${PORT} released - starting fresh`);
      if (refused && !killed) {
        console.log(`[free-port] :${PORT} is free, but a different process had been holding it`);
      }
      return 0;
    }
    await sleep(125);
  }

  console.log(`[free-port] :${PORT} is still in use after stopping ${killed} process(es)`);
  return 1;
}

main()
  .then((code) => process.exit(code))
  .catch((err) => {
    console.log(`[free-port] skipped: ${(err && err.message) || err}`);
    process.exit(0);
  });
