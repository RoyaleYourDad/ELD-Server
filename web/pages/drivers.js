// Every driver of both apps, and every company.
import { APPS, ago, h, number, plural, stamp } from '../ui.js';
import { act, api, draw, link, route } from '../store.js';
import { choose, exportCsv, firstPage, grid, heading, matches, searchBox } from '../grid.js';
import { checkEveryone } from './overview.js';

let data = null;
let filter = { search: '', app: '', show: '' };
let companySearch = '';
const WEEK = 7 * 864e5;
const SHOW = {
  '': ['All', () => true], bad: ['With open problems', (d) => d.open > 0], unchecked: ['Log not checked', (d) => !d.checked], old: ['Not reviewed for 7 days', (d) => !d.reviewed || Date.now() - d.reviewed > WEEK],
  never: ['Never reviewed', (d) => !d.reviewed], fresh: ['New in the last 7 days', (d) => d.isNew], notes: ['With a note', (d) => d.notes > 0],
};
async function load([uid]) {
  data = await api('GET', '/fleet');
  data.byUid = new Map(data.companies.map((c) => [c.uid, c]));
  if (uid && route.page === drivers && !data.byUid.has(uid)) throw Object.assign(new Error('This company is not on the list any more.'), { status: 404 });
}
const reload = async () => { await load(route.parts); draw(); };
const set = (key) => (value) => { filter[key] = value; firstPage('drivers'); draw(); };
const companyOf = (d) => data.byUid.get(d.company)?.name || (d.source === 'zms' && d.company ? `ZMS company ${d.company}` : '');

const log = (d) => (d.open ? h('span', { class: d.high ? 'bad' : 'warn' }, plural(d.open, 'problem')) : d.checked ? 'No problems' : h('span', { class: 'soft' }, 'Not checked'));
const columns = (withCompany) => [
  { id: 'name', name: 'Driver', class: 'clip', value: (d) => d.name, cell: (d) => [link(`/driver/${encodeURIComponent(d.uid)}`, { class: 'name' }, d.name), d.isNew && h('span', { class: 'mark-new' }, 'New'), d.notes > 0 && h('span', { class: 'mark-new' }, 'Note')] },
  { id: 'id', name: 'ID', value: (d) => d.publicId || (d.source === 'zms' ? d.uid : null) },
  withCompany && { id: 'app', name: 'App', value: (d) => APPS[d.source] },
  withCompany && { id: 'company', name: 'Company', class: 'clip', value: companyOf, cell: (d) => (data.byUid.has(d.company) ? link(`/drivers/${encodeURIComponent(d.company)}`, { class: 'name second' }, companyOf(d)) : companyOf(d) || h('span', { class: 'soft' }, '–')) },
  { id: 'log', name: 'Log', down: true, value: (d) => (d.open ? d.high * 1000 + d.open : d.checked ? 0 : null), csv: (d) => (d.open ? `${d.open} problems` : d.checked ? 'No problems' : 'Not checked'), cell: log },
  { id: 'checked', name: 'Log checked', down: true, value: (d) => d.checked, csv: (d) => (d.checked ? new Date(d.checked).toLocaleString('en-US') : ''), cell: (d) => stamp(d.checked) },
  { id: 'reviewed', name: 'Stops reviewed', down: true, value: (d) => d.reviewed, csv: (d) => (d.reviewed ? new Date(d.reviewed).toLocaleString('en-US') : ''), cell: (d) => stamp(d.reviewed) },
  { id: 'reviewer', name: 'Reviewed by', class: 'clip', value: (d) => d.reviewer },
];

function view() {
  const [uid] = route.parts;
  const company = uid && data.byUid.get(uid);
  const base = company ? data.drivers.filter((d) => d.company === uid) : data.drivers;
  const rows = base.filter((d) => (company || !filter.app || d.source === filter.app) && SHOW[filter.show][1](d) && matches(filter.search, d.name, d.publicId || d.uid, d.username, companyOf(d)));
  const count = (app) => data.drivers.filter((d) => d.source === app).length;
  const busy = data.queue.now !== null;
  const check = () => (company ? act(() => api('POST', '/checks', { company: uid }), 'The check has started.') : checkEveryone(count('rtelogs')));
  return [
    company && h('p', { class: 'crumb' }, link('/companies', {}, 'Companies'), ' / '),
    heading(company ? company.name : 'Drivers', company ? [plural(base.length, 'driver'), company.trucks !== null && plural(company.trucks, 'active truck'), company.usdot && `USDOT ${company.usdot}`].filter(Boolean).join(', ')
      : `${number(count('rtelogs'))} in Rtelogs${data.builtAt ? `, list updated ${ago(data.builtAt)}` : ''}. ${number(count('zms'))} in ZMS. A ZMS driver is added when someone reviews them.`,
    h('button', { type: 'button', onclick: () => exportCsv('drivers', columns(!company), rows) }, 'Export'), h('button', { type: 'button', class: 'main', disabled: !data.signIn || busy || !base.some((d) => d.source === 'rtelogs'), onclick: check }, busy ? 'Check is running' : company ? 'Check these logs' : 'Check all logs')),
    h('div', { class: 'toolbar' }, searchBox(company ? 'Search name or ID' : 'Search name, ID or company', filter.search, set('search')),
      !company && choose('App', filter.app, [['', 'Both'], ...Object.entries(APPS)], set('app')), choose('Show', filter.show, Object.entries(SHOW).map(([id, [name, test]]) => [id, `${name} (${number(base.filter(test).length)})`]), set('show'))),
    grid({ id: 'drivers', keyOf: (d) => d.uid, columns: columns(!company), rows, sort: 'name', what: ['driver'],
      none: filter.app === 'zms' && !count('zms') ? 'No ZMS drivers yet. They are added when someone reviews them in ZMS.' : base.length ? 'No driver matches these filters.' : company ? 'This company has no drivers in Rtelogs.' : 'The list fills after someone opens Rtelogs with the extension.',
      bulk: (picked, clear) => { const able = picked.filter((d) => d.source === 'rtelogs'); return h('button', { type: 'button', disabled: !data.signIn || !able.length, title: able.length ? null : 'The server cannot read ZMS logs', onclick: async () => { if (await act(() => api('POST', '/checks', { drivers: able.map((d) => d.uid) }), `Checking ${plural(able.length, 'log')}.`)) clear(); } }, `Check ${plural(able.length, 'log')}`); } }),
  ];
}
const live = (message) => { if (message.topic !== 'queue' || !data) return false; data.queue = message; if (message.now === null) reload(); return true; };

export const drivers = { id: 'drivers', fill: true, get nav() { return route.parts[0] ? '/companies' : '/drivers'; }, topics: ['board', 'fleet'], title: () => data.byUid.get(route.parts[0])?.name || 'Drivers', load, view, fresh: () => !data, live };

// ---- Companies ------------------------------------------------------------------------

function companyRows() {
  const found = new Map(data.companies.map((c) => [c.uid, { ...c, drivers: 0, open: 0, checked: 0, reviewed: null }]));
  for (const d of data.drivers) {
    const c = found.get(d.company);
    if (!c) continue;
    c.drivers += 1;
    c.open += d.open;
    if (d.checked) c.checked += 1;
    if (d.reviewed > (c.reviewed || 0)) c.reviewed = d.reviewed;
  }
  return [...found.values()];
}
const companyColumns = [
  { id: 'name', name: 'Company', value: (c) => c.name, cell: (c) => link(`/drivers/${encodeURIComponent(c.uid)}`, { class: 'name' }, c.name) }, { id: 'usdot', name: 'USDOT', value: (c) => c.usdot },
  { id: 'trucks', name: 'Active trucks', num: true, down: true, value: (c) => c.trucks }, { id: 'drivers', name: 'Drivers', num: true, down: true, value: (c) => c.drivers }, { id: 'checked', name: 'Logs checked', num: true, down: true, value: (c) => c.checked },
  { id: 'open', name: 'Open problems', num: true, down: true, value: (c) => c.open }, { id: 'reviewed', name: 'Last review', down: true, value: (c) => c.reviewed, csv: (c) => (c.reviewed ? new Date(c.reviewed).toLocaleString('en-US') : ''), cell: (c) => stamp(c.reviewed) },
];
export const companies = { id: 'companies', fill: true, nav: '/companies', topics: ['board', 'fleet'], title: () => 'Companies', load, fresh: () => !data, live, view() {
  const all = companyRows();
  const rows = all.filter((c) => matches(companySearch, c.name, c.usdot));
  return [
    heading('Companies', 'Companies on the Rtelogs list. ZMS does not send company names.', h('button', { type: 'button', onclick: () => exportCsv('companies', companyColumns, rows) }, 'Export')),
    h('div', { class: 'toolbar' }, searchBox('Search name or USDOT', companySearch, (text) => { companySearch = text; firstPage('companies'); draw(); })),
    grid({ id: 'companies', keyOf: (c) => c.uid, columns: companyColumns, rows, sort: 'name', what: ['company', 'companies'], none: all.length ? 'No company matches.' : 'The list fills after someone opens Rtelogs with the extension.' }),
  ];
} };
