// The office site: its employees are added to the team by themselves.
// Only reads there. Here it only adds people and fills in missing IDs, so what
// was typed on the Team page is never overwritten and nobody is removed.
import { all, get, meta, run, setMeta, tx } from './db.js';
import { Oops, need } from './errors.js';
import { bumpConfig } from './copy.js';
import { tell } from './live.js';
import { note } from './log.js';

const EVERY_MS = 30 * 60000;
const TIMEOUT_MS = 20000;
const PAGE = 100;
const saved = () => meta('office') || {};
const save = (patch) => setMeta('office', { ...saved(), ...patch });

// ---- The connection ---------------------------------------------------------------

// Never includes the key itself.
export function officeState() {
  const { url = '', key, last = null, error = null, blocked = false, differs = [] } = saved();
  return {
    url, connected: Boolean(key), running: Boolean(running), last, error, blocked, differs,
    skipped: get('SELECT COUNT(*) AS n FROM office_skipped').n,
    waiting: get('SELECT COUNT(*) AS n FROM people WHERE from_office = 1 AND email IS NULL AND zms_email IS NULL').n,
  };
}

export async function connectOffice({ url, key }, who) {
  let address;
  try {
    address = new URL(String(url || '').trim());
  } catch {
    throw new Oops(400, 'Enter the address of the office site, starting with https://');
  }
  // The key must not travel unprotected.
  need(address.protocol === 'https:' || ['localhost', '127.0.0.1'].includes(address.hostname), 'The address has to start with https://');
  const clean = String(key || '').trim().replace(/^Bearer\s+/i, '');
  need(/^[\x21-\x7e]{16,4000}$/.test(clean), 'Enter the API key.');
  let people;
  try {
    people = await employees(address.origin, clean);
  } catch (err) {
    throw err instanceof Oops ? err : new Oops(502, err.message);
  }
  if (running) await running.catch(() => {});
  setMeta('office', { url: address.origin, key: clean });
  note(who, 'Connected', 'the office site', address.origin);
  return apply(people);
}

export function disconnectOffice(who) {
  setMeta('office', { url: saved().url });
  note(who, 'Disconnected', 'the office site');
  tell('team');
}

// ---- Reading the employees ----------------------------------------------------------

const text = (value, max) => String(value ?? '').replace(/\s+/g, ' ').trim().slice(0, max);

async function ask(origin, key, query) {
  let res;
  try {
    res = await fetch(`${origin}/api/employees?${new URLSearchParams(query)}`, { headers: { accept: 'application/json', authorization: `Bearer ${key}` }, redirect: 'error', signal: AbortSignal.timeout(TIMEOUT_MS) });
  } catch {
    throw new Error('The office site could not be reached.');
  }
  if (res.status === 401) throw new Oops(400, 'The office site did not accept the key. It is wrong or it expired.', { blocked: true });
  if (res.status === 403) throw new Oops(400, 'This key may not see the employees. It needs the right to view employees on the office site.', { blocked: true });
  if (!res.ok) throw new Error(`The office site answered with error ${res.status}.`);
  const body = await res.json().catch(() => null);
  const rows = Array.isArray(body) ? body : body?.items || body?.employees;
  if (!Array.isArray(rows)) throw new Error('The office site sent something else than a list of employees.');
  return { rows, total: Number(body.total) || rows.length };
}

async function employees(origin, key) {
  const found = new Map();
  let total = Infinity;
  let unusable = 0; // without a name or an ID
  for (let page = 1; page <= 50 && found.size < total; page += 1) {
    const reply = await ask(origin, key, { page, limit: PAGE, type: 'employee' });
    const before = found.size;
    for (const e of reply.rows) {
      const id = text(e?.id, 64);
      const name = text([e?.first, e?.last].filter(Boolean).join(' '), 200);
      if (id && name) found.set(id, { id, name, number: text(e.eid || e.employee_id, 64) || null });
      else unusable += 1;
    }
    total = reply.total - unusable;
    if (found.size === before) break;
  }
  if (!found.size) throw new Error('The office site sent no employees. Nothing was changed.');
  if (found.size < total) throw new Error(`The office site sent only ${found.size} of ${total} employees. Nothing was changed.`);
  return [...found.values()];
}

// ---- Into the team --------------------------------------------------------------------

const sameName = (a, b) => { const key = (name) => name.toLowerCase().split(/\s+/).sort().join(' '); return key(a) === key(b); };

function apply(list) {
  const added = [];
  const filled = [];
  const differs = [];
  tx(() => {
    const skipped = new Set(all('SELECT internal_id FROM office_skipped').map((row) => row.internal_id));
    run('UPDATE people SET in_office = 0');
    for (const e of list) {
      const holder = e.number && get('SELECT * FROM people WHERE operator_id = ?', e.number);
      let person = get('SELECT * FROM people WHERE internal_id = ?', e.id);
      // Someone added by hand before: the same number or the same name, and no internal ID yet.
      if (!person && holder && !holder.internal_id) person = holder;
      if (!person) {
        const alike = all('SELECT * FROM people WHERE internal_id IS NULL').filter((p) => sameName(p.name, e.name) && (!p.operator_id || p.operator_id === e.number));
        if (alike.length === 1) [person] = alike;
      }
      const taken = holder && holder.id !== person?.id;
      if (taken) differs.push(`${e.name} has operator ID ${e.number} in the office, but here it belongs to ${holder.name}.`);
      if (person) {
        const number = person.operator_id || (taken ? null : e.number);
        if (number !== person.operator_id || !person.internal_id) filled.push(person.name);
        run('UPDATE people SET operator_id = ?, internal_id = ?, in_office = 1 WHERE id = ?', number, e.id, person.id);
        if (e.number && person.operator_id && person.operator_id !== e.number && !taken) differs.push(`${person.name} has operator ID ${person.operator_id} here and ${e.number} in the office.`);
      } else if (!skipped.has(e.id)) {
        run('INSERT INTO people (name, operator_id, internal_id, created_at, from_office, in_office) VALUES (?, ?, ?, ?, 1, 1)', e.name, taken ? null : e.number, e.id, Date.now());
        added.push(e.name);
      }
    }
    save({ last: { at: Date.now(), found: list.length, added: added.length, filled: filled.length }, error: null, blocked: false, differs });
    if (added.length) note('Office sync', 'Added from the office', added.length === 1 ? added[0] : `${added.length} people`, added.length === 1 ? '' : added.join(', '));
    if (filled.length) note('Office sync', 'Filled in missing IDs', filled.length === 1 ? filled[0] : `${filled.length} people`, filled.length === 1 ? '' : filled.join(', '));
  });
  if (added.length || filled.length) bumpConfig();
  tell('team');
  return { found: list.length, added: added.length, filled: filled.length };
}

let running = null;
async function sync() {
  const { url, key } = saved();
  if (!key) throw new Oops(409, 'The office site is not connected. Connect it in Settings.');
  try {
    const list = await employees(url, key);
    if (saved().key !== key) throw new Error('The connection was changed during the sync.');
    return apply(list);
  } catch (err) {
    // A refused key is not tried again until someone enters a new one.
    if (saved().key === key) save({ error: { at: Date.now(), text: err.message }, blocked: Boolean(err.extra?.blocked) });
    tell('team');
    throw err instanceof Oops ? err : new Oops(502, err.message);
  }
}
export function syncOffice() {
  running = running || sync().finally(() => { running = null; });
  return running;
}

// Removed here on purpose: the next sync must not bring the person back.
export function skipInOffice(person) {
  if (person.internal_id && person.in_office) run('INSERT OR IGNORE INTO office_skipped VALUES (?, ?)', person.internal_id, person.name);
}
export function forgetSkipped(who) {
  run('DELETE FROM office_skipped');
  note(who, 'Allowed again', 'the people removed from the team', 'The office sync may add them.');
}

export function startOfficeSchedule() {
  const tick = () => {
    const { key, blocked, last, error } = saved();
    if (key && !blocked && Date.now() - Math.max(last?.at || 0, error?.at || 0) >= EVERY_MS) syncOffice().catch(() => {});
  };
  tick();
  setInterval(tick, 60000).unref();
}
