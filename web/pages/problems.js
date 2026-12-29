// Every problem found in the logs, one per line, to hand out and close.
import { APPS, RANK, WORD, h, level, number, plural, stamp } from '../ui.js';
import { act, api, draw, link } from '../store.js';
import { choose, exportCsv, firstPage, grid, heading, matches, searchBox } from '../grid.js';
import { checkEveryone } from './overview.js';

let data = null;
const START = { state: 'open', search: '', severity: '', kind: '', company: '', who: '', app: '' };
let filter = { ...START };
const load = async () => { data = await api('GET', `/problems?state=${filter.state}`); };
const reload = async () => { await load(); draw(); };
const set = (key) => async (value) => { filter[key] = value; firstPage('problems'); if (key === 'state') await load(); draw(); };
const nameOf = (id) => data.people.find((p) => p.id === id)?.name || '';

const change = (rows, what, done) => act(() => api('POST', '/problems', { ids: rows.map((p) => p.id), ...what }), done, reload);
const who = (value, label, onpick, first) => h('select', { 'aria-label': label, value: value === null ? '' : String(value), onchange: (event) => { const id = event.target.value; if (id !== 'pick') onpick(id ? Number(id) : null); } },
  first && h('option', { value: 'pick' }, first), h('option', { value: '' }, 'Nobody'), data.people.map((p) => h('option', { key: p.id, value: String(p.id) }, p.name)));
const at = (p) => p.at || (p.day ? Date.parse(`${p.day}T12:00:00`) : null);

const columns = () => [
  { id: 'severity', name: 'Severity', down: true, value: (p) => RANK[p.severity], csv: (p) => WORD[p.severity], cell: (p) => level(p.severity) },
  { id: 'title', name: 'Problem', class: 'wide', value: (p) => p.title, cell: (p) => [h('span', {}, p.title), h('p', { class: 'sub', title: p.message }, p.message)] },
  { id: 'driver', name: 'Driver', class: 'clip', value: (p) => p.driver, cell: (p) => [link(`/driver/${encodeURIComponent(p.driverUid)}`, { class: 'name' }, p.driver), h('p', { class: 'sub' }, p.company || '')] },
  { id: 'app', name: 'App', value: (p) => APPS[p.source] },
  { id: 'at', name: 'Log time', down: true, value: at, csv: (p) => (at(p) ? new Date(at(p)).toLocaleString('en-US') : ''), cell: (p) => (p.day ? new Date(at(p)).toLocaleDateString('en-US', { month: 'short', day: 'numeric' }) : stamp(at(p))) },
  { id: 'who', name: 'Assigned to', value: (p) => nameOf(p.takenBy), cell: (p) => (filter.state === 'open' ? who(p.takenBy, `Assign ${p.title}`, (id) => change([p], { personId: id }, id ? `Assigned to ${nameOf(id)}.` : 'Nobody is assigned now.')) : nameOf(p.takenBy) || h('span', { class: 'soft' }, '–')) },
  { id: 'do', name: '', class: 'do', cell: (p) => (filter.state === 'open' ? [h('button', { type: 'button', onclick: () => change([p], { state: 'fixed' }, 'Marked as fixed.') }, 'Fixed'), h('button', { type: 'button', class: 'plain', title: 'Not a real problem. It stays hidden in later checks.', onclick: () => change([p], { state: 'ignored' }, 'Ignored from now on.') }, 'Ignore')] : h('button', { type: 'button', onclick: () => change([p], { state: 'open' }, 'Opened again.') }, 'Reopen')) },
];

function view() {
  const { problems, summary, queue, people, signIn } = data;
  const list = (key, field) => [['', 'All'], ...[...new Set(problems.map((p) => p[field]).filter(Boolean))].sort((a, b) => a.localeCompare(b)).map((value) => [value, value])];
  const rows = problems.filter((p) => (!filter.severity || p.severity === filter.severity) && (!filter.kind || p.title === filter.kind) && (!filter.company || p.company === filter.company) && (!filter.app || p.source === filter.app)
    && (!filter.who || (filter.who === 'none' ? !p.takenBy : String(p.takenBy) === filter.who)) && matches(filter.search, p.driver, p.company, p.title, p.message));
  const filtered = Object.keys(START).some((key) => key !== 'state' && filter[key]);
  const checkable = summary.drivers;
  return [
    heading('Log problems', `${number(summary.everChecked)} of ${plural(checkable, 'Rtelogs log')} checked, last 8 days of each. ZMS problems come from the Review tool only.`,
      problems.length > 0 && h('button', { type: 'button', onclick: () => exportCsv('log-problems', columns().filter((c) => c.value), rows) }, 'Export'),
      h('button', { type: 'button', class: 'main', disabled: !signIn || queue.now !== null || !checkable, title: signIn ? null : 'Rtelogs is not connected', onclick: () => checkEveryone(checkable) }, queue.now !== null ? 'Check is running' : 'Check all logs')),
    queue.error && queue.now === null && h('p', { class: 'notice' }, `${plural(queue.failed, 'log')} could not be checked: ${queue.error}`),
    h('div', { class: 'toolbar' }, searchBox('Search driver, company or problem', filter.search, set('search')),
      choose('State', filter.state, [['open', 'Open'], ['fixed', 'Fixed'], ['ignored', 'Ignored']], set('state')), choose('Severity', filter.severity, [['', 'All'], ...Object.entries(WORD)], set('severity')), choose('Problem', filter.kind, list('kind', 'title'), set('kind')),
      choose('Company', filter.company, list('company', 'company'), set('company')), choose('App', filter.app, [['', 'Both'], ...Object.entries(APPS)], set('app')), choose('Assigned to', filter.who, [['', 'Anyone'], ['none', 'Nobody'], ...people.map((p) => [p.id, p.name])], set('who')),
      filtered && h('button', { type: 'button', class: 'plain', onclick: () => { filter = { ...START, state: filter.state }; draw(); } }, 'Reset filters')),
    grid({ id: 'problems', columns: columns(), rows, sort: 'severity', down: true, what: ['problem'], none: filtered ? 'No problem matches these filters.' : filter.state !== 'open' ? 'None.' : summary.everChecked ? 'No open problems in the logs that were checked.' : 'No logs have been checked yet. Use "Check all logs", or check one driver from the driver\'s page.',
      bulk: (picked, clear) => (filter.state === 'open' ? [
        who('pick', 'Assign selected', async (id) => { if (await change(picked, { personId: id }, id ? `${plural(picked.length, 'problem')} assigned to ${nameOf(id)}.` : 'Nobody is assigned now.')) clear(); }, 'Assign to…'),
        h('button', { type: 'button', onclick: async () => { if (await change(picked, { state: 'fixed' }, `${plural(picked.length, 'problem')} marked as fixed.`)) clear(); } }, 'Mark as fixed'),
        h('button', { type: 'button', onclick: async () => { if (await change(picked, { state: 'ignored' }, `${plural(picked.length, 'problem')} ignored from now on.`)) clear(); } }, 'Ignore')]
        : h('button', { type: 'button', onclick: async () => { if (await change(picked, { state: 'open' }, `${plural(picked.length, 'problem')} opened again.`)) clear(); } }, 'Reopen')) }),
  ];
}

export const problems = { id: 'problemlist', fill: true, nav: '/problems', topics: ['board', 'team'], title: () => 'Log problems', load, view, fresh: () => !data,
  live(message) { if (message.topic !== 'queue' || !data) return false; data.queue = message; if (message.now === null) reload(); return true; } };
