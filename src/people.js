import { COMPANY, all, currentPc, get, run } from './db.js';
import { Oops, need } from './errors.js';
import { undoable } from './log.js';
import { bumpConfig } from './copy.js';
import { tell } from './live.js';
import { skipInOffice } from './office.js';

const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;
export const isEmail = (value) => typeof value === 'string' && value.length <= 254 && EMAIL.test(value);

const FIELDS = { operatorId: 'operator ID', internalId: 'internal ID', email: 'Rtelogs email', zmsEmail: 'ZMS email' };
const COLUMNS = { operatorId: 'operator_id', internalId: 'internal_id', email: 'email', zmsEmail: 'zms_email' };

function clean(input) {
  const text = (value, max) => String(value ?? '').trim().slice(0, max);
  const person = {
    name: text(input.name, 200),
    operatorId: text(input.operatorId, 64) || null,
    internalId: text(input.internalId, 64) || null,
    email: text(input.email, 254).toLowerCase() || null,
    zmsEmail: text(input.zmsEmail, 254).toLowerCase() || null,
  };
  need(person.name, 'Enter a name.');
  for (const field of ['email', 'zmsEmail']) need(!person[field] || EMAIL.test(person[field]), `${person[field]} is not a valid email.`);
  return person;
}

function checkFree(person, id = 0) {
  for (const [field, column] of Object.entries(COLUMNS)) {
    if (!person[field]) continue;
    const other = get(`SELECT name FROM people WHERE ${column} = ? AND id <> ?`, person[field], id);
    if (other) throw new Oops(409, `${other.name} already has the ${FIELDS[field]} ${person[field]}.`, { field });
  }
}

const insert = (p) => run('INSERT INTO people (name, operator_id, internal_id, email, zms_email, created_at) VALUES (?, ?, ?, ?, ?, ?)',
  p.name, p.operatorId, p.internalId, p.email, p.zmsEmail, Date.now()).lastInsertRowid;

function done() {
  bumpConfig();
  tell('team');
}

export function addPerson(input, who) {
  const person = clean(input);
  checkFree(person);
  const id = undoable('people', who, 'Added', person.name, () => insert(person));
  done();
  return Number(id);
}

export function changePerson(id, input, who) {
  const now = get('SELECT * FROM people WHERE id = ?', id);
  if (!now) throw new Oops(404, 'This person was removed.');
  const person = clean({ name: now.name, operatorId: now.operator_id, internalId: now.internal_id, email: now.email, zmsEmail: now.zms_email, ...input });
  checkFree(person, id);
  const detail = Object.entries({ name: 'name', ...COLUMNS }).filter(([field, column]) => person[field] !== now[column])
    .map(([field, column]) => `${FIELDS[field] || 'name'}: ${now[column] || 'none'} → ${person[field] || 'none'}`).join(', ');
  undoable('people', who, 'Changed', person.name, () => run('UPDATE people SET name = ?, operator_id = ?, internal_id = ?, email = ?, zms_email = ? WHERE id = ?',
    person.name, person.operatorId, person.internalId, person.email, person.zmsEmail, id), detail);
  done();
}

export function removePerson(id, who) {
  const person = get('SELECT * FROM people WHERE id = ?', id);
  if (!person) throw new Oops(404, 'This person was already removed.');
  undoable('people', who, 'Removed', person.name, () => run('DELETE FROM people WHERE id = ?', id));
  skipInOffice(person);
  if (person.email) run('DELETE FROM portal_sessions WHERE email = ?', person.email);
  done();
}

// Rows pasted from a spreadsheet. Nothing is saved unless every row is good.
export function addMany(rows, who) {
  need(Array.isArray(rows) && rows.length, 'There are no rows to add.');
  need(rows.length <= 500, 'Add at most 500 people at once.');
  undoable('people', who, 'Added', `${rows.length} people`, () => rows.forEach((row, i) => {
    try {
      const person = clean(row);
      checkFree(person);
      insert(person);
    } catch (err) {
      throw err instanceof Oops ? new Oops(err.status, `Row ${i + 1}: ${err.message}`) : err;
    }
  }));
  done();
}

export const findByEmail = (email, source = 'rtelogs') => get(`SELECT * FROM people WHERE ${source === 'zms' ? 'zms_email' : 'email'} = ?`, String(email || '').toLowerCase());
export const findByAnyEmail = (email) => findByEmail(email) || findByEmail(email, 'zms');

// ---- Who is working ---------------------------------------------------------

export const SLOT_MS = 600000;
export const APPS = ['rtelogs', 'zms'];
export function pulse(email, source, n = 0, at = Date.now()) {
  run('INSERT INTO pulse VALUES (?, ?, ?, ?) ON CONFLICT DO UPDATE SET n = n + excluded.n', email, source, Math.floor(at / SLOT_MS), n);
}
export function addWork({ at = Date.now(), email, driver, kind, n = 1, alarms = 0, source }) {
  run('INSERT INTO work (at, email, driver_uid, kind, n, alarms, source, pc_id) VALUES (?, ?, ?, ?, ?, ?, ?, ?)', at, email || '', driver, kind, n, alarms, source, currentPc().pc ?? null);
}
const keyOf = (email, source) => `${source}|${email}`;

export function team({ from, to }) {
  const people = all('SELECT * FROM people ORDER BY name COLLATE NOCASE');
  const sessions = new Map(all('SELECT email, host, updated_at, expired_at FROM portal_sessions').map((s) => [s.email, s]));
  const slots = new Map();
  for (const row of all('SELECT email, source, slot, n FROM pulse WHERE slot >= ? AND slot < ? ORDER BY slot', Math.floor(from / SLOT_MS), Math.ceil(to / SLOT_MS))) {
    const key = keyOf(row.email, row.source);
    if (!slots.has(key)) slots.set(key, []);
    slots.get(key).push([row.slot * SLOT_MS, row.n]);
  }
  const work = new Map(all(`SELECT email, source, COUNT(DISTINCT driver_uid) AS drivers, SUM(CASE WHEN kind = 'mark' THEN n ELSE 0 END) AS marks, SUM(kind = 'check') AS checks
    FROM work WHERE at >= ? AND at < ? GROUP BY email, source`, from, to).map((row) => [keyOf(row.email, row.source), row]));
  const lastSeen = new Map(all('SELECT email, source, MAX(slot) AS slot FROM pulse GROUP BY email, source').map((row) => [keyOf(row.email, row.source), (row.slot + 1) * SLOT_MS]));
  const taken = new Map(all("SELECT taken_by, COUNT(*) AS n FROM problems WHERE state = 'open' AND taken_by IS NOT NULL GROUP BY taken_by").map((row) => [row.taken_by, row.n]));
  return people.map((p) => {
    const keys = { rtelogs: keyOf(p.email, 'rtelogs'), zms: keyOf(p.zms_email, 'zms') };
    const seen = (key) => (lastSeen.has(key) ? Math.min(Date.now(), lastSeen.get(key)) : null);
    const apps = Object.fromEntries(APPS.map((app) => {
      const { drivers = 0, marks = 0, checks = 0 } = work.get(keys[app]) || {};
      return [app, { drivers, marks, checks, lastSeen: seen(keys[app]) }];
    }));
    const sum = (field) => APPS.reduce((total, app) => total + apps[app][field], 0);
    const session = sessions.get(p.email);
    return {
      id: p.id, name: p.name, operatorId: p.operator_id, internalId: p.internal_id, email: p.email, zmsEmail: p.zms_email,
      isNew: p.from_office === 1 && !p.email && !p.zms_email, inOffice: p.in_office === null ? null : p.in_office === 1,
      apps, slots: APPS.flatMap((app) => slots.get(keys[app]) || []).sort((a, b) => a[0] - b[0]),
      lastSeen: Math.max(apps.rtelogs.lastSeen, apps.zms.lastSeen) || null,
      drivers: sum('drivers'), marks: sum('marks'), checks: sum('checks'), taken: taken.get(p.id) || 0,
      portal: session ? { at: session.updated_at, host: session.host, expired: Boolean(session.expired_at) } : null,
    };
  });
}

export function personDays(id, from) {
  const p = get('SELECT * FROM people WHERE id = ?', id);
  if (!p) throw new Oops(404, 'This person was removed.');
  return all(`SELECT w.at, w.kind, w.n, w.alarms, w.source, w.driver_uid AS driverUid, TRIM(d.first_name || ' ' || d.last_name) AS driver, ${COMPANY}
    FROM work w LEFT JOIN drivers d ON d.uid = w.driver_uid LEFT JOIN companies c ON c.uid = d.company_uid
    WHERE ((w.source = 'rtelogs' AND w.email = ?) OR (w.source = 'zms' AND w.email = ?)) AND w.at >= ? ORDER BY w.at DESC LIMIT 2000`, p.email || '', p.zms_email || '', from);
}
