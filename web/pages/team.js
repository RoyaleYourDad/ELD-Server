// The team list: click a cell to change it. One person's page shows their work.
import { APPS, ago, h, plural, stamp } from '../ui.js';
import { act, api, ask, draw, go, link, refresh, route, toast } from '../store.js';
import { choose, exportCsv, firstPage, grid, heading, matches, modal, searchBox } from '../grid.js';
import { lineText } from './activity.js';

let data = null;
let work = null;
let adding = null; // 'one' or 'many'
let problem = '';
let filter = { search: '', show: '' };
export const showTeam = (show) => { filter = { search: '', show }; };
const SHOW = {
  '': ['Everyone', () => true], active: ['Uses the extension', (p) => p.lastSeen], never: ['Never used the extension', (p) => !p.lastSeen], expired: ['Rtelogs login expired', (p) => p.portal?.expired],
  fresh: ['New from the office, no emails', (p) => p.isNew], noemail: ['No Rtelogs email', (p) => !p.email], nozms: ['No ZMS email', (p) => !p.zmsEmail], gone: ['Not on the office list', (p) => data.office.last && p.inOffice === false],
};
async function load([id]) {
  data = await api('GET', '/team');
  if (id) {
    if (!data.people.some((p) => String(p.id) === id)) throw Object.assign(new Error('This person was removed.'), { status: 404 });
    ({ work } = await api('GET', `/people/${id}/work`));
  }
}
const reload = async () => { await load(route.parts); draw(); };
const close = () => { adding = null; problem = ''; draw(); };

const FIELDS = [['name', 'Name'], ['operatorId', 'Operator ID'], ['internalId', 'Internal ID'], ['email', 'Rtelogs email'], ['zmsEmail', 'ZMS email']];

// A cell that saves when you leave it or press Enter. Escape puts the old value back.
const edit = (p, field, name) => h('input', {
  class: 'cell', key: `${p.id}${field}${p[field] || ''}`, type: 'text', init: p[field] || '', maxlength: 254, spellcheck: 'false', autocomplete: 'off', placeholder: field.endsWith('mail') ? 'No email' : 'Empty', 'aria-label': `${name} of ${p.name}`,
  onkeydown: (event) => {
    if (event.key === 'Enter') event.target.blur();
    if (event.key === 'Escape') { event.target.value = p[field] || ''; event.target.blur(); }
  },
  onchange: async (event) => {
    const input = event.target;
    const value = input.value.trim();
    if (value === (p[field] || '')) return;
    try {
      const reply = await api('PATCH', `/people/${p.id}`, { [field]: value });
      toast(`${name} of ${p.name} saved.`, { undo: reply.undo });
      await refresh();
    } catch (err) {
      input.value = p[field] || '';
      toast(`${name} of ${p.name} was not changed. ${err.message}`, { bad: true });
    }
  },
});
const login = (p) => (!p.email ? 'No email' : !p.portal ? 'Not signed in' : p.portal.expired ? 'Expired' : 'Signed in');
const loginTitle = { 'No email': 'Add the Rtelogs email, or the extension cannot recognise this person.', 'Not signed in': 'This person has to open Rtelogs once with the extension.', Expired: 'It renews when this person opens Rtelogs again.', 'Signed in': 'The extension recognises this person.' };
const columns = [
  { id: 'name', name: 'Name', value: (p) => p.name, cell: (p) => [link(`/team/${p.id}`, { class: 'name' }, p.name), p.isNew && h('span', { class: 'mark-new', title: 'Added by the office sync. Has no email yet.' }, 'New')] },
  ...FIELDS.slice(1).map(([field, name]) => ({ id: field, name, class: `edit ${field}`, value: (p) => p[field], cell: (p) => edit(p, field, name) })),
  { id: 'login', name: 'Rtelogs login', value: login, cell: (p) => h('span', { class: { Expired: 'warn', 'Signed in': 'good' }[login(p)] || 'soft', title: loginTitle[login(p)] }, login(p)) },
  { id: 'seen', name: 'Last active', down: true, value: (p) => p.lastSeen, csv: (p) => (p.lastSeen ? new Date(p.lastSeen).toLocaleString('en-US') : ''), cell: (p) => stamp(p.lastSeen) },
];

// The office sync, in one line, and what it brought.
export const officeText = (o) => (o.running ? 'Syncing with the office…' : o.error ? `Office sync failed ${ago(o.error.at)}: ${o.error.text}` : o.last ? `Office sync: ${plural(o.last.found, 'employee')}, ${ago(o.last.at)}` : 'Office sync has not run yet');
export const syncNow = (after) => act(() => api('POST', '/office/sync'), null, async (r) => { toast(r.added ? `${plural(r.added, 'new person', 'new people')} added.` : `No new people. ${plural(r.found, 'employee')} in the office.`); await after(); });

function personForm(p, save, label) {
  return h('form', { class: 'form', key: p?.id || 'new', onsubmit: async (event) => {
    event.preventDefault();
    problem = '';
    const values = Object.fromEntries(FIELDS.map(([key]) => [key, event.target.elements[key].value.trim()]));
    try {
      await save(values);
    } catch (err) {
      problem = err.message;
      draw();
    }
  } }, FIELDS.map(([key, name]) => h('label', { key }, name, h('input', { name: key, type: key.toLowerCase().includes('email') ? 'email' : 'text', init: p?.[key] || '', required: key === 'name', autocomplete: 'off', maxlength: 254 }))),
  problem && h('p', { class: 'error', role: 'alert' }, problem), h('div', { class: 'actions' }, h('button', { class: 'main' }, label), !p && h('button', { type: 'button', onclick: close }, 'Cancel')));
}

function pasteForm() {
  return h('form', { class: 'form', key: 'many', onsubmit: async (event) => {
    event.preventDefault();
    const rows = event.target.elements.rows.value.split('\n').map((line) => line.trimEnd()).filter((line) => line.trim()).map((line) => {
      const cells = line.split(/\t|,|;/).map((c) => c.trim());
      const emails = cells.filter((c) => c.includes('@'));
      const ids = cells.slice(1).filter((c) => c && !c.includes('@'));
      return { name: cells[0], email: emails[0], zmsEmail: emails[1], operatorId: ids[0], internalId: ids[1] };
    });
    problem = '';
    try {
      const reply = await api('POST', '/people', { rows });
      adding = null;
      await act(async () => reply, `Added ${plural(rows.length, 'person', 'people')}.`, reload);
    } catch (err) {
      problem = err.message;
      draw();
    }
  } }, h('p', { class: 'soft' }, 'Copy the rows from Excel or Google Sheets and paste them here. One person per line, in this order: name, operator ID, internal ID, Rtelogs email, ZMS email.'),
  h('textarea', { name: 'rows', rows: 10, required: true, spellcheck: 'false', 'aria-label': 'People' }),
  problem && h('p', { class: 'error', role: 'alert' }, problem), h('div', { class: 'actions' }, h('button', { class: 'main' }, 'Import'), h('button', { type: 'button', onclick: close }, 'Cancel')));
}

function personPage(p) {
  const n = (app) => new Set(work.filter((w) => w.source === app).map((w) => w.driverUid)).size;
  return [
    h('p', { class: 'crumb' }, link('/team', {}, 'Team'), ' / '),
    heading(p.name, p.lastSeen ? `Last active ${ago(p.lastSeen)}` : 'Has never used the extension'),
    h('div', { class: 'withside' },
      h('div', {},
        h('dl', { class: 'facts' }, [['Rtelogs login', login(p)], ['Rtelogs drivers, 14 days', n('rtelogs')], ['ZMS drivers, 14 days', p.zmsEmail ? n('zms') : 'No ZMS email'], ['Problems assigned', p.taken]].map(([name, value]) => h('div', { key: name }, h('dt', {}, name), h('dd', {}, String(value))))),
        h('section', { class: 'panel' }, h('h2', {}, 'Work in the last 14 days'), grid({ id: `work${p.id}`, keyOf: (w) => `${w.at}${w.driverUid}${w.kind}`, rows: work, sort: 'at', down: true, size: 30, what: ['action'], none: 'No work in the last 14 days.', columns: [
          { id: 'at', name: 'Time', down: true, value: (w) => w.at, cell: (w) => stamp(w.at) }, { id: 'app', name: 'App', value: (w) => APPS[w.source] },
          { id: 'driver', name: 'Driver', value: (w) => w.driver || w.driverUid, cell: (w) => link(`/driver/${encodeURIComponent(w.driverUid)}`, { class: 'name' }, w.driver || (w.source === 'zms' ? `ZMS driver ${w.driverUid}` : 'Removed driver')) },
          { id: 'company', name: 'Company', class: 'clip', value: (w) => w.company }, { id: 'what', name: 'Action', value: lineText }] }))),
      h('section', { class: 'panel' }, h('h2', {}, 'Details'), personForm(p, async (values) => { const reply = await api('PATCH', `/people/${p.id}`, values); await act(async () => reply, 'Saved.', reload); }, 'Save'),
        h('button', { type: 'button', class: 'plain danger', onclick: async () => {
          if (!(await ask(`Remove ${p.name}?`, `The extension stops recognising this person. Their past work stays in Activity. You can undo this in Change history.${p.inOffice && data.office.connected ? ' The office sync will not add them again.' : ''}`, 'Remove'))) return;
          if (await act(() => api('DELETE', `/people/${p.id}`), `${p.name} was removed.`)) go('/team');
        } }, 'Remove from the team'))),
  ];
}

function view() {
  const { people, office } = data;
  const person = route.parts[0] && people.find((p) => String(p.id) === route.parts[0]);
  if (person) return personPage(person);
  const set = (key) => (value) => { filter[key] = value; firstPage('team'); draw(); };
  const rows = people.filter((p) => SHOW[filter.show][1](p) && matches(filter.search, p.name, p.operatorId, p.internalId, p.email, p.zmsEmail));
  return [
    heading('Team', 'Click a cell to change it. It is saved when you leave the cell.', office.connected ? h('button', { type: 'button', disabled: office.running, title: officeText(office), onclick: () => syncNow(reload) }, 'Sync with office') : link('/settings', { class: 'button' }, 'Connect office'), h('button', { type: 'button', onclick: () => exportCsv('team', columns, rows) }, 'Export'), h('button', { type: 'button', onclick: () => { adding = 'many'; draw(); } }, 'Import list'), h('button', { type: 'button', class: 'main', onclick: () => { adding = 'one'; draw(); } }, 'Add person')),
    office.error && h('p', { class: 'notice' }, `${officeText(office)} `, office.blocked && link('/settings', {}, 'Enter a new key')),
    office.waiting > 0 && filter.show !== 'fresh' && h('p', { class: 'notice line' }, h('span', {}, `${plural(office.waiting, 'new person', 'new people')} from the office ${office.waiting === 1 ? 'has' : 'have'} no emails yet. The extension cannot recognise them without one.`), h('button', { type: 'button', onclick: () => { showTeam('fresh'); firstPage('team'); draw(); } }, 'Show them')),
    h('div', { class: 'toolbar' }, searchBox('Search name, ID or email', filter.search, set('search')), choose('Show', filter.show, Object.entries(SHOW).map(([id, [name, test]]) => [id, `${name} (${people.filter(test).length})`]), set('show'))),
    grid({ id: 'team', columns, rows, sort: 'name', size: 100, what: ['person', 'people'], none: people.length ? (filter.show === 'fresh' ? 'Everyone from the office has an email.' : 'Nobody matches.') : 'The team is empty. Add a person or import a list.' }),
    adding === 'one' && modal('one', 'Add person', close, personForm(null, async (values) => { const reply = await api('POST', '/people', values); adding = null; await act(async () => reply, `${values.name} was added.`, reload); }, 'Add')),
    adding === 'many' && modal('many', 'Import list', close, pasteForm()),
  ];
}

export const team = { id: 'team', get fill() { return !route.parts[0]; }, nav: '/team', topics: ['team', 'board'], title: () => data.people.find((p) => String(p.id) === route.parts[0])?.name || 'Team', load, view, fresh: ([id]) => !data || Boolean(id) };
