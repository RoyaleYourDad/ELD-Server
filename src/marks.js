// Location Review marks. Each person has one document per portal account, and
// the extension merges it, so its format and rules are fixed.
import { createHash } from 'node:crypto';
import { all, get, run, tx } from './db.js';
import { Oops, need } from './errors.js';
import { tell } from './live.js';
import { addWork, pulse } from './people.js';

const KEEP_DAYS = 9;
const MAX_BYTES = 2 * 1024 * 1024;
const isObject = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);
const isTime = (value) => value === undefined || value === null || (Number.isInteger(value) && value >= 0 && value <= 9999999999999);

const read = (owner, source) => get('SELECT * FROM marks WHERE owner = ? AND source = ?', owner, source);

export function marksOf(owner, source) {
  const row = read(owner, source);
  const revision = row ? row.revision : 0;
  const updatedAt = row ? row.updated_at : null;
  const etag = `"${createHash('sha1').update(`${source}|${owner}|${revision}|${updatedAt || ''}`).digest('hex').slice(0, 24)}"`;
  return { etag, body: { ok: true, source, revision, updatedAt, marks: row ? JSON.parse(row.doc) : {} } };
}

function check(marks) {
  need(isObject(marks), 'marks must be a JSON object.');
  if (JSON.stringify(marks).length > MAX_BYTES) throw new Oops(413, 'marks is too large (2 MB at most).');
  for (const [driver, items] of Object.entries(marks)) {
    need(driver && driver.length <= 256 && driver !== '__meta' && isObject(items), 'marks has a wrong driver entry.');
    for (const [item, mark] of Object.entries(items)) {
      need(item && item.length <= 256, 'marks has a wrong item name.');
      if (item === '__meta') need(isObject(mark) && isTime(mark.at), 'marks has a wrong __meta.');
      else if (typeof mark === 'string') need(['ok', 'alarm'].includes(mark), 'A mark must be "ok" or "alarm".');
      else need(isObject(mark) && ['ok', 'alarm'].includes(mark.s) && isTime(mark.ms) && String(mark.t ?? '').length <= 40, 'marks has a wrong mark.');
    }
  }
}

// Rtelogs keys are the driver's id. ZMS keys are "zms:<company>:<driver>".
function driverOf(key) {
  const [, company, id] = /^zms:(?:([^:]*):)?(.+)$/.exec(key) || [];
  return id ? { uid: id, company: company && company !== '?' ? company : null } : { uid: key, company: null };
}
// There is no ZMS driver list, so a ZMS driver is added when someone works on them.
export function knowZmsDriver({ uid, company = null, first = '', last = '' }) {
  run(`INSERT INTO drivers (uid, company_uid, source, first_name, last_name, active, first_seen) VALUES (?, ?, 'zms', ?, ?, 1, ?)
    ON CONFLICT (uid) DO UPDATE SET company_uid = COALESCE(excluded.company_uid, company_uid), first_name = COALESCE(NULLIF(excluded.first_name, ''), first_name),
    last_name = COALESCE(NULLIF(excluded.last_name, ''), last_name) WHERE source = 'zms'`, uid, company, first, last, Date.now());
}
const word = (value) => String(value ?? '').replace(/[\u0000-\u001f]+/g, ' ').trim().slice(0, 100);
const stateOf = (mark) => (typeof mark === 'string' ? mark : mark.s);

function* items(marks) {
  for (const [driver, group] of Object.entries(marks)) {
    if (isObject(group)) for (const [item, mark] of Object.entries(group)) if (item !== '__meta') yield [driver, item, mark];
  }
}

// Takes out marks on log events that are too old. Browsers keep those longer and
// send them with every save, so they must not come back or count as new work.
function dropExpired(marks) {
  const cutoff = Date.now() - KEEP_DAYS * 864e5;
  let dropped = 0;
  for (const [driver, item, mark] of [...items(marks)]) {
    if (!Number.isFinite(mark?.ms) || mark.ms >= cutoff) continue;
    delete marks[driver][item];
    dropped += 1;
    if (Object.keys(marks[driver]).every((key) => key === '__meta')) delete marks[driver];
  }
  return dropped;
}

// The same marks, whatever order they were sent in. __meta is only a time stamp.
const contentOf = (marks) => JSON.stringify([...items(marks)].map(([driver, item, mark]) => [driver, item, typeof mark === 'string' ? mark : [mark.s, mark.t ?? null, mark.ms ?? null]].map((part) => JSON.stringify(part)).join()).sort());

export function saveMarks(owner, source, { marks, baseRevision, names }) {
  need(marks !== undefined && marks !== null, 'marks is required.');
  check(marks);
  dropExpired(marks);
  const row = read(owner, source);
  const revision = row ? row.revision : 0;
  const base = baseRevision === undefined || baseRevision === null || baseRevision === '' || !Number.isFinite(Number(baseRevision)) ? null : Number(baseRevision);
  if (revision > 0 && base === null) throw new Oops(409, 'baseRevision is required when marks already exist.', { serverRevision: revision });
  if (base !== null && base !== revision) throw new Oops(409, 'Marks changed elsewhere since your last pull.', { serverRevision: revision });

  const before = row ? JSON.parse(row.doc) : {};
  if (row && contentOf(before) === contentOf(marks)) return { ok: true, revision, updatedAt: row.updated_at };
  const added = new Map(); // driver -> [marks, alarms]
  for (const [driver, item, mark] of items(marks)) {
    const old = before[driver]?.[item];
    if (old && stateOf(old) === stateOf(mark)) continue;
    const count = added.get(driver) || [0, 0];
    count[0] += 1;
    if (stateOf(mark) === 'alarm') count[1] += 1;
    added.set(driver, count);
  }
  const updatedAt = new Date().toISOString();
  tx(() => {
    run('INSERT INTO marks VALUES (?, ?, ?, ?, ?) ON CONFLICT DO UPDATE SET revision = excluded.revision, updated_at = excluded.updated_at, doc = excluded.doc', owner, source, revision + 1, updatedAt, JSON.stringify(marks));
    let total = 0;
    if (source === 'zms') {
      for (const key of new Set([...added.keys(), ...Object.keys(isObject(names) ? names : {}).filter((name) => Object.hasOwn(marks, name))])) {
        const [first, last] = Array.isArray(names?.[key]) ? names[key].map(word) : [];
        knowZmsDriver({ ...driverOf(key), first: first || '', last: last || '' });
      }
    }
    for (const [driver, [n, alarms]] of added) {
      addWork({ email: owner, driver: driverOf(driver).uid, kind: 'mark', n, alarms, source });
      total += n;
    }
    pulse(owner, source, total);
  });
  if (added.size) tell('board', { feed: true });
  return { ok: true, revision: revision + 1, updatedAt };
}

export function dropOldMarks() {
  for (const row of all('SELECT * FROM marks')) {
    const marks = JSON.parse(row.doc);
    if (dropExpired(marks)) run('UPDATE marks SET revision = revision + 1, updated_at = ?, doc = ? WHERE owner = ? AND source = ?', new Date().toISOString(), JSON.stringify(marks), row.owner, row.source);
  }
}

// Work history from marks that were saved before this server kept one.
export function workFromMarks(owner, source, marks) {
  const groups = new Map();
  for (const [driver, , mark] of items(marks)) {
    if (!Number.isFinite(mark?.ms)) continue;
    const slot = Math.floor(mark.ms / 600000);
    const key = `${driver}|${slot}`;
    const group = groups.get(key) || { driver, at: mark.ms, n: 0, alarms: 0 };
    group.n += 1;
    if (stateOf(mark) === 'alarm') group.alarms += 1;
    groups.set(key, group);
  }
  for (const { driver, at, n, alarms } of groups.values()) {
    if (source === 'zms') knowZmsDriver(driverOf(driver));
    addWork({ at, email: owner, driver: driverOf(driver).uid, kind: 'mark', n, alarms, source });
    pulse(owner, source, n, at);
  }
}
