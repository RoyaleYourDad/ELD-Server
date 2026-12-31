// Log checks: what was found, what is still wrong, who fixes it, and notes.
import { COMPANY, all, get, meta, run, setMeta, tx } from './db.js';
import { Oops, need } from './errors.js';
import { checkLog } from './engine.js';
import { note, undoable } from './log.js';
import { tell } from './live.js';
import { APPS, addWork, findByAnyEmail, pulse } from './people.js';
import { knowZmsDriver } from './marks.js';
import { fetchLog, withSignIn } from './portal.js';
import { dropOldSessions } from './pcs.js';

const DAY = 864e5;
const SEVERITIES = ['high', 'medium', 'low'];
const text = (value, max) => String(value ?? '').replace(/[\u0000-\u001f]+/g, ' ').trim().slice(0, max);
const time = (value) => {
  const ms = typeof value === 'number' ? value : Date.parse(value);
  return Number.isFinite(ms) && ms > 0 && ms < 4e12 ? Math.round(ms) : null;
};
export const nameOf = (d) => [d.first_name, d.last_name].filter(Boolean).join(' ') || d.username || (d.source === 'zms' ? `ZMS driver ${d.uid}` : 'Unknown driver');

// ---- Saving a check --------------------------------------------------------------

function cleanCheck(input) {
  const driver = { uid: text(input.driver?.uid, 100), first: text(input.driver?.firstName, 100), last: text(input.driver?.lastName, 100), company: text(input.driver?.company, 100) || null };
  need(driver.uid, 'The check has no driver.');
  const from = time(input.from);
  const to = time(input.to);
  need(from && to && from < to, 'The check has no dates.');
  need(Array.isArray(input.findings) && input.findings.length <= 2000, 'The check has no findings list.');
  const seen = new Map();
  const findings = input.findings.map((f) => {
    need(/^[A-Z]{2,8}-\d{3}$/.test(f?.code) && SEVERITIES.includes(f.severity), 'The check has a wrong finding.');
    const at = time(f.at);
    const base = `${f.code}@${at || text(f.day, 10)}`;
    seen.set(base, (seen.get(base) || 0) + 1);
    return { key: seen.get(base) > 1 ? `${base}#${seen.get(base)}` : base, code: f.code, severity: f.severity, title: text(f.title, 120) || f.code, message: text(f.message, 600), at, day: text(f.day, 10) || null };
  });
  const duty = (Array.isArray(input.duty) ? input.duty.slice(0, 1500) : []).map(([start, end, status]) => [time(start), time(end), text(status, 12)]).filter(([start, end]) => start && end >= start);
  return { driver, from, to, findings, duty, tz: text(input.tz, 60) || null, truck: text(input.truck, 40) || null, source: input.source === 'zms' ? 'zms' : 'rtelogs' };
}

export function saveCheck(input, email = null) {
  const check = cleanCheck(input);
  const { uid, first, last, company } = check.driver;
  const { source } = check;
  const now = Date.now();
  const count = (severity) => check.findings.filter((f) => f.severity === severity).length;
  const before = lastCheck(uid);
  const result = tx(() => {
    if (source === 'zms') knowZmsDriver({ uid, company, first, last });
    else run(`INSERT INTO drivers (uid, source, first_name, last_name, active, first_seen) VALUES (?, ?, ?, ?, 1, ?)
      ON CONFLICT (uid) DO UPDATE SET first_name = COALESCE(NULLIF(first_name, ''), excluded.first_name), last_name = COALESCE(NULLIF(last_name, ''), excluded.last_name)`, uid, source, first, last, now);
    run('INSERT INTO checks (driver_uid, at, email, from_ms, to_ms, tz, high, medium, low, truck, duty) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
      uid, now, email, check.from, check.to, check.tz, count('high'), count('medium'), count('low'), check.truck, JSON.stringify(check.duty));
    const known = new Map(all('SELECT * FROM problems WHERE driver_uid = ?', uid).map((p) => [p.key, p]));
    let added = 0;
    for (const f of check.findings) {
      const old = known.get(f.key);
      if (!old) {
        added += 1;
        run('INSERT INTO problems (driver_uid, key, code, severity, title, message, log_at, day, found_at, seen_at, found_by) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
          uid, f.key, f.code, f.severity, f.title, f.message, f.at, f.day, now, now, email);
      } else {
        // It came back after it was fixed. An ignored problem stays ignored.
        const back = old.state === 'fixed';
        if (back) added += 1;
        run(`UPDATE problems SET severity = ?, title = ?, message = ?, seen_at = ?${back ? ", state = 'open', closed_at = NULL, closed_by = NULL" : ''} WHERE id = ?`, f.severity, f.title, f.message, now, old.id);
      }
    }
    // Checked again and no longer there: fixed.
    const still = new Set(check.findings.map((f) => f.key));
    let fixed = 0;
    for (const p of known.values()) {
      if (p.state !== 'open' || still.has(p.key) || !p.log_at || p.log_at < check.from || p.log_at > check.to + DAY) continue;
      run("UPDATE problems SET state = 'fixed', closed_at = ?, closed_by = ? WHERE id = ?", now, email, p.id);
      fixed += 1;
    }
    run('DELETE FROM checks WHERE driver_uid = ? AND id NOT IN (SELECT id FROM checks WHERE driver_uid = ? ORDER BY at DESC LIMIT 30)', uid, uid);
    if (email) {
      addWork({ email, driver: uid, kind: 'check', alarms: check.findings.length, source });
      pulse(email, source, 1);
    }
    if (fixed) addWork({ email, driver: uid, kind: 'fixed', n: fixed, source });
    const ids = new Map(all('SELECT id, key FROM problems WHERE driver_uid = ?', uid).map((p) => [p.key, p.id]));
    return { found: check.findings.length, added, fixed, ids: check.findings.map((f) => ids.get(f.key)), previous: before ? { at: before.at, by: byName(before.email) } : null };
  });
  tell('board', { feed: true, driver: uid });
  return result;
}

// ---- Problems -----------------------------------------------------------------------

export function changeProblem(id, { state, takenBy }, { email = null, who, quiet = false }) {
  const p = get('SELECT * FROM problems WHERE id = ?', id);
  if (!p) throw new Oops(404, 'This problem is gone.');
  if (state !== undefined) {
    need(['open', 'fixed', 'ignored'].includes(state), 'state must be open, fixed or ignored.');
    run('UPDATE problems SET state = ?, closed_at = ?, closed_by = ? WHERE id = ?', state, state === 'open' ? null : Date.now(), state === 'open' ? null : who, id);
    if (state === 'fixed') addWork({ email, driver: p.driver_uid, kind: 'fixed', source: get('SELECT source FROM drivers WHERE uid = ?', p.driver_uid)?.source || 'rtelogs' });
  }
  if (takenBy !== undefined) {
    need(takenBy === null || get('SELECT 1 FROM people WHERE id = ?', takenBy), 'Pick someone from the team.');
    run('UPDATE problems SET taken_by = ? WHERE id = ?', takenBy, id);
  }
  if (!quiet) tell('board', { driver: p.driver_uid });
}

// A change made in the Review panel goes to the history too.
export function noteProblemChange(id, { state, take }, who) {
  const p = get('SELECT p.title, d.* FROM problems p LEFT JOIN drivers d ON d.uid = p.driver_uid WHERE p.id = ?', id);
  const what = state === 'ignored' ? 'Ignored a problem on' : state === 'fixed' ? 'Fixed a problem on' : state === 'open' ? 'Reopened a problem on' : take === true ? 'Will fix a problem on' : take === false ? 'Gave back a problem on' : null;
  if (what) note(who, what, nameOf(p), p.title);
}

// The same change to many problems at once.
export function changeProblems(ids, { state, personId }, who) {
  need(Array.isArray(ids) && ids.length && ids.length <= 5000 && ids.every(Number.isInteger), 'Pick at least one problem.');
  tx(() => { for (const id of ids) changeProblem(id, { state, takenBy: personId }, { who, quiet: true }); });
  tell('board');
}

export function assignDriver(uid, personId) {
  need(personId === null || get('SELECT 1 FROM people WHERE id = ?', personId), 'Pick someone from the team.');
  run("UPDATE problems SET taken_by = ? WHERE driver_uid = ? AND state = 'open'", personId, uid);
  tell('board', { driver: uid });
}

const problemOut = (p) => ({ id: p.id, code: p.code, severity: p.severity, title: p.title, message: p.message, at: p.log_at, day: p.day, state: p.state, foundAt: p.found_at, foundBy: p.found_by, takenBy: p.taken_by, closedAt: p.closed_at, closedBy: p.closed_by });

// ---- Pages -----------------------------------------------------------------------------

const driverRow = `SELECT d.*, ${COMPANY}, c.tz AS company_tz, c.usdot FROM drivers d LEFT JOIN companies c ON c.uid = d.company_uid`;
const lastCheck = (uid) => get('SELECT * FROM checks WHERE driver_uid = ? ORDER BY at DESC LIMIT 1', uid);
const checkOut = (c) => c && { at: c.at, email: c.email, from: c.from_ms, to: c.to_ms, tz: c.tz, high: c.high, medium: c.medium, low: c.low, truck: c.truck };

export function board() {
  const open = all("SELECT * FROM problems WHERE state = 'open' ORDER BY log_at");
  const byDriver = new Map();
  for (const p of open) {
    if (!byDriver.has(p.driver_uid)) byDriver.set(p.driver_uid, []);
    byDriver.get(p.driver_uid).push(problemOut(p));
  }
  const notes = new Map(all('SELECT driver_uid, COUNT(*) AS n FROM notes GROUP BY driver_uid').map((row) => [row.driver_uid, row.n]));
  const rank = (problems) => problems.reduce((sum, p) => sum + { high: 1000, medium: 10, low: 1 }[p.severity], 0);
  const drivers = [...byDriver].map(([uid, problems]) => {
    const d = get(`${driverRow} WHERE d.uid = ?`, uid);
    const c = lastCheck(uid);
    return { uid, name: nameOf(d), company: d.company, companyUid: d.company_uid, source: d.source, problems, notes: notes.get(uid) || 0, check: checkOut(c), duty: c ? JSON.parse(c.duty) : [] };
  }).sort((a, b) => rank(b.problems) - rank(a.problems));
  return { drivers };
}

export function problemList(state) {
  need(['open', 'fixed', 'ignored'].includes(state), 'state must be open, fixed or ignored.');
  const drivers = new Map(all(`${driverRow} WHERE d.uid IN (SELECT driver_uid FROM problems)`).map((d) => [d.uid, d]));
  return all('SELECT * FROM problems WHERE state = ? ORDER BY log_at DESC LIMIT 5000', state).map((p) => {
    const d = drivers.get(p.driver_uid);
    return { ...problemOut(p), driverUid: p.driver_uid, driver: d ? nameOf(d) : 'Removed driver', source: d?.source || 'rtelogs', company: d?.company || null };
  });
}

// One line per app: what is there, and what was done since a moment.
export function byApp(since) {
  const count = (sql, ...params) => new Map(all(sql, ...params).map((row) => [row.source, row]));
  const drivers = count('SELECT source, COUNT(*) AS n FROM drivers WHERE active = 1 GROUP BY source');
  const work = count(`SELECT source, COUNT(DISTINCT CASE WHEN kind = 'mark' THEN driver_uid END) AS reviewed, SUM(CASE WHEN kind = 'mark' THEN n ELSE 0 END) AS stops, COUNT(DISTINCT NULLIF(email, '')) AS people, MAX(at) AS last
    FROM work WHERE at >= ? GROUP BY source`, since);
  const checked = count('SELECT d.source, COUNT(DISTINCT c.driver_uid) AS n FROM checks c JOIN drivers d ON d.uid = c.driver_uid WHERE c.at >= ? GROUP BY d.source', since);
  const open = count("SELECT d.source, COUNT(*) AS n, COUNT(DISTINCT p.driver_uid) AS drivers FROM problems p JOIN drivers d ON d.uid = p.driver_uid WHERE p.state = 'open' GROUP BY d.source");
  return Object.fromEntries(APPS.map((app) => [app, {
    drivers: drivers.get(app)?.n || 0, reviewed: work.get(app)?.reviewed || 0, stops: work.get(app)?.stops || 0, people: work.get(app)?.people || 0,
    checked: checked.get(app)?.n || 0, problems: open.get(app)?.n || 0, problemDrivers: open.get(app)?.drivers || 0,
  }]));
}

export function summary(since) {
  const one = (sql, ...params) => Object.values(get(sql, ...params))[0] || 0;
  return {
    checked: one('SELECT COUNT(DISTINCT driver_uid) FROM checks WHERE at >= ?', since),
    everChecked: one("SELECT COUNT(DISTINCT c.driver_uid) FROM checks c JOIN drivers d ON d.uid = c.driver_uid WHERE d.active = 1 AND d.source = 'rtelogs'"),
    drivers: one("SELECT COUNT(*) FROM drivers WHERE active = 1 AND source = 'rtelogs'"),
  };
}

// Newest first. Work by one person on one driver within 15 minutes is one line.
export function feed(since, limit = 80, until = Date.now() + 1000) {
  const names = new Map(all('SELECT name, email, zms_email FROM people').flatMap((p) => [[p.email, p.name], [p.zms_email, p.name]]));
  const lines = [];
  const newest = new Map();
  for (const row of all(`SELECT w.*, w.driver_uid AS uid, d.first_name, d.last_name, d.username, p.name AS pc, ${COMPANY} FROM work w LEFT JOIN drivers d ON d.uid = w.driver_uid
    LEFT JOIN companies c ON c.uid = d.company_uid LEFT JOIN pcs p ON p.id = w.pc_id WHERE w.at >= ? AND w.at < ? ORDER BY w.at DESC LIMIT 20000`, since, until)) {
    const key = [row.email, row.source, row.driver_uid, row.kind, row.pc_id].join('|');
    const same = newest.get(key);
    if (same && same.first - row.at < 15 * 60000) {
      same.n = row.kind === 'check' ? same.n : same.n + row.n;
      same.alarms = row.kind === 'check' ? same.alarms : same.alarms + row.alarms;
      same.first = row.at;
      continue;
    }
    if (lines.length >= limit) break;
    lines.push({ pcId: row.pc_id, pc: row.pc, source: row.source, at: row.at, first: row.at, email: row.email, who: names.get(row.email) || row.email || 'Server', driverUid: row.driver_uid, driver: row.first_name === null ? 'a driver no longer on the list' : nameOf(row), company: row.company, kind: row.kind, n: row.n, alarms: row.alarms });
    newest.set(key, lines.at(-1));
  }
  return lines;
}

// ZMS has no list and no login on the server: its work comes only from people.
export const zmsState = () => ({
  people: get('SELECT COUNT(*) AS n FROM people WHERE zms_email IS NOT NULL').n, last: get("SELECT MAX(at) AS at FROM work INDEXED BY work_zms WHERE source = 'zms'").at,
  drivers: get("SELECT COUNT(*) AS n FROM drivers WHERE source = 'zms'").n,
});

export function fleet() {
  const byUid = (sql) => new Map(all(sql).map((row) => [row.uid, row]));
  const checked = byUid('SELECT driver_uid AS uid, MAX(at) AS at FROM checks GROUP BY driver_uid');
  // Asked per driver: grouping the whole work history takes many seconds once it is long.
  const worked = byUid(`SELECT d.uid, w.at, w.email FROM drivers d JOIN work w
    ON w.rowid = (SELECT rowid FROM work INDEXED BY work_driver WHERE driver_uid = d.uid AND kind = 'mark' ORDER BY at DESC LIMIT 1) WHERE d.active = 1`);
  const open = byUid("SELECT driver_uid AS uid, SUM(severity = 'high') AS high, COUNT(*) AS n FROM problems WHERE state = 'open' GROUP BY driver_uid");
  const notes = byUid('SELECT driver_uid AS uid, COUNT(*) AS n FROM notes GROUP BY driver_uid');
  const names = new Map(all('SELECT name, email, zms_email FROM people').flatMap((p) => [[p.email, p.name], [p.zms_email, p.name]]));
  return {
    zms: zmsState(), builtAt: meta('list')?.builtAt || null,
    companies: all('SELECT uid, name, usdot, tz, trucks, cut FROM companies WHERE active = 1 ORDER BY name COLLATE NOCASE'),
    drivers: all('SELECT * FROM drivers WHERE active = 1 ORDER BY first_name COLLATE NOCASE, last_name COLLATE NOCASE').map((d) => ({
      uid: d.uid, name: nameOf(d), company: d.company_uid, source: d.source, publicId: d.public_id, username: d.username, isNew: d.first_seen > (meta('importedAt') || 0) + DAY && Date.now() - d.first_seen < 7 * DAY,
      checked: checked.get(d.uid)?.at || null, reviewed: worked.get(d.uid)?.at || null, reviewer: names.get(worked.get(d.uid)?.email) || null, high: open.get(d.uid)?.high || 0, open: open.get(d.uid)?.n || 0, notes: notes.get(d.uid)?.n || 0,
    })),
  };
}

export const notesOf = (uid) => all('SELECT id, at, by, body FROM notes WHERE driver_uid = ? ORDER BY at DESC', uid);

export function driverPage(uid) {
  const d = get(`${driverRow} WHERE d.uid = ?`, uid);
  if (!d) throw new Oops(404, 'This driver is not on the server.');
  const c = lastCheck(uid);
  return {
    uid, name: nameOf(d), company: d.company, companyUid: d.company_uid, usdot: d.usdot, source: d.source, username: d.username, publicId: d.public_id, active: d.active === 1, tz: c?.tz || d.company_tz,
    check: checkOut(c), duty: c ? JSON.parse(c.duty) : [], checks: all('SELECT * FROM checks WHERE driver_uid = ? ORDER BY at DESC', uid).map(checkOut),
    problems: all('SELECT * FROM problems WHERE driver_uid = ? ORDER BY log_at DESC LIMIT 300', uid).map(problemOut),
    notes: notesOf(uid),
    work: all('SELECT at, email, kind, n, alarms, source FROM work WHERE driver_uid = ? ORDER BY at DESC LIMIT 200', uid),
  };
}

export function addNote(uid, body, by) {
  const clean = String(body ?? '').trim().slice(0, 2000);
  need(clean, 'Write something first.');
  const d = get('SELECT * FROM drivers WHERE uid = ?', uid);
  need(d, 'This driver is not on the server.', 404);
  const { lastInsertRowid } = undoable('notes', by, 'Added a note on', nameOf(d), () => run('INSERT INTO notes (driver_uid, at, by, body) VALUES (?, ?, ?, ?)', uid, Date.now(), by, clean), `"${clean}"`);
  tell('board', { driver: uid });
  return Number(lastInsertRowid);
}
export function removeNote(id, who, onlyBy = null) {
  const row = get('SELECT * FROM notes WHERE id = ?', id);
  if (!row) throw new Oops(404, 'This note was already removed.');
  if (onlyBy !== null && row.by !== onlyBy) throw new Oops(403, 'Only the person who wrote a note can remove it.');
  const d = get('SELECT * FROM drivers WHERE uid = ?', row.driver_uid);
  undoable('notes', who, 'Removed a note on', d ? nameOf(d) : row.driver_uid, () => run('DELETE FROM notes WHERE id = ?', id), `"${row.body}"${row.by === who ? '' : `, written by ${row.by}`}`);
  tell('board', { driver: row.driver_uid });
}

const byName = (email) => (email ? findByAnyEmail(email)?.name || email : 'the server');

// What the Review tool shows for the open driver.
export function driverForTool(uid, email) {
  const c = lastCheck(uid);
  const names = new Map(all('SELECT id, name FROM people').map((p) => [p.id, p.name]));
  const me = findByAnyEmail(email);
  const d = get(`${driverRow} WHERE d.uid = ?`, uid);
  return {
    ok: true, driver: d ? { name: nameOf(d), company: d.company } : null, me: me ? me.id : null, name: me ? me.name : email,
    check: c ? { at: c.at, by: byName(c.email) } : null,
    problems: all('SELECT * FROM problems WHERE driver_uid = ?', uid).map((p) => ({ id: p.id, key: p.key, title: p.title, severity: p.severity, state: p.state, takenBy: p.taken_by, taken: names.get(p.taken_by) || null, closedBy: p.closed_by && byName(p.closed_by) })),
    notes: notesOf(uid),
  };
}

export function workFor(email) {
  const me = findByAnyEmail(email);
  const drivers = board().drivers.map(({ duty, ...d }) => ({ ...d, check: d.check && { at: d.check.at }, mine: Boolean(me) && d.problems.some((p) => p.takenBy === me.id), problems: d.problems.map((p) => ({ id: p.id, severity: p.severity, title: p.title, message: p.message, at: p.at, takenBy: p.takenBy })) }));
  return { ok: true, me: me && { id: me.id, name: me.name }, people: all('SELECT id, name FROM people'), drivers };
}

// ---- Checks the server makes itself ---------------------------------------------------------

export const queue = { waiting: [], total: 0, done: 0, failed: 0, now: null, error: null };
const PAUSE_MS = 700;
let working = false;

const startOfDay = (ms, timeZone) => {
  const parts = Object.fromEntries(new Intl.DateTimeFormat('en-US', { timeZone, hourCycle: 'h23', hour: 'numeric', minute: 'numeric', second: 'numeric' }).formatToParts(ms).map((p) => [p.type, Number(p.value)]));
  return Math.floor(ms / 1000) * 1000 - (parts.hour * 3600 + parts.minute * 60 + parts.second) * 1000;
};

async function checkOne(uid) {
  const d = get(`${driverRow} WHERE d.uid = ?`, uid);
  if (!d || d.source !== 'rtelogs' || !d.company_uid) throw new Oops(400, 'The server can only check drivers on the Rtelogs list.');
  const to = Date.now();
  let from = to - 7 * DAY;
  try {
    from = startOfDay(from, d.company_tz || 'America/New_York');
  } catch {} // an unknown time zone name: start at the same hour instead
  const payload = await withSignIn((token) => fetchLog(token, d, from, to));
  const result = await checkLog(payload, { nowMs: to, endMs: to, laterLogs: null });
  return saveCheck({
    driver: { uid, firstName: d.first_name, lastName: d.last_name }, from, to, tz: result.tz, truck: result.truck, duty: result.duty,
    findings: result.findings.map((f) => ({ ...f, day: f.detail?.day })),
  });
}

export const queueState = () => ({ waiting: queue.waiting.length, total: queue.total, done: queue.done, failed: queue.failed, now: queue.now, error: queue.error });

async function workQueue() {
  if (working) return;
  working = true;
  while (queue.waiting.length) {
    const uid = queue.waiting.shift();
    const d = get('SELECT * FROM drivers WHERE uid = ?', uid);
    queue.now = d ? nameOf(d) : null;
    tell('queue', queueState());
    try {
      await checkOne(uid);
    } catch (err) {
      queue.failed += 1;
      queue.error = err.message;
      if (err.extra?.code === 'no-signin') queue.waiting.length = 0; // the rest would fail the same way
    }
    queue.done += 1;
    if (queue.waiting.length) await new Promise((resolve) => setTimeout(resolve, PAUSE_MS));
  }
  working = false;
  queue.now = null;
  tell('queue', queueState());
}

export function checkDrivers(uids) {
  if (!working) Object.assign(queue, { total: 0, done: 0, failed: 0, error: null });
  const waiting = new Set(queue.waiting);
  const fresh = [...new Set(uids)].filter((uid) => !waiting.has(uid));
  queue.waiting.push(...fresh);
  queue.total += fresh.length;
  workQueue();
  return queueState();
}
export function stopChecks() {
  queue.total -= queue.waiting.length;
  queue.waiting.length = 0;
  tell('queue', queueState());
}
export const allDrivers = (companyUid = null) => all("SELECT uid FROM drivers WHERE active = 1 AND source = 'rtelogs' AND (? IS NULL OR company_uid = ?)", companyUid, companyUid).map((d) => d.uid);

export const autoCheck = () => meta('autoCheck', { on: false, hour: 6 });
export function setAutoCheck({ on, hour }, who) {
  need(typeof on === 'boolean' && Number.isInteger(hour) && hour >= 0 && hour <= 23, 'Pick an hour.');
  setMeta('autoCheck', { ...autoCheck(), on, hour });
  note(who, on ? 'Turned on' : 'Turned off', 'the daily log check', on ? `Every day at ${hour}:00` : '');
}
export function startDailyCheck() {
  setInterval(() => {
    const plan = autoCheck();
    const now = new Date();
    const today = now.toDateString();
    if (!plan.on || plan.last === today || now.getHours() !== plan.hour) return;
    setMeta('autoCheck', { ...plan, last: today });
    checkDrivers(allDrivers());
  }, 60000).unref();
}

export function dropOldWork() {
  const now = Date.now();
  run('DELETE FROM work WHERE at < ?', now - 180 * DAY);
  dropOldSessions(now - 180 * DAY);
  run('DELETE FROM pulse WHERE slot < ?', Math.floor((now - 180 * DAY) / 600000));
  run("DELETE FROM problems WHERE state <> 'open' AND closed_at < ?", now - 180 * DAY);
  run('DELETE FROM log WHERE at < ?', now - 365 * DAY);
}
