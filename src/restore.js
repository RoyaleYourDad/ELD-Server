// Puts an uploaded backup in place of today's data, without a restart.
import fs from 'node:fs';
import path from 'node:path';
import { Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { DatabaseSync } from 'node:sqlite';
import { LATEST, all, db, get, meta, migrate, run, setMeta, tx } from './db.js';
import { Oops, need } from './errors.js';
import { note } from './log.js';
import { tell } from './live.js';
import { settings } from './settings.js';
import { queueState } from './checks.js';
import { forgetEngines } from './engine.js';
import { forgetList, progress } from './portal.js';
import * as tools from './tools.js';

// These stay as they are now, so nobody is locked out and a running tool test goes on.
const KEEP_TABLES = ['admin_sessions', 'tool_tests'];
const KEEP_META = ['password', 'backedUpAt', 'testCode', 'testCodeAt', 'testCodeOn'];
const tablesOf = (file) => file.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name").all().map((row) => row.name);
const columnsOf = (file, table) => file.prepare(`PRAGMA table_info("${table}")`).all().map((column) => column.name);
const MAX_BYTES = 4 * 1024 ** 3;
const bad = (why) => new Oops(400, `${why} Nothing was changed.`);

const summary = (file) => {
  const count = (from) => file.prepare(`SELECT COUNT(*) AS n FROM ${from}`).get().n;
  return {
    people: count('people'), drivers: count('drivers WHERE active = 1'), notes: count('notes'), buttons: count('buttons'),
    problems: count("problems WHERE state = 'open'"), tools: count('tools'), lastAt: file.prepare('SELECT MAX((SELECT COALESCE(MAX(at), 0) FROM log), (SELECT COALESCE(MAX(at), 0) FROM work)) AS at').get().at || null,
  };
};

// Checks the file on its own, and brings one from an older version of this server up to date.
function inspect(name) {
  let file;
  try {
    file = new DatabaseSync(name);
    file.exec('PRAGMA trusted_schema = OFF; PRAGMA foreign_keys = ON;');
    const { user_version: version } = file.prepare('PRAGMA user_version').get();
    if (version > LATEST) throw bad('This backup is from a newer version of the server.');
    if (version < 1 || file.prepare("SELECT 1 FROM sqlite_master WHERE type IN ('trigger', 'view')").get()) throw bad('This is not a backup of this server.');
    if (file.prepare('PRAGMA integrity_check').get().integrity_check !== 'ok') throw bad('This backup is damaged.');
    migrate(file);
    const tables = tablesOf(db);
    if (tables.some((table) => columnsOf(db, table).join() !== columnsOf(file, table).join())) throw bad('This is not a backup of this server.');
    if (file.prepare('PRAGMA foreign_key_check').get()) throw bad('This backup is damaged.');
    return summary(file);
  } catch (err) {
    if (err instanceof Oops) throw err;
    throw bad('This backup cannot be read.');
  } finally {
    file?.close();
  }
}

function forgetAll() {
  tools.forgetVersions();
  forgetEngines();
  forgetList();
}

function replaceAll() {
  // Browsers and extensions notice a change by its number, so numbers never go back.
  const before = Object.fromEntries(['config', 'tools', 'list'].map((key) => [key, meta(key)?.revision || 0]));
  const marks = all('SELECT owner, source, revision FROM marks');
  const logins = all('SELECT * FROM portal_sessions');
  tx(() => {
    for (const table of tablesOf(db)) {
      if (KEEP_TABLES.includes(table)) continue;
      const columns = columnsOf(db, table).map((name) => `"${name}"`).join(', ');
      const keep = KEEP_META.map((key) => `'${key}'`).join(', ');
      db.exec(`DELETE FROM main."${table}"${table === 'meta' ? ` WHERE key NOT IN (${keep})` : ''}`);
      db.exec(`INSERT INTO main."${table}" (${columns}) SELECT ${columns} FROM upload."${table}"${table === 'meta' ? ` WHERE key NOT IN (${keep})` : ''}`);
    }
    // A login received after the backup was made is the one that still works.
    for (const s of logins) {
      const old = get('SELECT updated_at FROM portal_sessions WHERE email = ?', s.email);
      if ((old && old.updated_at >= s.updated_at) || !get('SELECT 1 FROM people WHERE email = ?', s.email)) continue;
      run('DELETE FROM portal_sessions WHERE email = ? OR token = ?', s.email, s.token);
      run('INSERT INTO portal_sessions VALUES (?, ?, ?, ?, ?, ?)', s.email, s.token, s.host, s.updated_at, s.checked_at, s.expired_at);
    }
    run('UPDATE marks SET revision = revision + 1');
    for (const m of marks) run('UPDATE marks SET revision = MAX(revision, ?) WHERE owner = ? AND source = ?', m.revision + 1, m.owner, m.source);
    for (const [key, revision] of Object.entries(before)) if (meta(key)) setMeta(key, { ...meta(key), revision: Math.max(revision, meta(key).revision || 0) + 1 });
    setMeta('config', { ...meta('config'), at: Date.now() });
    // If anything in it cannot be used, all of this is taken back.
    forgetAll();
    for (const { value } of all('SELECT value FROM meta')) JSON.parse(value);
    tools.liveTools();
  });
}

// Straight to disk, because a backup can be larger than the memory. Stops early if it is not one.
async function receive(upload, name) {
  let size = 0;
  let start = Buffer.alloc(0);
  const check = () => { if (start.toString('latin1') !== 'SQLite format 3') throw bad('This is not a backup file. Pick a file that ends in .db, downloaded from this page.'); };
  const look = new Transform({
    transform(part, encoding, next) {
      try {
        size += part.length;
        if (size > MAX_BYTES) throw new Oops(413, 'This file is too large. Nothing was changed.');
        if (start.length < 15) {
          start = Buffer.concat([start, part.subarray(0, 15 - start.length)]);
          if (start.length === 15) check();
        }
        next(null, part);
      } catch (err) {
        next(err);
      }
    },
  });
  try {
    // The connection stays open after a refusal, so the reason can be sent.
    await pipeline(upload.iterator({ destroyOnReturn: false }), look, fs.createWriteStream(name));
  } catch (err) {
    upload.resume();
    throw err;
  }
  need(size > 0, 'Pick a backup file.');
  check();
}

let busy = false;
// upload: the request with the file. Without go it only says what is in it.
export async function restore(upload, { go = false, who, backUp }) {
  if (busy) throw new Oops(409, 'Another backup is being uploaded. Try again when it is done.');
  const name = path.join(settings.dataDir, 'uploaded-backup.tmp');
  const clean = () => { for (const end of ['', '-wal', '-shm', '-journal']) fs.rmSync(name + end, { force: true }); };
  busy = true;
  try {
    clean();
    await receive(upload, name);
    const found = inspect(name);
    if (!go) return { found, now: summary(db) };
    if (queueState().now !== null || progress.running) throw new Oops(409, 'The server is checking logs or updating the driver list. Try again when it is done.');
    const saved = backUp();
    db.exec('PRAGMA foreign_keys = OFF');
    try {
      db.prepare('ATTACH DATABASE ? AS upload').run(name);
      try {
        replaceAll();
      } catch (err) {
        console.error('Restoring a backup failed:', err);
        throw bad('This backup cannot be used.');
      } finally {
        forgetAll();
        db.exec('DETACH DATABASE upload');
      }
    } finally {
      db.exec('PRAGMA foreign_keys = ON');
    }
    note(who, 'Restored a backup', '', `The data from before is saved as ${saved}`);
    for (const topic of ['board', 'fleet', 'team', 'copy', 'tools', 'tooltest', 'server']) tell(topic);
    return { found, saved };
  } finally {
    busy = false;
    clean();
  }
}
