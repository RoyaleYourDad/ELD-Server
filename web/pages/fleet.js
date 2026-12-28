import { ago, h, plural, when } from '../ui.js';
import { act, api, draw, link, route } from '../store.js';
import { checkEveryone, queueLine } from './today.js';

let data = null;
let search = '';
let show = 'all';
const WEEK = 7 * 864e5;

const state = (d) => (d.open ? (d.high ? 'bad' : 'warn') : d.checked && Date.now() - d.checked < WEEK ? 'good' : d.checked ? 'old' : 'none');
const SAY = { bad: 'serious problems', warn: 'small problems', good: 'clean', old: 'checked over a week ago', none: 'never checked' };
const SHOW = {
  all: ['Everyone', () => true], bad: ['With problems', (d) => d.open > 0], none: ['Never checked', (d) => !d.checked], new: ['New this week', (d) => d.isNew], notes: ['With notes', (d) => d.notes > 0],
};

async function load([company]) {
  data = await api('GET', '/fleet');
  data.byCompany = new Map(data.companies.map((c) => [c.uid, []]));
  for (const d of data.drivers) if (data.byCompany.has(d.company)) data.byCompany.get(d.company).push(d);
  data.names = new Map(data.companies.map((c) => [c.uid, c.name]));
  if (company && !data.names.has(company)) throw Object.assign(new Error('This company is not on the list any more.'), { status: 404 });
}

const plate = (d) => link(`/driver/${encodeURIComponent(d.uid)}`, { key: d.uid, class: `plate ${state(d)}`, title: `${d.name}: ${SAY[state(d)]}`, 'aria-label': `${d.name}: ${SAY[state(d)]}` });
const driverRows = (drivers, withCompany) => h('table', { class: 'drivers' }, h('thead', {}, h('tr', {}, ['Driver', withCompany && 'Company', 'Problems', 'Log checked', 'Locations reviewed', 'Notes'].filter(Boolean).map((t) => h('th', { key: t }, t)))),
  h('tbody', {}, drivers.map((d) => h('tr', { key: d.uid },
    h('td', {}, link(`/driver/${encodeURIComponent(d.uid)}`, { class: 'nameplate' }, h('span', { class: `plate ${state(d)}` }), h('b', {}, d.name)), d.isNew && h('span', { class: 'tag' }, 'New'), h('span', { class: 'soft' }, ` ${d.publicId || ''}`)),
    withCompany && h('td', {}, d.company ? link(`/fleet/${encodeURIComponent(d.company)}`, {}, data.names.get(d.company) || '') : 'ZMS'),
    h('td', {}, d.open || ''), h('td', { class: d.checked ? null : 'soft' }, d.checked ? when(d.checked) : 'Never'), h('td', { class: d.reviewed ? null : 'soft' }, d.reviewed ? when(d.reviewed) : 'Never'), h('td', {}, d.notes || '')))));

function companyView(uid) {
  const c = data.companies.find((x) => x.uid === uid);
  const drivers = data.byCompany.get(uid);
  return [
    h('p', { class: 'crumb' }, link('/fleet', {}, 'All companies')),
    h('div', { class: 'top' }, h('div', {}, h('h1', {}, c.name), h('p', { class: 'facts' }, h('span', {}, plural(drivers.length, 'driver')), c.trucks !== null && h('span', {}, plural(c.trucks, 'active truck')), c.usdot && h('span', {}, `USDOT ${c.usdot}`), c.tz && h('span', {}, c.tz.split('/').pop().replace(/_/g, ' ')))),
      queueLine(data.queue) || h('button', { type: 'button', disabled: !data.signIn || !drivers.length, onclick: () => act(() => api('POST', '/checks', { company: uid }), null, reload) }, 'Check all of them')),
    drivers.length ? driverRows(drivers) : h('p', { class: 'empty' }, 'This company has no drivers in Rtelogs.'),
  ];
}
const reload = async () => { await load(route.parts); draw(); };

function view() {
  if (route.parts[0]) return companyView(route.parts[0]);
  const { companies, drivers } = data;
  const words = search.toLowerCase().split(/\s+/).filter(Boolean);
  const hit = (d) => words.every((w) => `${d.name} ${d.publicId || ''} ${d.username || ''} ${data.names.get(d.company) || ''}`.toLowerCase().includes(w));
  const found = drivers.filter((d) => SHOW[show][1](d) && hit(d));
  const asList = words.length > 0 || show !== 'all';
  const tally = Object.fromEntries(Object.keys(SAY).map((key) => [key, drivers.filter((d) => state(d) === key).length]));
  const outside = drivers.filter((d) => !data.byCompany.has(d.company));

  return [
    h('div', { class: 'top' }, h('div', {}, h('h1', {}, plural(drivers.length, 'driver')), h('p', { class: 'facts' }, h('span', {}, `${plural(companies.length, 'company', 'companies')}`), data.builtAt && h('span', {}, `List updated ${ago(data.builtAt)}`))),
      queueLine(data.queue) || h('button', { type: 'button', disabled: !data.signIn || !drivers.length, onclick: () => checkEveryone(drivers.length) }, 'Check every driver')),
    h('div', { class: 'filters' }, h('input', { type: 'search', placeholder: 'Name, ID, username or company', 'aria-label': 'Search drivers', value: search, oninput: (event) => { search = event.target.value; draw(); } }),
      h('div', { class: 'tabs', role: 'group', 'aria-label': 'Show' }, Object.entries(SHOW).map(([id, [name, test]]) => h('button', { type: 'button', key: id, 'aria-pressed': String(show === id), onclick: () => { show = id; draw(); } }, `${name} `, h('span', {}, drivers.filter(test).length))))),
    asList
      ? [driverRows(found.slice(0, 200), true), found.length === 0 && h('p', { class: 'empty small' }, 'No driver matches.'), found.length > 200 && h('p', { class: 'soft' }, `Showing 200 of ${found.length}. Type more to narrow it down.`)]
      : !drivers.length ? h('p', { class: 'empty' }, 'The driver list fills itself from Rtelogs after the first sign-in through the extension.') : [
        h('ul', { class: 'key' }, Object.entries(SAY).map(([key, text]) => h('li', { key }, h('span', { class: `plate ${key}` }), `${tally[key]} ${text}`))),
        h('ul', { class: 'yard' }, companies.map((c) => { const mine = data.byCompany.get(c.uid); return h('li', { key: c.uid }, link(`/fleet/${encodeURIComponent(c.uid)}`, { class: 'company', title: c.name }, c.name), h('div', { class: 'plates' }, mine.length ? mine.map(plate) : h('span', { class: 'soft' }, 'No drivers'))); }),
          outside.length > 0 && h('li', { key: 'zms' }, h('span', { class: 'company' }, 'ZMS drivers'), h('div', { class: 'plates' }, outside.map(plate))))],
  ];
}

export const fleet = {
  id: 'fleet', nav: '/fleet', topics: ['board', 'fleet'], title: () => data.names.get(route.parts[0]) || 'Fleet', load, view, fresh: () => !data,
  live(message) {
    if (message.topic !== 'queue') return false;
    data.queue = message;
    if (message.now === null) reload();
    return true;
  },
};
