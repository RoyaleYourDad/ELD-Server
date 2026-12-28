// Location Review marks. Each person has one document per portal account, and
// the extension merges it, so its format and rules are fixed.
import { createHash } from 'node:crypto';
import { all, get, run, tx } from './db.js';
import { Oops, need } from './errors.js';
import { tell } from './live.js';
import { pulse } from './people.js';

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

const driverId = (key) => key.replace(/^zms:/, '');
const stateOf = (mark) => (typeof mark === 'string' ? mark : mark.s);

function* items(marks) {
  for (const [driver, group] of Object.entries(marks)) {
    if (isObject(group)) for (const [item, mark] of Object.entries(group)) if (item !== '__meta') yield [driver, item, mark];
  }
}

export function saveMarks(owner, source, { marks, baseRevision }) {
  need(marks !== undefined && marks !== null, 'marks is required.');
  check(marks);
  const row = read(owner, source);
  const revision = row ? row.revision : 0;
  const base = baseRevision === undefined || baseRevision === null || baseRevision === '' || !Number.isFinite(Number(baseRevision)) ? null : Number(baseRevision);
  if (revision > 0 && base === null) throw new Oops(409, 'baseRevision is required when marks already exist.', { serverRevision: revision });
  if (base !== null && base !== revision) throw new Oops(409, 'Marks changed elsewhere since your last pull.', { serverRevision: revision });

  const before = row ? JSON.parse(row.doc) : {};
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
    for (const [driver, [n, alarms]] of added) {
      run("INSERT INTO work VALUES (?, ?, ?, 'mark', ?, ?)", Date.now(), owner, driverId(driver), n, alarms);
      total += n;
    }
    pulse(owner, total);
  });
  if (added.size) tell('board', { feed: true });
  return { ok: true, revision: revision + 1, updatedAt };
}

export function dropOldMarks() {
  const cutoff = Date.now() - KEEP_DAYS * 864e5;
  for (const row of all('SELECT * FROM marks')) {
    const marks = JSON.parse(row.doc);
    let dropped = 0;
    for (const [driver, item, mark] of items(marks)) {
      if (!Number.isFinite(mark?.ms) || mark.ms >= cutoff) continue;
      delete marks[driver][item];
      dropped += 1;
      if (Object.keys(marks[driver]).every((key) => key === '__meta')) delete marks[driver];
    }
    if (dropped) run('UPDATE marks SET revision = revision + 1, updated_at = ?, doc = ? WHERE owner = ? AND source = ?', new Date().toISOString(), JSON.stringify(marks), row.owner, row.source);
  }
}

// Work history from marks that were saved before this server kept one.
export function workFromMarks(owner, marks) {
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
    run("INSERT INTO work VALUES (?, ?, ?, 'mark', ?, ?)", at, owner, driverId(driver), n, alarms);
    pulse(owner, n, at);
  }
}
