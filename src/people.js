import { all, get, run } from './db.js';
import { Oops, need } from './errors.js';
import { undoable } from './log.js';
import { bumpConfig } from './copy.js';
import { tell } from './live.js';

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
export function pulse(email, n = 0, at = Date.now()) {
  run('INSERT INTO pulse VALUES (?, ?, ?) ON CONFLICT DO UPDATE SET n = n + excluded.n', email, Math.floor(at / SLOT_MS), n);
}

export function team({ from, to }) {
  const people = all('SELECT * FROM people ORDER BY name COLLATE NOCASE');
  const sessions = new Map(all('SELECT email, host, updated_at, expired_at FROM portal_sessions').map((s) => [s.email, s]));
  const slots = new Map();
  for (const row of all('SELECT email, slot, n FROM pulse WHERE slot >= ? AND slot < ? ORDER BY slot', Math.floor(from / SLOT_MS), Math.ceil(to / SLOT_MS))) {
    if (!slots.has(row.email)) slots.set(row.email, []);
    slots.get(row.email).push([row.slot * SLOT_MS, row.n]);
  }
  const work = new Map(all(`SELECT email, COUNT(DISTINCT driver_uid) AS drivers, SUM(CASE WHEN kind = 'mark' THEN n ELSE 0 END) AS marks, SUM(kind = 'check') AS checks
    FROM work WHERE at >= ? AND at < ? GROUP BY email`, from, to).map((row) => [row.email, row]));
  const lastSeen = new Map(all('SELECT email, MAX(slot) AS slot FROM pulse GROUP BY email').map((row) => [row.email, (row.slot + 1) * SLOT_MS]));
  const taken = new Map(all("SELECT taken_by, COUNT(*) AS n FROM problems WHERE state = 'open' AND taken_by IS NOT NULL GROUP BY taken_by").map((row) => [row.taken_by, row.n]));
  return people.map((p) => {
    const emails = [...new Set([p.email, p.zms_email].filter(Boolean))];
    const sum = (field) => emails.reduce((total, email) => total + (work.get(email)?.[field] || 0), 0);
    const session = sessions.get(p.email);
    return {
      id: p.id, name: p.name, operatorId: p.operator_id, internalId: p.internal_id, email: p.email, zmsEmail: p.zms_email,
      slots: emails.flatMap((email) => slots.get(email) || []).sort((a, b) => a[0] - b[0]),
      lastSeen: Math.min(Date.now(), Math.max(0, ...emails.map((email) => lastSeen.get(email) || 0))) || null,
      drivers: sum('drivers'), marks: sum('marks'), checks: sum('checks'), taken: taken.get(p.id) || 0,
      portal: session ? { at: session.updated_at, host: session.host, expired: Boolean(session.expired_at) } : null,
    };
  });
}

export function personDays(id, from) {
  const p = get('SELECT * FROM people WHERE id = ?', id);
  if (!p) throw new Oops(404, 'This person was removed.');
  return all(`SELECT w.at, w.kind, w.n, w.alarms, w.driver_uid AS driverUid, d.first_name || ' ' || d.last_name AS driver, c.name AS company
    FROM work w LEFT JOIN drivers d ON d.uid = w.driver_uid LEFT JOIN companies c ON c.uid = d.company_uid
    WHERE w.email IN (?, ?) AND w.at >= ? ORDER BY w.at DESC LIMIT 2000`, p.email || '', p.zms_email || '', from);
}
