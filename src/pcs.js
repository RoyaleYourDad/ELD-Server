// Which PC the team works on: who was signed in there, from when to when, and
// what they did. A PC is one Chrome profile; its tools send a random ID.
import { all, get, run } from './db.js';
import { Oops, need } from './errors.js';
import { note } from './log.js';
import { tell } from './live.js';
import { nameOf as driverName } from './checks.js';

// The tools report every ten minutes while Chrome is open. A longer silence
// than this means the person left, and the next report starts a new line.
const GAP_MS = 25 * 60000;
export const NOW_MS = 15 * 60000;

function systemOf(agent = '') {
  const os = /Windows/.test(agent) ? 'Windows' : /Mac OS/.test(agent) ? 'Mac' : /CrOS/.test(agent) ? 'Chromebook' : /Linux/.test(agent) ? 'Linux' : '';
  const chrome = /Chrome\/(\d+)/.exec(agent)?.[1];
  return [os, chrome && `Chrome ${chrome}`].filter(Boolean).join(', ');
}

// Notes that this person is on this PC now. Only for proven people.
export function seen(req, email, source) {
  const key = req.get('x-eld-pc') || '';
  if (!/^[0-9a-f]{32}$/.test(key)) return null; // an older copy of the tools
  const now = Date.now();
  let pc = get('SELECT id FROM pcs WHERE key = ?', key);
  if (!pc) {
    const id = Number(run('INSERT INTO pcs (key, name, system, first_seen, last_seen) VALUES (?, ?, ?, ?, ?)', key, '', systemOf(req.get('user-agent')), now, now).lastInsertRowid);
    run('UPDATE pcs SET name = ? WHERE id = ?', `PC ${id}`, id);
    pc = { id };
  } else run('UPDATE pcs SET last_seen = ?, system = ? WHERE id = ?', now, systemOf(req.get('user-agent')), pc.id);
  const last = get('SELECT id, until FROM pc_sessions WHERE pc_id = ? AND email = ? AND source = ? ORDER BY until DESC LIMIT 1', pc.id, email, source);
  if (last && now - last.until <= GAP_MS) run('UPDATE pc_sessions SET until = ? WHERE id = ?', now, last.id);
  else {
    run('INSERT INTO pc_sessions (pc_id, email, source, since, until) VALUES (?, ?, ?, ?, ?)', pc.id, email, source, now, now);
    tell('team');
  }
  return pc.id;
}

export const nameOfPc = (id) => (id ? get('SELECT name FROM pcs WHERE id = ?', id)?.name || null : null);

export function renamePc(id, input, who) {
  const name = String(input ?? '').replace(/\s+/g, ' ').trim().slice(0, 60);
  need(name, 'Enter a name.');
  const pc = get('SELECT name FROM pcs WHERE id = ?', id);
  if (!pc) throw new Oops(404, 'This PC is not on the list.');
  if (get('SELECT 1 FROM pcs WHERE name = ? COLLATE NOCASE AND id <> ?', name, id)) throw new Oops(409, `Another PC is already called ${name}.`);
  if (name === pc.name) return;
  run('UPDATE pcs SET name = ? WHERE id = ?', name, id);
  note(who, 'Renamed a PC', name, `Before: ${pc.name}`);
  tell('team');
}

const people = () => new Map(all('SELECT name, email, zms_email FROM people').flatMap((p) => [[p.zms_email, p.name], [p.email, p.name]]));

// Every stay at a PC that touches this period, with what was done during it.
export function sessions({ from, to, pc = null }) {
  const names = people();
  const during = 'w.pc_id = s.pc_id AND w.email = s.email AND w.source = s.source AND w.at >= s.since AND w.at <= s.until + 2000';
  return all(`SELECT s.id, s.pc_id AS pcId, p.name AS pc, s.email, s.source, s.since, s.until,
      (SELECT COUNT(DISTINCT w.driver_uid) FROM work w WHERE ${during}) AS drivers,
      (SELECT COALESCE(SUM(w.n), 0) FROM work w WHERE ${during} AND w.kind = 'mark') AS stops,
      (SELECT COUNT(*) FROM work w WHERE ${during} AND w.kind = 'check') AS checks,
      (SELECT COALESCE(SUM(w.n), 0) FROM work w WHERE ${during} AND w.kind = 'fixed') AS fixed,
      (SELECT COUNT(*) FROM log w WHERE ${during}) AS changes
    FROM pc_sessions s JOIN pcs p ON p.id = s.pc_id WHERE s.since < ? AND s.until >= ? AND (? IS NULL OR s.pc_id = ?) ORDER BY s.since DESC LIMIT 5000`, to, from, pc, pc)
    .map((s) => ({ ...s, who: names.get(s.email) || s.email }));
}

export function pcList({ from, to }) {
  const stays = sessions({ from, to });
  const latest = new Map();
  const names = people();
  for (const s of all('SELECT pc_id, email, source, until FROM pc_sessions ORDER BY until')) latest.set(s.pc_id, s);
  const now = Date.now();
  const pcs = all('SELECT id, name, system, first_seen AS firstSeen, last_seen AS lastSeen FROM pcs').map((pc) => {
    const own = stays.filter((s) => s.pcId === pc.id);
    const last = latest.get(pc.id);
    const sum = (key) => own.reduce((total, s) => total + s[key], 0);
    return { ...pc, inUse: now - pc.lastSeen < NOW_MS, last: last ? names.get(last.email) || last.email : null, people: [...new Set(own.map((s) => s.who))].sort(), stops: sum('stops'), checks: sum('checks') };
  });
  // For the hour by hour table.
  const work = all('SELECT pc_id AS pcId, email, source, at, kind, n FROM work WHERE pc_id IS NOT NULL AND at >= ? AND at < ? ORDER BY at LIMIT 50000', from, to).map((w) => ({ ...w, who: names.get(w.email) || w.email }));
  return { pcs, sessions: stays, work };
}

export function onePc(id) {
  const pc = get('SELECT id, name, system, first_seen AS firstSeen, last_seen AS lastSeen FROM pcs WHERE id = ?', id);
  if (!pc) throw new Oops(404, 'This PC is not on the list.');
  return pc;
}

// Everything one person did during one stay, oldest first.
export function actionsOf(id) {
  const s = get('SELECT * FROM pc_sessions WHERE id = ?', id);
  if (!s) throw new Oops(404, 'This line is gone.');
  const where = [s.pc_id, s.email, s.source, s.since, s.until + 2000];
  const work = all(`SELECT w.at, w.kind, w.n, w.alarms, w.driver_uid, d.uid, d.first_name, d.last_name, d.username, d.source FROM work w LEFT JOIN drivers d ON d.uid = w.driver_uid
    WHERE w.pc_id = ? AND w.email = ? AND w.source = ? AND w.at >= ? AND w.at <= ? ORDER BY w.at LIMIT 20000`, ...where)
    .map((w) => ({ at: w.at, kind: w.kind, n: w.n, alarms: w.alarms, uid: w.uid, driver: w.uid ? driverName(w) : 'A driver no longer on the list' }));
  const changes = all('SELECT at, what, target, detail FROM log WHERE pc_id = ? AND email = ? AND source = ? AND at >= ? AND at <= ? ORDER BY at LIMIT 5000', ...where)
    .map((l) => ({ at: l.at, kind: 'change', text: `${l.what} ${l.target}${l.detail ? `: ${l.detail}` : ''}` }));
  return [...work, ...changes].sort((x, y) => x.at - y.at);
}

export function dropOldSessions(before) {
  run('DELETE FROM pc_sessions WHERE until < ?', before);
}
