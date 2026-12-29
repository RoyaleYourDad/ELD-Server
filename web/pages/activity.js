// Who did what: numbers per person, or every action.
import { APPS, clock, h, plural, stamp } from '../ui.js';
import { api, draw, go, link, route } from '../store.js';
import { PERIODS, choose, exportCsv, firstPage, grid, heading, matches, searchBox, span, tabs } from '../grid.js';

let team = null;
let feed = null;
let period = 'today';
let filter = { search: '', app: '', kind: '', who: '' };
const isLog = () => route.parts[0] === 'log';
async function load() {
  if (isLog()) ({ feed } = await api('GET', `/activity?${span(period)}`));
  else ({ people: team } = await api('GET', `/team?${span(period)}`));
}
const set = (key) => (value) => { filter[key] = value; firstPage('log'); draw(); };

const KINDS = { mark: 'Stops reviewed', check: 'Log checked', fixed: 'Problems fixed' };
export const lineText = (w) => (w.kind === 'mark' ? `Reviewed ${plural(w.n, 'stop')}${w.alarms ? `, ${w.alarms} marked wrong` : ''}` : w.kind === 'check' ? `Checked the log, ${w.alarms ? plural(w.alarms, 'problem') : 'no problems'}` : `Fixed ${plural(w.n, 'problem')}`);

// The first and last ten minutes with activity.
const hours = (p) => { const s = p.slots.filter(([, n]) => n > 0); return s.length ? `${clock(s[0][0])} – ${clock(s.at(-1)[0] + 600000)}` : null; };
const people = () => [
  { id: 'name', name: 'Name', value: (p) => p.name, cell: (p) => link(`/team/${p.id}`, { class: 'name' }, p.name) },
  ...Object.entries(APPS).flatMap(([app, group]) => [['drivers', 'Drivers'], ['marks', 'Stops'], ['checks', 'Logs checked']].map(([field, name], i) => ({ id: app + field, group, name, num: true, down: true, class: i ? null : 'edge', value: (p) => p.apps[app][field] || null }))),
  ['today', 'yesterday'].includes(period) && { id: 'hours', name: 'First and last action', group: ' ', class: 'edge', plain: true, value: hours },
  { id: 'seen', name: 'Last active', group: ' ', down: true, class: ['today', 'yesterday'].includes(period) ? null : 'edge', value: (p) => p.lastSeen, csv: (p) => (p.lastSeen ? new Date(p.lastSeen).toLocaleString('en-US') : ''), cell: (p) => stamp(p.lastSeen) },
];
const lines = [
  { id: 'at', name: 'Time', down: true, value: (w) => w.at, csv: (w) => new Date(w.at).toLocaleString('en-US'), cell: (w) => stamp(w.at) }, { id: 'who', name: 'Person', value: (w) => w.who }, { id: 'app', name: 'App', value: (w) => APPS[w.source] },
  { id: 'pc', name: 'PC', value: (w) => w.pc, cell: (w) => (w.pcId ? link(`/pcs/${w.pcId}`, { class: 'name second' }, w.pc) : h('span', { class: 'soft' }, '–')) },
  { id: 'driver', name: 'Driver', value: (w) => w.driver, cell: (w) => link(`/driver/${encodeURIComponent(w.driverUid)}`, { class: 'name' }, w.driver) }, { id: 'company', name: 'Company', class: 'clip', value: (w) => w.company }, { id: 'what', name: 'Action', value: lineText },
];

function view() {
  const log = isLog();
  const rows = log ? feed.filter((w) => (!filter.app || w.source === filter.app) && (!filter.kind || w.kind === filter.kind) && (!filter.who || w.who === filter.who) && matches(filter.search, w.who, w.driver, w.company)) : team;
  return [
    heading('Activity', log ? 'Every action. Work by one person on one driver within 15 minutes is one line.' : 'Work per person. Rtelogs and ZMS are counted separately.', h('button', { type: 'button', onclick: () => exportCsv(log ? 'activity-log' : 'activity-by-person', log ? lines : people(), rows) }, 'Export')),
    h('div', { class: 'toolbar' }, tabs('View', [['', 'By person'], ['log', 'All actions']], log ? 'log' : '', (id) => go(id ? '/activity/log' : '/activity')), choose('Period', period, PERIODS, async (value) => { period = value; firstPage('log'); await load(); draw(); }),
      log && [searchBox('Search person, driver or company', filter.search, set('search')), choose('Person', filter.who, [['', 'All'], ...[...new Set(feed.map((w) => w.who))].sort().map((name) => [name, name])], set('who')), choose('App', filter.app, [['', 'Both'], ...Object.entries(APPS)], set('app')), choose('Action', filter.kind, [['', 'All'], ...Object.entries(KINDS)], set('kind'))]),
    log ? grid({ id: 'log', keyOf: (w) => `${w.at}${w.email}${w.driverUid}${w.kind}${w.pcId}`, columns: lines, rows, sort: 'at', down: true, what: ['action'], none: feed.length ? 'Nothing matches these filters.' : 'Nothing happened in this period.' })
      : grid({ id: 'people', columns: people(), rows, sort: 'seen', down: true, size: 100, what: ['person', 'people'] }),
  ];
}
export const activity = { id: 'activity', fill: true, nav: '/activity', topics: ['board', 'team'], title: () => 'Activity', load, view, fresh: () => !(isLog() ? feed : team) };
