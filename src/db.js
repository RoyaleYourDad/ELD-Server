// One SQLite file holds everything: data/eld.db.
import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { settings } from './settings.js';

fs.mkdirSync(settings.dataDir, { recursive: true });
export const DB_FILE = path.join(settings.dataDir, 'eld.db');
export const isNew = !fs.existsSync(DB_FILE);
export const db = new DatabaseSync(DB_FILE);
db.exec('PRAGMA journal_mode = WAL; PRAGMA synchronous = NORMAL; PRAGMA foreign_keys = ON; PRAGMA busy_timeout = 5000;');

// Times are milliseconds since 1970 unless a column says otherwise.
const MIGRATIONS = [
  `
  CREATE TABLE meta (key TEXT PRIMARY KEY, value TEXT NOT NULL) WITHOUT ROWID;

  CREATE TABLE people (
    id INTEGER PRIMARY KEY, name TEXT NOT NULL, operator_id TEXT UNIQUE, internal_id TEXT UNIQUE,
    email TEXT UNIQUE, zms_email TEXT UNIQUE, created_at INTEGER NOT NULL
  );
  -- 10-minute slots in which someone was signed in (n = 0) or reviewed (n = marks and checks).
  CREATE TABLE pulse (email TEXT NOT NULL, slot INTEGER NOT NULL, n INTEGER NOT NULL DEFAULT 0, PRIMARY KEY (email, slot)) WITHOUT ROWID;
  CREATE TABLE portal_sessions (
    email TEXT PRIMARY KEY, token TEXT NOT NULL, host TEXT NOT NULL DEFAULT '', updated_at INTEGER NOT NULL,
    checked_at INTEGER NOT NULL, expired_at INTEGER
  ) WITHOUT ROWID;

  CREATE TABLE templates (id TEXT PRIMARY KEY, name TEXT NOT NULL, description TEXT NOT NULL DEFAULT '', body TEXT NOT NULL, enabled INTEGER NOT NULL DEFAULT 1, position INTEGER NOT NULL);
  CREATE TABLE buttons (id TEXT PRIMARY KEY, label TEXT NOT NULL, action TEXT NOT NULL, template_id TEXT REFERENCES templates(id) ON DELETE CASCADE, selector TEXT, enabled INTEGER NOT NULL DEFAULT 1, position INTEGER NOT NULL);

  CREATE TABLE tools (id TEXT PRIMARY KEY, version INTEGER NOT NULL, paused INTEGER NOT NULL DEFAULT 0, position INTEGER NOT NULL, stamp TEXT NOT NULL);
  CREATE TABLE tool_versions (
    tool_id TEXT NOT NULL REFERENCES tools(id) ON DELETE CASCADE DEFERRABLE INITIALLY DEFERRED, version INTEGER NOT NULL, meta TEXT NOT NULL, files BLOB NOT NULL,
    note TEXT NOT NULL DEFAULT '', changed TEXT NOT NULL DEFAULT '[]', at INTEGER NOT NULL, by TEXT NOT NULL, PRIMARY KEY (tool_id, version)
  );

  CREATE TABLE companies (uid TEXT PRIMARY KEY, name TEXT NOT NULL, usdot TEXT, public_id TEXT, tz TEXT, trucks INTEGER, active INTEGER NOT NULL DEFAULT 1, cut INTEGER NOT NULL DEFAULT 0);
  CREATE TABLE drivers (
    uid TEXT PRIMARY KEY, company_uid TEXT, source TEXT NOT NULL DEFAULT 'rtelogs', first_name TEXT NOT NULL DEFAULT '', last_name TEXT NOT NULL DEFAULT '',
    username TEXT, public_id TEXT, active INTEGER NOT NULL DEFAULT 1, first_seen INTEGER NOT NULL
  );
  CREATE INDEX drivers_company ON drivers(company_uid);
  CREATE TABLE list_builds (at INTEGER PRIMARY KEY, ms INTEGER NOT NULL, ok INTEGER NOT NULL, companies INTEGER NOT NULL, drivers INTEGER NOT NULL, skipped INTEGER NOT NULL, changed INTEGER NOT NULL, email TEXT, error TEXT);

  CREATE TABLE marks (owner TEXT NOT NULL, source TEXT NOT NULL, revision INTEGER NOT NULL, updated_at TEXT NOT NULL, doc TEXT NOT NULL, PRIMARY KEY (owner, source)) WITHOUT ROWID;
  -- What people worked on. Kept after the marks themselves expire.
  CREATE TABLE work (at INTEGER NOT NULL, email TEXT NOT NULL, driver_uid TEXT NOT NULL, kind TEXT NOT NULL, n INTEGER NOT NULL, alarms INTEGER NOT NULL DEFAULT 0);
  CREATE INDEX work_at ON work(at);
  CREATE INDEX work_driver ON work(driver_uid, at);

  CREATE TABLE checks (
    id INTEGER PRIMARY KEY, driver_uid TEXT NOT NULL, at INTEGER NOT NULL, email TEXT, from_ms INTEGER NOT NULL, to_ms INTEGER NOT NULL,
    tz TEXT, high INTEGER NOT NULL, medium INTEGER NOT NULL, low INTEGER NOT NULL, truck TEXT, duty TEXT NOT NULL DEFAULT '[]'
  );
  CREATE INDEX checks_driver ON checks(driver_uid, at);
  CREATE TABLE problems (
    id INTEGER PRIMARY KEY, driver_uid TEXT NOT NULL, key TEXT NOT NULL, code TEXT NOT NULL, severity TEXT NOT NULL, title TEXT NOT NULL, message TEXT NOT NULL,
    log_at INTEGER, day TEXT, state TEXT NOT NULL DEFAULT 'open', found_at INTEGER NOT NULL, seen_at INTEGER NOT NULL, found_by TEXT,
    taken_by INTEGER REFERENCES people(id) ON DELETE SET NULL, closed_at INTEGER, closed_by TEXT, UNIQUE (driver_uid, key)
  );
  CREATE INDEX problems_state ON problems(state, driver_uid);
  CREATE TABLE notes (id INTEGER PRIMARY KEY, driver_uid TEXT NOT NULL, at INTEGER NOT NULL, by TEXT NOT NULL, body TEXT NOT NULL);
  CREATE INDEX notes_driver ON notes(driver_uid);

  CREATE TABLE admin_sessions (id TEXT PRIMARY KEY, created_at INTEGER NOT NULL, seen_at INTEGER NOT NULL, ip TEXT, agent TEXT) WITHOUT ROWID;
  -- undo: the rows as they were before the change, so it can be reversed.
  CREATE TABLE log (id INTEGER PRIMARY KEY, at INTEGER NOT NULL, who TEXT NOT NULL, what TEXT NOT NULL, target TEXT NOT NULL DEFAULT '', detail TEXT NOT NULL DEFAULT '', undo TEXT, undone_at INTEGER);
  CREATE INDEX log_at ON log(at);
  `,
  // Rtelogs and ZMS are two apps: what someone did in each is counted on its own.
  `
  ALTER TABLE work ADD COLUMN source TEXT NOT NULL DEFAULT 'rtelogs';
  CREATE TABLE pulse_by_app (email TEXT NOT NULL, source TEXT NOT NULL, slot INTEGER NOT NULL, n INTEGER NOT NULL DEFAULT 0, PRIMARY KEY (email, source, slot)) WITHOUT ROWID;
  INSERT INTO pulse_by_app SELECT email, 'rtelogs', slot, n FROM pulse;
  DROP TABLE pulse;
  ALTER TABLE pulse_by_app RENAME TO pulse;
  `,
  // The office sync. from_office: added by it. in_office: on its list at the last sync.
  // office_skipped: removed here on purpose, so not added again.
  `
  ALTER TABLE people ADD COLUMN from_office INTEGER NOT NULL DEFAULT 0;
  ALTER TABLE people ADD COLUMN in_office INTEGER;
  CREATE TABLE office_skipped (internal_id TEXT PRIMARY KEY, name TEXT NOT NULL) WITHOUT ROWID;
  `,
  // Notes never reuse an ID, so undo cannot hit a newer note. The log gets the text
  // of notes removed before it was recorded, and a line for when each was added.
  `
  CREATE TABLE notes_new (id INTEGER PRIMARY KEY AUTOINCREMENT, driver_uid TEXT NOT NULL, at INTEGER NOT NULL, by TEXT NOT NULL, body TEXT NOT NULL);
  INSERT INTO notes_new SELECT id, driver_uid, at, by, body FROM notes;
  DROP TABLE notes;
  ALTER TABLE notes_new RENAME TO notes;
  CREATE INDEX notes_driver ON notes(driver_uid);
  INSERT INTO sqlite_sequence (name, seq) SELECT 'notes', 1000 WHERE NOT EXISTS (SELECT 1 FROM sqlite_sequence WHERE name = 'notes');
  UPDATE sqlite_sequence SET seq = MAX(seq, 1000) WHERE name = 'notes';
  INSERT INTO log (at, who, what, target, detail) SELECT json_extract(undo, '$.rows[0].before.at'), json_extract(undo, '$.rows[0].before.by'), 'Added a note on', target, '"' || json_extract(undo, '$.rows[0].before.body') || '"'
    FROM log WHERE what = 'Removed a note on' AND json_extract(undo, '$.rows[0].before.body') IS NOT NULL;
  INSERT INTO log (at, who, what, target, detail) SELECT n.at, n.by, 'Added a note on', COALESCE(NULLIF(TRIM(d.first_name || ' ' || d.last_name), ''), n.driver_uid), '"' || n.body || '"'
    FROM notes n LEFT JOIN drivers d ON d.uid = n.driver_uid;
  UPDATE log SET detail = '"' || json_extract(undo, '$.rows[0].before.body') || '"' WHERE what = 'Removed a note on' AND detail = '' AND json_extract(undo, '$.rows[0].before.body') IS NOT NULL;
  `,
  // The PCs the team works on, who was signed in there and when, and what was done there.
  `
  CREATE TABLE pcs (id INTEGER PRIMARY KEY AUTOINCREMENT, key TEXT NOT NULL UNIQUE, name TEXT NOT NULL, system TEXT NOT NULL DEFAULT '', first_seen INTEGER NOT NULL, last_seen INTEGER NOT NULL);
  CREATE TABLE pc_sessions (id INTEGER PRIMARY KEY, pc_id INTEGER NOT NULL REFERENCES pcs(id) ON DELETE CASCADE, email TEXT NOT NULL, source TEXT NOT NULL, since INTEGER NOT NULL, until INTEGER NOT NULL);
  CREATE INDEX pc_sessions_pc ON pc_sessions(pc_id, until);
  CREATE INDEX pc_sessions_until ON pc_sessions(until);
  ALTER TABLE work ADD COLUMN pc_id INTEGER;
  ALTER TABLE log ADD COLUMN pc_id INTEGER;
  ALTER TABLE log ADD COLUMN email TEXT;
  ALTER TABLE log ADD COLUMN source TEXT;
  CREATE INDEX work_pc ON work(pc_id, at) WHERE pc_id IS NOT NULL;
  CREATE INDEX log_pc ON log(pc_id, at) WHERE pc_id IS NOT NULL;
  `,
  // Edited tools that only the test Chrome gets.
  `
  CREATE TABLE tool_tests (tool_id TEXT PRIMARY KEY, meta TEXT NOT NULL, files TEXT NOT NULL, changed TEXT NOT NULL, base INTEGER, stamp TEXT NOT NULL, copy TEXT);
  `,
  // Finding the newest ZMS work does not read the whole history.
  `
  CREATE INDEX work_zms ON work(at) WHERE source = 'zms';
  `,
];

// The PC, person and app the current request came from: { pc, email, source }, so everything it saves can be tied to it.
let pcNow = {};
export const currentPc = () => pcNow;
export function onPc(now, work) {
  pcNow = now;
  try {
    return work();
  } finally {
    pcNow = {};
  }
}

const statements = new Map();
function prepare(sql) {
  let statement = statements.get(sql);
  if (!statement) statements.set(sql, (statement = db.prepare(sql)));
  return statement;
}
export const all = (sql, ...params) => prepare(sql).all(...params);
// ZMS sends no company names, only a number.
export const COMPANY = "COALESCE(c.name, CASE WHEN d.source = 'zms' AND d.company_uid <> '' THEN 'ZMS company ' || d.company_uid END) AS company";
export const get = (sql, ...params) => prepare(sql).get(...params);
export const run = (sql, ...params) => prepare(sql).run(...params);

let depth = 0;
export function tx(work) {
  if (depth) return work();
  db.exec('BEGIN IMMEDIATE');
  depth += 1;
  try {
    const result = work();
    db.exec('COMMIT');
    return result;
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  } finally {
    depth -= 1;
  }
}

export function meta(key, fallback = null) {
  const row = get('SELECT value FROM meta WHERE key = ?', key);
  return row ? JSON.parse(row.value) : fallback;
}
export function setMeta(key, value) {
  run('INSERT INTO meta VALUES (?, ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value', key, JSON.stringify(value));
}

export const LATEST = MIGRATIONS.length;
export function migrate(file) {
  const { user_version: version } = file.prepare('PRAGMA user_version').get();
  for (let next = version; next < LATEST; next += 1) {
    file.exec(`BEGIN; ${MIGRATIONS[next]} PRAGMA user_version = ${next + 1}; COMMIT;`);
  }
}
migrate(db);
