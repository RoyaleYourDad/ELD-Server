// Rtelogs: the saved sign-ins, the company and driver list, and logs.
import { createHash } from 'node:crypto';
import { all, get, meta, run, setMeta, tx } from './db.js';
import { Oops, need } from './errors.js';
import { note } from './log.js';
import { settings } from './settings.js';
import { tell } from './live.js';

const TIMEOUT_MS = 20000;
const LIST_MINUTES = [0, 30, 60, 120, 180, 360, 720, 1440]; // 0: only with the button
const RETRY_MS = 10 * 60000;
const PAUSE_MS = 250;
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

class SignInExpired extends Error {}

export async function ask(route, token, companyUid) {
  const headers = { accept: 'application/json', authorization: token };
  if (companyUid) headers.companyuid = companyUid;
  const res = await fetch(settings.portalUrl + route, { headers, signal: AbortSignal.timeout(TIMEOUT_MS) });
  if (res.status === 401 || res.status === 403) throw new SignInExpired('The Rtelogs sign-in expired.');
  if (!res.ok) throw new Error(`Rtelogs answered with error ${res.status}.`);
  return res.json();
}

// ---- Sign-ins --------------------------------------------------------------------

export const session = (email) => get('SELECT * FROM portal_sessions WHERE email = ?', email) || null;
const usable = () => {
  const preferred = meta('portalAccount');
  const rows = all('SELECT * FROM portal_sessions WHERE expired_at IS NULL ORDER BY updated_at DESC');
  return rows.find((row) => row.email === preferred) || rows[0] || null;
};
export const hasSignIn = () => Boolean(usable());

// Runs work with a saved sign-in, and with the next one if Rtelogs refuses it.
export async function withSignIn(work) {
  for (;;) {
    const mine = usable();
    if (!mine) throw new Oops(409, 'Nobody is signed in to Rtelogs. Someone on the team has to open Rtelogs with the extension once.', { code: 'no-signin' });
    try {
      return await work(mine.token, mine.email);
    } catch (err) {
      if (!(err instanceof SignInExpired)) throw err;
      run('UPDATE portal_sessions SET expired_at = ? WHERE email = ? AND token = ?', Date.now(), mine.email, mine.token);
      tell('team');
    }
  }
}

export async function tokenWorks(token) {
  try {
    await ask('/api/dashboards/v3/getcompanies?isActive=true', token);
    return true;
  } catch (err) {
    if (err instanceof SignInExpired || /error 4\d\d/.test(err.message)) return false;
    throw new Oops(502, 'Rtelogs could not be reached to check the sign-in.');
  }
}

// Asks Rtelogs how many companies one saved login can open, and remembers the answer.
export const loginTests = () => meta('loginTests', {});
export async function testLogin(email) {
  const saved = session(email);
  need(saved, 'This person has not signed in to Rtelogs yet.', 404);
  const result = { at: Date.now(), companies: null, error: null };
  try {
    const { companies = [] } = await ask('/api/dashboards/v3/getcompanies?isActive=true', saved.token);
    result.companies = companies.filter((c) => c?.uid).length;
    run('UPDATE portal_sessions SET expired_at = NULL, checked_at = ? WHERE email = ? AND token = ?', result.at, email, saved.token);
  } catch (err) {
    if (err instanceof SignInExpired) {
      result.error = 'Login expired';
      run('UPDATE portal_sessions SET expired_at = COALESCE(expired_at, ?) WHERE email = ? AND token = ?', result.at, email, saved.token);
    } else result.error = /^Rtelogs answered/.test(err.message) ? err.message : 'Rtelogs could not be reached.';
  }
  setMeta('loginTests', { ...loginTests(), [email]: result });
  if (Boolean(session(email)?.expired_at) !== Boolean(saved.expired_at)) tell('team');
  return result;
}

// ---- Company and driver list ---------------------------------------------------------

const trim = (value) => String(value ?? '').trim();

async function driversOf(company, token) {
  const rows = [];
  let total = Infinity;
  for (let page = 1; page <= 10 && rows.length < total; page += 1) {
    const body = await ask(`/api/logs/v3/logslist?date=${encodeURIComponent(new Date().toISOString())}&search=&page=${page}&perPage=999`, token, company.uid);
    if (!body?.data?.length) break;
    rows.push(...body.data);
    total = typeof body.total === 'number' ? body.total : rows.length;
  }
  const drivers = new Map();
  for (const { driver: d } of rows) if (d?.uid) drivers.set(d.uid, [d.uid, trim(d.first_name), trim(d.second_name), trim(d.username), trim(d.publicId)]);
  return { drivers: [...drivers.values()], cut: Number.isFinite(total) && rows.length < total };
}

export const progress = { running: false, phase: 'idle', done: 0, total: 0, drivers: 0, startedAt: null };
let building = null;
let lastTold = 0;
function show(patch) {
  Object.assign(progress, patch);
  if (Date.now() - lastTold < 500 && progress.running) return;
  lastTold = Date.now();
  tell('build', { ...progress });
}

async function build() {
  const started = Date.now();
  show({ running: true, phase: 'companies', done: 0, total: 0, drivers: 0, startedAt: new Date(started).toISOString() });
  let usedEmail = null;
  try {
    const result = await withSignIn(async (token, email) => {
      usedEmail = email;
      const { companies: list = [] } = await ask('/api/dashboards/v3/getcompanies?isActive=true', token);
      const companies = list.filter((c) => c?.uid).map((c) => ({ uid: c.uid, name: trim(c.name), usdot: trim(c.usdot), publicId: trim(c.publicId), tz: c.tz?.value || null, trucks: Number.isFinite(c.activeTrucks) ? c.activeTrucks : null }));
      if (!companies.length) throw new Error('Rtelogs returned no companies.');
      show({ phase: 'drivers', total: companies.length });
      const skipped = [];
      let count = 0;
      for (const [i, company] of companies.entries()) {
        try {
          Object.assign(company, await driversOf(company, token));
          count += company.drivers.length;
        } catch (err) {
          if (err instanceof SignInExpired) throw err;
          skipped.push(company.uid); // its drivers stay as they were
        }
        show({ done: i + 1, drivers: count });
        if (i % 4 === 3) await sleep(PAUSE_MS);
      }
      return { companies, skipped, count };
    });
    const changed = saveList(result.companies);
    run('INSERT INTO list_builds VALUES (?, ?, 1, ?, ?, ?, ?, ?, NULL)', started, Date.now() - started, result.companies.length, result.count, result.skipped.length, changed ? 1 : 0, usedEmail);
    show({ running: false, phase: 'done' });
    tell('fleet');
    return { ok: true, changed };
  } catch (err) {
    // Before anyone has signed in there is nothing to report as a failure.
    if (err.extra?.code !== 'no-signin') run('INSERT INTO list_builds VALUES (?, ?, 0, 0, 0, 0, 0, ?, ?)', started, Date.now() - started, usedEmail, err.message);
    show({ running: false, phase: err.extra?.code === 'no-signin' ? 'no-token' : 'error' });
    return { ok: false, error: err.message };
  }
}
export function buildList() {
  building = building || build().finally(() => { building = null; });
  return building;
}

export function saveList(companies) {
  const before = listForExtensions(true).hash;
  tx(() => {
    run('UPDATE companies SET active = 0');
    for (const c of companies) {
      run(`INSERT INTO companies VALUES (?, ?, ?, ?, ?, ?, 1, ?) ON CONFLICT (uid) DO UPDATE SET name = excluded.name, usdot = excluded.usdot,
        public_id = excluded.public_id, tz = excluded.tz, trucks = excluded.trucks, active = 1, cut = excluded.cut`, c.uid, c.name, c.usdot, c.publicId, c.tz, c.trucks, c.cut ? 1 : 0);
      if (!c.drivers) continue;
      run('UPDATE drivers SET active = 0 WHERE company_uid = ?', c.uid);
      for (const [uid, first, last, username, publicId] of c.drivers) {
        run(`INSERT INTO drivers VALUES (?, ?, 'rtelogs', ?, ?, ?, ?, 1, ?) ON CONFLICT (uid) DO UPDATE SET company_uid = excluded.company_uid,
          first_name = excluded.first_name, last_name = excluded.last_name, username = excluded.username, public_id = excluded.public_id, active = 1`, uid, c.uid, first, last, username, publicId, Date.now());
      }
    }
    setMeta('list', { builtAt: Date.now(), revision: (meta('list')?.revision || 0) });
  });
  const changed = listForExtensions(true).hash !== before;
  if (changed) setMeta('list', { ...meta('list'), revision: meta('list').revision + 1 });
  listCache = null;
  return changed;
}

// What the extensions download. The short names are the fixed format.
let listCache = null;
export const forgetList = () => { listCache = null; };
export function listForExtensions(fresh = false) {
  if (listCache && !fresh) return listCache;
  const info = meta('list');
  const byCompany = new Map();
  for (const d of all("SELECT * FROM drivers WHERE active = 1 AND source = 'rtelogs' ORDER BY rowid")) {
    if (!byCompany.has(d.company_uid)) byCompany.set(d.company_uid, []);
    byCompany.get(d.company_uid).push([d.uid, d.first_name, d.last_name, d.username || '', d.public_id || '', null]);
  }
  const rows = all('SELECT * FROM companies WHERE active = 1').sort((a, b) => a.name.localeCompare(b.name));
  const companies = rows.map((c) => ({ u: c.uid, n: c.name, d: c.usdot || '', p: c.public_id || '', t: c.tz, k: c.trucks, dr: byCompany.get(c.uid) || [], ...(c.cut ? { truncated: true } : {}) }));
  const hash = hashOf(companies);
  listCache = { built: Boolean(info), builtAt: info?.builtAt || 0, revision: info?.revision || 0, hash, companies, cut: rows.filter((c) => c.cut).map((c) => c.uid) };
  return listCache;
}
function hashOf(value) {
  return createHash('sha256').update(JSON.stringify(value)).digest('hex').slice(0, 32);
}

export const listEvery = () => meta('listEvery', 360);
export function setListEvery(minutes, who) {
  need(LIST_MINUTES.includes(minutes), 'Pick how often the list is updated.');
  if (minutes === listEvery()) return;
  setMeta('listEvery', minutes);
  note(who, 'Changed', 'the driver list update', minutes === 0 ? 'Only by hand' : minutes < 60 ? `Every ${minutes} minutes` : minutes === 60 ? 'Every hour' : `Every ${minutes / 60} hours`);
  checkListAge();
}
function checkListAge() {
  const every = listEvery() * 60000;
  const now = Date.now();
  const tried = get('SELECT MAX(at) AS at FROM list_builds').at || 0;
  if (every && now - (meta('list')?.builtAt || 0) >= every && now - tried >= RETRY_MS && hasSignIn()) buildList();
}
export function startListSchedule() {
  checkListAge();
  setInterval(checkListAge, 60000).unref();
}

// ---- Logs ----------------------------------------------------------------------------

export const fetchLog = (token, driver, from, to) =>
  ask(`/api/logs/v2/active-request/${encodeURIComponent(driver.uid)}/${new Date(from).toISOString()}/${new Date(to).toISOString()}`, token, driver.company_uid);
