#!/usr/bin/env node
/**
 * Frees the server port before `npm start` binds it.
 *
 * Why this exists: `npm start` used to fail with EADDRINUSE whenever a previous
 * instance was still alive (a forgotten terminal, a crashed run, or a stale
 * process after an edit). Restarting meant hunting the PID by hand. This runs
 * as a `prestart` hook, terminates whatever is holding the port, waits for the
 * socket to actually be released, and then lets `start` boot a fresh instance.
 *
 * Safety rules - it will NOT kill just anything on the port:
 *   - only processes whose command line looks like this server (node/server.js)
 *     are terminated
 *   - anything else is reported and left alone, because killing an unrelated
 *     service that happens to share a port is far worse than an EADDRINUSE
 *   - PID 0/PID 4 and the current process are never touched
 *
 * Usage: node scripts/free-port.mjs [port]
 * Exit codes: 0 = port is free (killed, was already free, or nothing to do)
 *             1 = port is still held by something we refused to kill
 */

import { execFile } from 'node:child_process';
import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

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

/**
 * True when something is already listening on the port.
 *
 * Uses a bind attempt rather than a connect attempt. Connecting would make the
 * foreign server actually handle a request (and tear our socket down mid-read,
 * which is what produced an unhandled ECONNRESET here). Binding is passive: it
 * only asks the OS whether the address is available.
 */
function portInUse(port) {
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
      // Match the host the server binds by default (0.0.0.0). A wildcard
      // listener conflicts with this bind, which is exactly what we want.
      srv.listen({ port, host: '0.0.0.0', exclusive: true });
    } catch {
      finish(false);
    }
  });
}

/** PIDs listening on the port. Empty when the port is free. */
async function listeningPids(port) {
  if (IS_WIN) {
    const { stdout } = await run('netstat', ['-ano']);
    const pids = new Set();
    for (const line of stdout.split(/\r?\n/)) {
      // "  TCP    0.0.0.0:8787    0.0.0.0:0    LISTENING    12345"
      // Also matches "[::]:8787" for IPv6-only listeners.
      const m = /^\s*TCP\s+(?:\[[^\]]*\]|[^\s]*):(\d+)\s+\S+\s+LISTENING\s+(\d+)\s*$/i.exec(line);
      if (!m) continue;
      if (Number(m[1]) !== port) continue;
      const pid = Number(m[2]);
      if (pid > 0) pids.add(pid);
    }
    return [...pids];
  }

  // lsof is present on macOS and most Linux images; ss is the fallback.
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

/** Command line of a PID, used to confirm it is really our server. */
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

/** Compare two paths as Windows would: case- and separator-insensitive. */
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

/**
 * Splits a Windows command line into argv using the CommandLineToArgvW rules:
 * whitespace separates arguments outside quotes, `"` toggles quoting, `""`
 * inside a quoted run is a literal quote, and 2n backslashes before a quote
 * become n backslashes (an odd count also emits a literal quote).
 */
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

/** POSIX argv split: whitespace separated, single/double quotes stripped. */
function splitPosixArgv(cmdline) {
  const args = [];
  const re = /"([^"]*)"|'([^']*)'|(\S+)/g;
  let m;
  while ((m = re.exec(cmdline))) args.push(m[1] ?? m[2] ?? m[3]);
  return args;
}

/** True when an argv[0] is a node binary (by basename or by our own execPath). */
function isNodeExecutable(exe) {
  if (!exe) return false;
  const base = (IS_WIN ? path.win32.basename(exe) : path.basename(exe)).toLowerCase();
  if (base === 'node' || base === 'node.exe') return true;
  const self = path.resolve(process.execPath);
  return normalizePath(exe) === normalizePath(self) || normalizePath(path.resolve(exe)) === normalizePath(self);
}

/** True when `arg` resolves to SERVER_ENTRY, absolute or relative to a base dir. */
function resolvesToServerEntry(arg) {
  if (!arg) return false;
  const target = normalizePath(SERVER_ENTRY_RESOLVED);
  const targetReal = normalizePath(realPathOf(SERVER_ENTRY_RESOLVED) || SERVER_ENTRY_RESOLVED);

  const candidates = [];
  if (path.isAbsolute(arg)) {
    candidates.push(arg);
  } else {
    candidates.push(path.resolve(process.cwd(), arg));
    // `npm start` runs with the package dir as cwd; allow that layout even when
    // this helper's own cwd differs from the previous process's cwd.
    candidates.push(path.resolve(path.dirname(SERVER_ENTRY_RESOLVED), arg));
  }

  for (const candidate of candidates) {
    if (normalizePath(candidate) === target) return true;
    const real = realPathOf(candidate);
    if (real && normalizePath(real) === targetReal) return true;
  }
  return false;
}

/**
 * Decides whether a PID is our server. Parses argv properly instead of
 * substring-matching the whole command line: the executable must be node
 * (or our own execPath) AND one of its arguments must resolve to SERVER_ENTRY.
 * This rejects editors that merely have the file open, and accepts relative
 * or quoted script paths from `npm start`.
 */
function looksLikeThisServer(cmdline) {
  if (!cmdline) return false;
  const argv = IS_WIN ? splitWindowsArgv(cmdline) : splitPosixArgv(cmdline);
  if (argv.length < 2) return false;
  if (!isNodeExecutable(argv[0])) return false;
  // Skip node switches; the script argument is the first non-flag argument,
  // but scan all of them so `--` and flags with values cannot hide it.
  return argv.slice(1).some((arg) => !arg.startsWith('-') && resolvesToServerEntry(arg));
}

async function killPid(pid) {
  if (IS_WIN) {
    const res = await run('taskkill', ['/PID', String(pid), '/T', '/F']);
    return res.ok;
  }
  // SIGTERM first so the server can close its handles, then SIGKILL.
  let res = await run('kill', ['-TERM', String(pid)]);
  if (!res.ok) res = await run('kill', ['-KILL', String(pid)]);
  return res.ok;
}

async function main() {
  const inUse = await portInUse(PORT);
  if (!inUse) {
    console.log(`[free-port] :${PORT} already free`);
    return 0;
  }

  const pids = await listeningPids(PORT);
  if (!pids.length) {
    // Something answers but netstat/lsof did not name it. Do not guess.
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

  // Wait for the socket to genuinely close. taskkill returning does not mean
  // the listening socket is gone yet; binding too early is the EADDRINUSE we
  // are here to avoid.
  for (let i = 0; i < 40; i++) {
    if (!(await portInUse(PORT))) {
      if (killed) console.log(`[free-port] :${PORT} released - starting fresh`);
      // The port is free: that is success, even if we refused (and did not
      // kill) an unrelated holder that has since exited on its own.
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
    // Never block startup on the helper itself; the server's own bind error is
    // a clearer signal than a stack trace from a prestart hook.
    console.log(`[free-port] skipped: ${(err && err.message) || err}`);
    process.exit(0);
  });
