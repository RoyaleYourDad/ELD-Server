// Every PC with the extension: who worked there, from when to when. A line opens
// to show what was done, hour by hour.
import { APPS, clock, h, icon, plural, stamp, startOfToday } from '../ui.js';
import { act, api, draw, go, link, route, toast } from '../store.js';
import { PERIODS, choose, exportCsv, grid, heading, matches, searchBox, span, tabs } from '../grid.js';

const HOUR = 36e5;
const SHOWN = 20;
let data = null;
let one = null;
let period = 'today';
let day = new Date().toLocaleDateString('en-CA');
let search = '';
const opened = new Map(); // stay id -> its actions, or null while they load
const longer = new Set(); // PCs whose whole list is shown
const byHour = () => route.parts[0] === 'hours';
const onePage = () => Boolean(route.parts[0]) && !byHour();
const dayStart = (text) => { const [y, m, d] = text.split('-').map(Number); return new Date(y, m - 1, d); };

async function load(parts = route.parts) {
  const [part] = parts;
  if (part === 'hours') {
    const from = dayStart(day);
    data = { ...await api('GET', `/pcs?from=${+from}&to=${+new Date(from.getFullYear(), from.getMonth(), from.getDate() + 1)}`), hours: true };
    return;
  }
  if (part) one = await api('GET', `/pcs/${encodeURIComponent(part)}?${span(period)}`);
  else data = { ...await api('GET', `/pcs?${span(period)}`), hours: false };
  const here = new Set((part ? one : data).sessions.map((s) => s.id));
  await Promise.all([...opened.keys()].map(async (id) => {
    if (!here.has(id)) return opened.delete(id);
    const reply = await api('GET', `/pc-sessions/${id}`).catch(() => null);
    if (reply && opened.has(id)) opened.set(id, reply.actions);
  }));
}
const reload = async () => { await load(); draw(); };

async function toggle(id) {
  if (opened.has(id)) {
    opened.delete(id);
    return draw();
  }
  opened.set(id, null);
  draw();
  try {
    const { actions } = await api('GET', `/pc-sessions/${id}`);
    if (opened.has(id)) opened.set(id, actions);
  } catch (err) {
    opened.delete(id);
    toast(err.message, { bad: true });
  }
  draw();
}

// ---- One person at one PC, from when to when --------------------------------------------

function length(ms) {
  const minutes = Math.round(ms / 60000);
  return minutes < 1 ? 'Under a minute' : minutes < 60 ? `${minutes} min` : `${Math.floor(minutes / 60)} h ${minutes % 60} min`;
}
const isNow = (s) => Date.now() - s.until < 15 * 60000;
const dayName = (time) => (time >= startOfToday() ? '' : `${new Date(time).toLocaleDateString('en-US', { weekday: 'short', month: 'short', day: 'numeric' })}, `);
const sameDay = (a, b) => new Date(a).toDateString() === new Date(b).toDateString();
const times = (s) => `${dayName(s.since)}${clock(s.since)} to ${isNow(s) ? 'now' : `${sameDay(s.since, s.until) ? '' : dayName(s.until) || 'today, '}${clock(s.until)}`}`;
const summary = (s) => [s.stops && plural(s.stops, 'stop'), s.checks && plural(s.checks, 'log checked', 'logs checked'), s.fixed && `${s.fixed} fixed`, s.changes && plural(s.changes, 'other change')].filter(Boolean).join(', ') || 'Signed in only';

const KINDS = [
  ['mark', 'Stops reviewed', (w) => plural(w.n, 'stop') + (w.alarms ? `, ${w.alarms} marked wrong` : '')],
  ['check', 'Logs checked', (w) => (w.alarms ? `${plural(w.alarms, 'problem')} found` : 'no problems')],
  ['fixed', 'Problems fixed', (w) => plural(w.n, 'problem')],
];
// The same driver twice in one hour is one line.
function perDriver(list, kind) {
  const found = new Map();
  for (const a of list) {
    const key = a.uid || a.driver;
    const old = found.get(key);
    if (!old) found.set(key, { ...a });
    else if (kind === 'check') old.alarms = a.alarms; // the newest check counts
    else Object.assign(old, { n: old.n + a.n, alarms: old.alarms + a.alarms });
  }
  return [...found.values()];
}

function work(s) {
  const actions = opened.get(s.id);
  if (!actions) return h('p', { class: 'soft' }, 'Loading…');
  if (!actions.length) return h('p', { class: 'soft' }, 'Signed in, but no reviews, checks, notes or problem changes were saved.');
  const hours = new Map();
  for (const a of actions) {
    const from = new Date(a.at).setMinutes(0, 0, 0);
    if (!hours.has(from)) hours.set(from, []);
    hours.get(from).push(a);
  }
  return [...hours].map(([from, list]) => h('section', { class: 'hour', key: from },
    h('h4', {}, `${sameDay(s.since, s.until) ? '' : dayName(from)}${clock(from)} to ${clock(from + HOUR)}`),
    h('div', {}, KINDS.map(([kind, name, words]) => {
      const own = list.filter((a) => a.kind === kind);
      return own.length > 0 && h('div', { class: 'group', key: kind }, h('h5', {}, name), h('ul', {}, perDriver(own, kind).map((a) => h('li', { key: a.uid || a.driver }, a.uid ? link(`/driver/${encodeURIComponent(a.uid)}`, {}, a.driver) : a.driver, h('span', { class: 'soft' }, `, ${words(a)}`)))));
    }), list.some((a) => a.kind === 'change') && h('div', { class: 'group', key: 'change' }, h('h5', {}, 'Notes and problems'), h('ul', {}, list.filter((a) => a.kind === 'change').map((a, i) => h('li', { key: i }, a.text, h('span', { class: 'soft' }, `, ${clock(a.at)}`))))))));
}

function stays(list, id) {
  const shown = longer.has(id) ? list : list.slice(0, SHOWN);
  return [
    h('ul', { class: 'stays' }, shown.map((s) => { const on = opened.has(s.id); return h('li', { key: s.id },
      h('button', { type: 'button', class: 'stay', 'aria-expanded': String(on), onclick: () => toggle(s.id) }, icon(on ? 'up' : 'down', 16), h('b', {}, s.who), h('span', { class: 'soft' }, APPS[s.source]), h('span', {}, times(s)), h('span', { class: 'soft' }, length(s.until - s.since)), h('span', { class: 'did' }, summary(s))),
      on && h('div', { class: 'did-list' }, work(s))); })),
    list.length > shown.length && h('button', { type: 'button', class: 'plain', onclick: () => { longer.add(id); draw(); } }, `Show ${plural(list.length - shown.length, 'older line')}`),
  ];
}

// ---- Hour by hour: one row per hour, one column per PC ------------------------------

function hourRows() {
  const start = dayStart(day);
  const rows = [];
  for (let i = 0; i < 24; i += 1) {
    const from = +new Date(start.getFullYear(), start.getMonth(), start.getDate(), i);
    const to = from + HOUR;
    const pcs = {};
    for (const s of data.sessions) {
      if (s.since >= to || s.until < from) continue;
      const list = (pcs[s.pcId] ||= []);
      if (list.some((x) => x.email === s.email && x.source === s.source)) continue;
      const own = data.work.filter((w) => w.pcId === s.pcId && w.email === s.email && w.source === s.source && w.at >= from && w.at < to);
      const stops = own.filter((w) => w.kind === 'mark').reduce((sum, w) => sum + w.n, 0);
      const checks = own.filter((w) => w.kind === 'check').length;
      list.push({ email: s.email, who: s.who, source: s.source, did: [stops && plural(stops, 'stop'), checks && plural(checks, 'log checked', 'logs checked')].filter(Boolean).join(', ') || 'signed in' });
    }
    rows.push({ from, name: `${clock(from)} to ${clock(to)}`, pcs });
  }
  const used = rows.map((r) => Object.keys(r.pcs).length > 0);
  return used.includes(true) ? rows.slice(used.indexOf(true), used.lastIndexOf(true) + 1) : [];
}
function hourColumns() {
  const ids = new Set(data.sessions.map((s) => s.pcId));
  const words = (list) => (list || []).map((x) => `${x.who}: ${APPS[x.source]}, ${x.did}`).join('; ');
  return [{ id: 'hour', name: 'Hour', value: (r) => r.from, csv: (r) => r.name, cell: (r) => r.name },
    ...sorted(data.pcs).filter((p) => ids.has(p.id)).map((p) => ({ id: `pc${p.id}`, name: p.name, class: 'edge', plain: true, value: (r) => words(r.pcs[p.id]),
      cell: (r) => (r.pcs[p.id] ? r.pcs[p.id].map((x) => h('div', { key: x.source + x.email }, h('b', {}, x.who), h('span', { class: 'soft' }, ` ${APPS[x.source]}, ${x.did}`))) : h('span', { class: 'soft' }, '–')) }))];
}

// ---- Pages ------------------------------------------------------------------------------

const words = new Intl.Collator('en', { numeric: true, sensitivity: 'base' });
const sorted = (pcs) => [...pcs].sort((a, b) => words.compare(a.name, b.name));
const NONE = 'No PC has reported yet. Each one appears after someone opens Rtelogs there with the extension.';
const text = (time) => new Date(time).toLocaleString('en-US');
const fileColumns = [
  ['PC', (s) => s.pc], ['Person', (s) => s.who], ['App', (s) => APPS[s.source]], ['From', (s) => text(s.since)], ['To', (s) => text(s.until)], ['Minutes', (s) => Math.round((s.until - s.since) / 60000)],
  ['Drivers', (s) => s.drivers], ['Stops', (s) => s.stops], ['Logs checked', (s) => s.checks], ['Problems fixed', (s) => s.fixed], ['Other changes', (s) => s.changes],
].map(([name, value]) => ({ name, value }));
const pickPeriod = () => choose('Period', period, PERIODS, (value) => { period = value; longer.clear(); return reload(); });
const views = () => tabs('View', [['', 'People and times'], ['hours', 'Hour by hour']], byHour() ? 'hours' : '', (id) => go(id ? '/pcs/hours' : '/pcs'));

function hoursPage() {
  const [columns, rows] = [hourColumns(), hourRows()];
  return [
    heading('PCs', 'Who was signed in on each PC in every hour, and what they did.', h('button', { type: 'button', onclick: () => exportCsv(`pcs-by-hour-${day}`, columns, rows) }, 'Export')),
    h('div', { class: 'toolbar' }, views(), h('label', { class: 'choose', key: 'day' }, h('span', {}, 'Day'), h('input', { type: 'date', value: day, max: new Date().toLocaleDateString('en-CA'), onchange: (event) => { if (event.target.value) { day = event.target.value; reload(); } } }))),
    grid({ id: 'pchours', keyOf: (r) => r.from, columns, rows, sort: 'hour', what: null, none: data.pcs.length ? 'Nobody was signed in on this day.' : NONE }),
  ];
}

function listPage() {
  const rows = data.sessions.filter((s) => matches(search, s.pc, s.who));
  const pcs = sorted(data.pcs).filter((p) => matches(search, p.name) || rows.some((s) => s.pcId === p.id));
  return [
    heading('PCs', 'Each Chrome with the extension is one PC. Click a person to see what they did, hour by hour.', h('button', { type: 'button', onclick: () => exportCsv('pc-times', fileColumns, rows) }, 'Export')),
    h('div', { class: 'toolbar' }, views(), pickPeriod(), searchBox('Search PC or person', search, (value) => { search = value; draw(); })),
    !pcs.length && h('div', { class: 'panel none' }, h('p', {}, data.pcs.length ? 'Nothing matches.' : NONE)),
    pcs.map((p) => { const own = rows.filter((s) => s.pcId === p.id); return h('section', { class: 'panel', key: `pc${p.id}` },
      h('div', { class: 'panelhead' }, h('h2', {}, link(`/pcs/${p.id}`, { class: 'name', title: 'Open or rename' }, p.name)), h('span', { class: 'soft' }, p.inUse ? `In use by ${p.last}` : ['Last active ', stamp(p.lastSeen)])),
      own.length ? stays(own, p.id) : h('p', { class: 'soft' }, 'Nobody was signed in during this period.')); }),
  ];
}

function pcPage() {
  const { pc, sessions } = one;
  return [
    h('p', { class: 'crumb' }, link('/pcs', {}, 'PCs'), ' / '),
    heading(pc.name, null, h('button', { type: 'button', onclick: () => exportCsv(`${pc.name}-times`, fileColumns, sessions) }, 'Export')),
    h('dl', { class: 'facts' }, [['System', pc.system], ['First seen', stamp(pc.firstSeen)], ['Last active', stamp(pc.lastSeen)]].filter(([, value]) => value).map(([name, value]) => h('div', { key: name }, h('dt', {}, name), h('dd', {}, value)))),
    h('section', { class: 'panel notes', key: `name${pc.id}` }, h('h2', {}, 'Name'), h('form', { onsubmit: (event) => {
      event.preventDefault();
      act(() => api('PATCH', `/pcs/${pc.id}`, { name: event.target.elements.name.value }), 'Name saved.', reload);
    } }, h('input', { name: 'name', type: 'text', required: true, maxlength: 60, init: pc.name, 'aria-label': 'Name of this PC' }), h('button', {}, 'Save name'))),
    h('div', { class: 'toolbar' }, pickPeriod()),
    h('section', { class: 'panel', key: 'stays' }, h('h2', {}, 'People and times'), sessions.length ? stays(sessions, pc.id) : h('p', { class: 'soft' }, 'Nobody was signed in during this period.')),
  ];
}

export const pcs = {
  id: 'pcs', nav: '/pcs', topics: ['team', 'board', 'server'], load, get fill() { return byHour(); },
  title: () => (onePage() ? one.pc.name : 'PCs'), view: () => (onePage() ? pcPage() : byHour() ? hoursPage() : listPage()),
  fresh: ([part]) => (part && part !== 'hours' ? String(one?.pc.id) !== part : !data || data.hours !== (part === 'hours')),
};
