import { APPS, ago, appTag, clock, day, full, h, plural, startOfToday, when } from '../ui.js';
import { act, api, ask, draw, go, link, route } from '../store.js';
import { workText } from './driver.js';

let data = null;
let period = 'today';
let work = null;
let adding = null; // 'one' or 'many'
let problem = '';
const DAY = 864e5;
const midnight = (days) => new Date(startOfToday() - days * DAY + DAY / 2).setHours(0, 0, 0, 0);
const PERIODS = { today: ['Today', 0, -1], yesterday: ['Yesterday', 1, 0], week: ['Last 7 days', 6, -1], month: ['Last 30 days', 29, -1] };

async function load([id]) {
  const [, first, last] = PERIODS[period];
  data = await api('GET', `/team?from=${midnight(first)}&to=${midnight(last)}`);
  if (id) {
    if (!data.people.some((p) => String(p.id) === id)) throw Object.assign(new Error('This person was removed.'), { status: 404 });
    ({ work } = await api('GET', `/people/${id}/work`));
  }
}
const reload = async () => { await load(route.parts); draw(); };

const portalText = (p) => (!p.email ? 'Add an Rtelogs email, or the extension cannot recognise this person' : !p.portal ? 'Has not used the extension yet' : p.portal.expired ? 'The Rtelogs login expired. It renews when they open Rtelogs again' : `Rtelogs login works, renewed ${ago(p.portal.at)}`);

const zmsText = (p) => (!p.zmsEmail ? 'No ZMS email. Add it if this person works in ZMS' : p.apps.zms.lastSeen ? `Last review ${ago(p.apps.zms.lastSeen)}` : 'No reviews have arrived from ZMS yet');

const FIELDS = [['name', 'Name', 'off'], ['operatorId', 'Operator ID (shown in copy messages)'], ['internalId', 'Internal ID'], ['email', 'Rtelogs email'], ['zmsEmail', 'ZMS email']];
function personForm(p, save, label) {
  return h('form', { class: 'fields', key: p?.id || 'new', onsubmit: async (event) => {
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
  h('p', { class: 'error', role: 'alert' }, problem), h('div', { class: 'actions' }, h('button', { class: 'main' }, label), !p && h('button', { type: 'button', onclick: () => { adding = null; problem = ''; draw(); } }, 'Cancel')));
}

function pasteForm() {
  return h('form', { class: 'paste', key: 'many', onsubmit: async (event) => {
    event.preventDefault();
    const lines = event.target.elements.rows.value.split('\n').map((line) => line.trimEnd()).filter((line) => line.trim());
    const rows = lines.map((line) => {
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
  } }, h('h2', {}, 'Paste from a spreadsheet'), h('p', { class: 'soft' }, 'One person per line: name, operator ID, internal ID, Rtelogs email, ZMS email. Columns can be missing.'),
  h('textarea', { name: 'rows', rows: 6, required: true, spellcheck: 'false', 'aria-label': 'People', placeholder: 'Jane Smith\t1042\t88\tjane@company.com' }),
  h('p', { class: 'error', role: 'alert' }, problem), h('div', { class: 'actions' }, h('button', { class: 'main' }, 'Add them'), h('button', { type: 'button', onclick: () => { adding = null; problem = ''; draw(); } }, 'Cancel')));
}

function personPage(p) {
  const days = new Map();
  for (const w of work) {
    const key = new Date(w.at).toDateString();
    if (!days.has(key)) days.set(key, new Map());
    const drivers = days.get(key);
    const id = `${w.driverUid}${w.kind}`;
    const line = drivers.get(id) || { ...w, n: 0, alarms: 0 };
    line.n = w.kind === 'check' ? 1 : line.n + w.n;
    line.alarms = w.kind === 'check' ? line.alarms || w.alarms : line.alarms + w.alarms;
    drivers.set(id, line);
  }
  return [
    h('p', { class: 'crumb' }, link('/team', {}, 'Team')),
    h('div', { class: 'top' }, h('div', {}, h('h1', {}, p.name), h('ul', { class: 'appstate' }, h('li', {}, appTag('rtelogs'), portalText(p)), h('li', {}, appTag('zms'), zmsText(p))), h('p', { class: 'facts' }, p.taken > 0 && h('span', {}, `${plural(p.taken, 'log problem')} to fix`), p.lastSeen && h('span', {}, `Last seen ${ago(p.lastSeen)}`)))),
    h('div', { class: 'split person' },
      h('section', {}, h('h2', {}, 'Last 14 days'), days.size ? [...days].map(([key, drivers]) => h('div', { class: 'dayblock', key }, h('h3', {}, day(new Date(key).getTime()), h('span', { class: 'soft' }, ` ${plural(new Set([...drivers.values()].map((w) => w.driverUid)).size, 'driver')}`)),
        h('ul', {}, [...drivers].map(([id, w]) => h('li', { key: id }, h('time', { title: full(w.at) }, clock(w.at)), h('span', {}, appTag(w.source)), link(`/driver/${encodeURIComponent(w.driverUid)}`, {}, w.driver || (w.source === 'zms' ? `ZMS driver ${w.driverUid}` : 'Driver no longer listed')), h('span', { class: 'soft' }, workText(w))))))) : h('p', { class: 'soft' }, 'No drivers reviewed in the last 14 days.')),
      h('section', {}, h('h2', {}, 'Details'), personForm(p, async (values) => { const reply = await api('PATCH', `/people/${p.id}`, values); await act(async () => reply, 'Saved.', reload); }, 'Save'),
        h('button', { type: 'button', class: 'quiet danger', onclick: async () => {
          if (!(await ask(`Remove ${p.name}?`, 'The extension stops recognising this person. What they did before stays visible.', 'Remove'))) return;
          const reply = await act(() => api('DELETE', `/people/${p.id}`), `${p.name} was removed.`);
          if (reply) go('/team');
        } }, 'Remove from the team'))),
  ];
}

function view() {
  const { people } = data;
  if (route.parts[0]) return personPage(people.find((p) => String(p.id) === route.parts[0]));
  const { zms } = data;
  const noZms = people.filter((p) => !p.zmsEmail);
  const busy = people.filter((p) => p.drivers || p.checks || p.slots.length).sort((a, b) => b.drivers - a.drivers || b.marks - a.marks);
  const never = people.filter((p) => !p.lastSeen);
  const rest = people.filter((p) => p.lastSeen && !busy.includes(p));
  const oneDay = ['today', 'yesterday'].includes(period);
  const hours = (p) => { const slots = p.slots.filter(([, n]) => n > 0); return slots.length ? `${clock(slots[0][0])} to ${clock(slots.at(-1)[0] + 600000)}` : '-'; };
  const row = (p) => h('tr', { key: p.id, class: busy.includes(p) ? null : 'idle' }, h('td', {}, link(`/team/${p.id}`, {}, p.name)), Object.keys(APPS).map((app) => ['drivers', 'marks', 'checks'].map((field, i) => h('td', { class: `num ${i ? '' : 'first'}`, key: app + field }, p.apps[app][field] || '-'))), oneDay && h('td', { class: 'first' }, hours(p)), h('td', {}, when(p.lastSeen)));
  return [
    h('div', { class: 'top' }, h('div', {}, h('h1', {}, 'Team'), h('p', { class: 'lead' }, `${plural(people.length, 'person', 'people')}. What everyone did in each app. Rtelogs and ZMS are counted separately.`)),
      h('div', { class: 'actions' }, h('button', { type: 'button', class: 'main', onclick: () => { adding = 'one'; problem = ''; draw(); } }, 'Add a person'), h('button', { type: 'button', onclick: () => { adding = 'many'; problem = ''; draw(); } }, 'Add many from a spreadsheet'))),
    adding === 'one' && h('div', { class: 'card panel', key: 'one' }, h('h2', {}, 'New person'), personForm(null, async (values) => { const reply = await api('POST', '/people', values); adding = null; await act(async () => reply, `${values.name} was added.`, reload); }, 'Add')),
    adding === 'many' && h('div', { class: 'card panel', key: 'many' }, pasteForm()),
    h('div', { class: 'tabs', role: 'group', 'aria-label': 'Time' }, Object.entries(PERIODS).map(([id, [name]]) => h('button', { type: 'button', key: id, 'aria-pressed': String(period === id), onclick: async () => { period = id; await reload(); } }, name))),
    busy.length + rest.length > 0 && h('table', { class: 'list team' }, h('thead', {}, h('tr', { class: 'apps' }, h('th', {}), Object.keys(APPS).map((app) => h('th', { colspan: 3, class: 'first', key: app }, appTag(app))), h('th', { colspan: oneDay ? 2 : 1 })),
      h('tr', {}, h('th', {}, 'Name'), Object.keys(APPS).map((app) => ['Drivers', 'Stops', 'Logs checked'].map((name, i) => h('th', { class: `num ${i ? '' : 'first'}`, key: app + name }, name))), oneDay && h('th', { class: 'first' }, 'Worked'), h('th', {}, 'Last active'))), h('tbody', {}, busy.map(row), rest.map(row))),
    !zms.last && h('section', { class: 'card never' }, h('h2', {}, 'Nothing has arrived from ZMS yet'), h('p', { class: 'soft' }, 'Reviews made in ZMS are only on each person\'s own computer. They come here when these three things are true:'),
      h('ul', { class: 'bullets' }, h('li', {}, 'The Review tool is the newest version.'), h('li', {}, 'The person has a ZMS email on this page.'), h('li', {}, 'The person opened Rtelogs once in the same browser. That proves who they are.'))),
    noZms.length > 0 && h('section', { class: 'card never' }, h('h2', {}, `${plural(noZms.length, 'person has', 'people have')} no ZMS email`), h('p', { class: 'soft' }, 'Their work in ZMS cannot be counted. Open a person to add it, or leave it empty if they do not use ZMS.'), h('ul', {}, noZms.map((p) => h('li', { key: p.id }, link(`/team/${p.id}`, {}, p.name))))),
    never.length > 0 && h('section', { class: 'card never' }, h('h2', {}, `${plural(never.length, 'person has', 'people have')} not used the extension yet`), h('p', { class: 'soft' }, 'They show up above after they install the extension and open Rtelogs once.'), h('ul', {}, never.map((p) => h('li', { key: p.id }, link(`/team/${p.id}`, {}, p.name), !p.email && h('span', { class: 'warntext' }, ' no Rtelogs email'))))),
  ];
}

export const team = { id: 'team', nav: '/team', topics: ['team', 'board'], title: () => data.people.find((p) => String(p.id) === route.parts[0])?.name || 'Team', load, view, fresh: ([id]) => !data || Boolean(id) };
