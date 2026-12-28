import { ago, clock, full, h, plural, startOfToday } from '../ui.js';
import { act, api, ask, draw, go, link, route } from '../store.js';
import { grid, hoursHeader } from '../log-sheet.js';
import { workText } from './driver.js';

let data = null;
let day = 0; // 0 today, 1 yesterday…
let work = null;
let adding = null; // 'one' or 'many'
let problem = '';
const DAY = 864e5;
const from = () => new Date(startOfToday() - day * DAY + DAY / 2).setHours(0, 0, 0, 0);

async function load([id]) {
  const start = from();
  data = await api('GET', `/team?from=${start}&to=${new Date(start + 1.5 * DAY).setHours(0, 0, 0, 0)}`);
  if (id) {
    if (!data.people.some((p) => String(p.id) === id)) throw Object.assign(new Error('This person was removed.'), { status: 404 });
    ({ work } = await api('GET', `/people/${id}/work`));
  }
}
const reload = async () => { await load(route.parts); draw(); };

const portalText = (p) => (!p.email ? 'No Rtelogs email' : !p.portal ? 'Never signed in with the extension' : p.portal.expired ? 'Rtelogs sign-in expired' : `Signed in to Rtelogs, ${ago(p.portal.at)}`);

function lane(p, start) {
  const busy = p.slots.filter(([, n]) => n > 0);
  const top = Math.max(1, ...busy.map(([, n]) => n));
  const x = (ms) => ((ms - start) / DAY) * 1440;
  const label = busy.length ? `Working between ${clock(busy[0][0])} and ${clock(busy.at(-1)[0] + 600000)}` : p.slots.length ? 'Signed in, nothing reviewed' : 'No activity';
  return h('svg', { viewBox: '0 0 1440 40', preserveAspectRatio: 'none', role: 'img', 'aria-label': label }, grid(40),
    p.slots.map(([at]) => h('rect', { key: `s${at}`, class: 'seen', x: x(at), y: 36, width: 10, height: 4 })),
    busy.map(([at, n]) => { const tall = 8 + 28 * Math.sqrt(n / top); return h('rect', { key: at, class: 'busy', x: x(at), y: 40 - tall, width: 10, height: tall }, h('title', {}, `${clock(at)}: ${plural(n, 'mark')}`)); }),
    day === 0 && h('path', { class: 'now', d: `M${x(Date.now())} 0V40` }));
}

const FIELDS = [['name', 'Name', 'off'], ['operatorId', 'Operator ID'], ['internalId', 'Internal ID'], ['email', 'Rtelogs email'], ['zmsEmail', 'ZMS email']];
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
    h('div', { class: 'top' }, h('div', {}, h('h1', {}, p.name), h('p', { class: 'facts' }, h('span', {}, portalText(p)), p.taken > 0 && h('span', {}, `${plural(p.taken, 'open problem')} to fix`), p.lastSeen && h('span', {}, `Last seen ${ago(p.lastSeen)}`)))),
    h('div', { class: 'split person' },
      h('section', {}, h('h2', {}, 'Last 14 days'), days.size ? [...days].map(([key, drivers]) => h('div', { class: 'dayblock', key }, h('h3', {}, new Date(key).toLocaleDateString('en-US', { weekday: 'long', month: 'short', day: 'numeric' }), h('span', { class: 'soft' }, ` ${plural(new Set([...drivers.values()].map((w) => w.driverUid)).size, 'driver')}`)),
        h('ul', {}, [...drivers].map(([id, w]) => h('li', { key: id }, h('time', { title: full(w.at) }, clock(w.at)), link(`/driver/${encodeURIComponent(w.driverUid)}`, {}, w.driver || 'Driver no longer listed'), h('span', { class: 'soft' }, workText(w))))))) : h('p', { class: 'soft' }, 'No reviews or checks in the last 14 days.')),
      h('section', {}, h('h2', {}, 'Details'), personForm(p, async (values) => { const reply = await api('PATCH', `/people/${p.id}`, values); await act(async () => reply, 'Saved.', reload); }, 'Save'),
        h('button', { type: 'button', class: 'quiet danger', onclick: async () => {
          if (!(await ask(`Remove ${p.name}?`, 'The extension stops recognising this person. Their past work stays in the history.', 'Remove'))) return;
          const reply = await act(() => api('DELETE', `/people/${p.id}`), `${p.name} was removed.`);
          if (reply) go('/team');
        } }, 'Remove from the team'))),
  ];
}

function view() {
  const { people } = data;
  if (route.parts[0]) return personPage(people.find((p) => String(p.id) === route.parts[0]));
  const start = from();
  const active = people.filter((p) => p.slots.length).sort((a, b) => b.marks + b.checks * 5 - (a.marks + a.checks * 5) || a.slots[0][0] - b.slots[0][0]);
  const quiet = people.filter((p) => !p.slots.length);
  const total = (field) => active.reduce((sum, p) => sum + p[field], 0);
  const name = day === 0 ? 'Today' : day === 1 ? 'Yesterday' : new Date(start).toLocaleDateString('en-US', { weekday: 'long', month: 'long', day: 'numeric' });
  const move = async (n) => { day = Math.max(0, day + n); await reload(); };
  return [
    h('div', { class: 'top' }, h('div', {}, h('h1', {}, active.length ? `${plural(active.length, 'person', 'people')} active` : 'Nobody active'),
      h('p', { class: 'facts' }, h('span', {}, `${plural(total('marks'), 'location')} reviewed`), h('span', {}, `${plural(total('checks'), 'log')} checked`), h('span', {}, `${people.length} on the team`))),
      h('div', { class: 'actions' }, h('button', { type: 'button', class: 'main', onclick: () => { adding = 'one'; problem = ''; draw(); } }, 'Add a person'), h('button', { type: 'button', onclick: () => { adding = 'many'; problem = ''; draw(); } }, 'Paste a list'))),
    adding === 'one' && h('div', { class: 'panel', key: 'one' }, personForm(null, async (values) => { const reply = await api('POST', '/people', values); adding = null; await act(async () => reply, `${values.name} was added.`, reload); }, 'Add')),
    adding === 'many' && h('div', { class: 'panel', key: 'many' }, pasteForm()),
    h('div', { class: 'dayswitch' }, h('button', { type: 'button', disabled: day >= 179, onclick: () => move(1) }, 'Day before'), h('h2', { 'aria-live': 'polite' }, name), h('button', { type: 'button', disabled: day === 0, onclick: () => move(-1) }, 'Day after')),
    h('div', { class: 'shifts' }, h('div', { class: 'shift head' }, h('span'), hoursHeader(), h('span', { class: 'num' }, 'Drivers'), h('span', { class: 'num' }, 'Marks'), h('span', { class: 'num' }, 'Checks')),
      active.map((p) => h('div', { class: 'shift', key: p.id }, link(`/team/${p.id}`, {}, p.name), lane(p, start), h('span', { class: 'num' }, p.drivers), h('span', { class: 'num' }, p.marks), h('span', { class: 'num' }, p.checks))),
      !active.length && h('p', { class: 'empty small' }, day ? 'No activity was recorded on this day.' : 'People appear here as soon as they open a log page with the extension.')),
    active.length > 0 && h('p', { class: 'legend' }, 'Bars show marks and checks in each 10 minutes. The thin line at the bottom means signed in.'),
    quiet.length > 0 && h('section', { class: 'rest' }, h('h2', {}, active.length ? 'Not seen on this day' : 'The team'), h('ul', {}, quiet.map((p) => h('li', { key: p.id }, link(`/team/${p.id}`, {}, p.name), h('span', { class: 'soft' }, p.lastSeen ? `Last seen ${ago(p.lastSeen)}` : portalText(p)))))),
  ];
}

export const team = { id: 'team', nav: '/team', topics: ['team', 'board'], title: () => data.people.find((p) => String(p.id) === route.parts[0])?.name || 'Team', load, view, fresh: ([id]) => !data || Boolean(id) };
