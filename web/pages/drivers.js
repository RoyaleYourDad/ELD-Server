// Every driver in one list: is the log fine, and who looked at it last.
import { APPS, ago, appTag, h, plural, when } from '../ui.js';
import { act, api, draw, link, route } from '../store.js';
import { checkEveryone, queueLine } from './home.js';

let data = null;
let search = '';
let show = 'all';
let from = 'all'; // which app
let shown = 100;
const WEEK = 7 * 864e5;
const SHOW = {
  all: ['All drivers', () => true],
  bad: ['With log problems', (d) => d.open > 0],
  old: ['Not reviewed for 7 days', (d) => !d.reviewed || Date.now() - d.reviewed > WEEK],
  never: ['Never reviewed', (d) => !d.reviewed],
  notes: ['With a note', (d) => d.notes > 0],
};

async function load([company]) {
  data = await api('GET', '/fleet');
  data.names = new Map(data.companies.map((c) => [c.uid, c.name]));
  if (company && !data.names.has(company)) throw Object.assign(new Error('This company is not on the list any more.'), { status: 404 });
}
const reload = async () => { await load(route.parts); draw(); };

const logState = (d) => (d.open ? h('span', { class: d.high ? 'badtext' : 'warntext' }, plural(d.open, 'problem')) : d.checked ? h('span', { class: 'goodtext' }, 'No problems') : h('span', { class: 'soft' }, 'Not checked yet'));

function table(drivers, withCompany) {
  return h('table', { class: 'list' }, h('thead', {}, h('tr', {}, h('th', {}, 'Driver'), withCompany && h('th', {}, 'App'), withCompany && h('th', {}, 'Company'), h('th', {}, 'Log'), h('th', {}, 'Stops last reviewed'))),
    h('tbody', {}, drivers.slice(0, shown).map((d) => h('tr', { key: d.uid },
      h('td', {}, link(`/driver/${encodeURIComponent(d.uid)}`, {}, d.name), d.isNew && h('span', { class: 'tag' }, 'New'), d.notes > 0 && h('span', { class: 'tag note' }, 'Note'), (d.publicId || d.source === 'zms') && h('p', { class: 'soft' }, `ID ${d.publicId || d.uid}`)),
      withCompany && h('td', {}, appTag(d.source)),
      withCompany && h('td', {}, data.names.has(d.company) ? link(`/drivers/${encodeURIComponent(d.company)}`, { class: 'plainlink' }, data.names.get(d.company)) : h('span', { class: 'soft' }, d.source === 'zms' && d.company ? `ZMS company ${d.company}` : '-')),
      h('td', {}, logState(d), d.checked && h('p', { class: 'soft' }, 'checked ', when(d.checked))),
      h('td', {}, d.reviewed ? [when(d.reviewed), d.reviewer && h('p', { class: 'soft' }, `by ${d.reviewer}`)] : h('span', { class: 'soft' }, 'Never'))))));
}

function view() {
  const [uid] = route.parts;
  const company = uid && data.companies.find((c) => c.uid === uid);
  const inApp = (app) => data.drivers.filter((d) => app === 'all' || d.source === app);
  const base = company ? data.drivers.filter((d) => d.company === uid) : inApp(from);
  const noneFromZms = !company && from === 'zms' && !base.length;
  const words = search.toLowerCase().split(/\s+/).filter(Boolean);
  const hit = (d) => words.every((w) => `${d.name} ${d.publicId || ''} ${d.username || ''} ${data.names.get(d.company) || ''}`.toLowerCase().includes(w));
  const found = base.filter((d) => SHOW[show][1](d) && hit(d));
  const check = () => (company ? act(() => api('POST', '/checks', { company: uid }), null, reload) : checkEveryone(inApp('rtelogs').length));
  return [
    company && h('p', { class: 'crumb' }, link('/drivers', {}, 'All drivers')),
    h('div', { class: 'top' },
      h('div', {}, h('h1', {}, company ? company.name : 'Drivers'), h('p', { class: 'lead' }, company
        ? [plural(base.length, 'driver'), company.trucks !== null && `, ${plural(company.trucks, 'active truck')}`, company.usdot && `, USDOT ${company.usdot}`]
        : `Rtelogs drivers come from the Rtelogs list${data.builtAt ? `, updated ${ago(data.builtAt)}` : ''}. ZMS has no list here, so a ZMS driver appears after someone reviews them.`)),
      data.queue.now === null && h('button', { type: 'button', disabled: !data.signIn || !inApp('rtelogs').length, onclick: check }, company ? 'Check the logs of this company' : 'Check all Rtelogs logs')),
    queueLine(data.queue),
    !company && h('div', { class: 'tabs', role: 'group', 'aria-label': 'App' }, Object.entries({ all: 'Both apps', ...APPS }).map(([app, name]) => h('button', { type: 'button', key: app, 'aria-pressed': String(from === app), onclick: () => { from = app; shown = 100; draw(); } }, `${name} (${inApp(app).length.toLocaleString('en-US')})`))),
    !noneFromZms && h('div', { class: 'filters' },
      h('input', { type: 'search', placeholder: company ? 'Search a driver' : 'Search a driver or company', 'aria-label': 'Search drivers', value: search, oninput: (event) => { search = event.target.value; shown = 100; draw(); } }),
      h('label', {}, 'Show ', h('select', { value: show, onchange: (event) => { show = event.target.value; shown = 100; draw(); } }, Object.entries(SHOW).map(([id, [name, test]]) => h('option', { key: id, value: id }, `${name} (${base.filter(test).length})`))))),
    found.length ? table(found, !company) : h('p', { class: 'card empty' }, noneFromZms ? ['No ZMS drivers yet. They appear here after someone reviews them in ZMS. ', link('/team', {}, 'What is needed for that')] : base.length ? 'No driver matches.' : company ? 'This company has no drivers in Rtelogs.' : 'The list fills by itself after someone opens Rtelogs with the extension.'),
    found.length > shown && h('button', { type: 'button', class: 'more', onclick: () => { shown += 200; draw(); } }, `Show more (${found.length - shown} left)`),
  ];
}

export const drivers = {
  id: 'drivers', nav: '/drivers', topics: ['board', 'fleet'], title: () => data.names.get(route.parts[0]) || 'Drivers', load, view, fresh: () => !data,
  live(message) {
    if (message.topic !== 'queue') return false;
    data.queue = message;
    if (message.now === null) reload();
    return true;
  },
};
