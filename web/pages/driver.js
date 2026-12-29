// One driver: the log, what is wrong with it, notes, and who worked on it.
import { APPS, ago, h, level, plural, stamp, when } from '../ui.js';
import { grid, heading } from '../grid.js';
import { act, api, draw, link, route } from '../store.js';
import { lineText } from './activity.js';
import { logSheet } from '../log-sheet.js';

const DASH = 'https://dash.rtelogs.com';
let picked = null;
let showClosed = false;

// The same address the FX Console tool opens.
function openUrl(d) {
  if (!d.companyUid) return null;
  if (d.source === 'zms') return `https://beta.zmseld.com/${encodeURIComponent(d.companyUid)}/logs/driver/${encodeURIComponent(d.uid)}`;
  let day;
  try {
    day = new Date().toLocaleDateString('en-CA', { timeZone: d.tz || 'America/Chicago' });
  } catch {
    day = new Date().toLocaleDateString('en-CA');
  }
  const [year, month, date] = day.split('-');
  return `${DASH}/#/company/${encodeURIComponent(d.companyUid)}/logs-edit?id=${encodeURIComponent(d.uid)}&date=DMY&page=logs&logId=&level=MDY`.replace('DMY', `${date}-${month}-${year}`).replace('MDY', `${month}-${date}-${year}`);
}

const names = (people) => {
  const map = new Map(people.flatMap((p) => [[p.email, p.name], [p.zms_email, p.name]]));
  return (email) => (email ? map.get(email) || email : 'the server');
};

export const assignMenu = (people, value, onpick, label) => h('select', { class: 'assign', 'aria-label': label, value: value === null || value === undefined ? '' : String(value), onchange: (event) => onpick(event.target.value ? Number(event.target.value) : null) },
  h('option', { value: '' }, 'Nobody'), value === 'mixed' && h('option', { value: 'mixed' }, 'Different people'), people.map((p) => h('option', { value: String(p.id), key: p.id }, p.name)));

function driverSheet({ driver: d, people, signIn }, { reload, checking }) {
  const who = names(people);
  const open = d.problems.filter((p) => p.state === 'open').sort((a, b) => 'high medium low'.indexOf(a.severity) - 'high medium low'.indexOf(b.severity) || a.at - b.at);
  const closed = d.problems.filter((p) => p.state !== 'open');
  const inWindow = d.check ? open.filter((p) => p.day || (p.at >= d.check.from && p.at <= d.check.to)) : [];
  const takers = new Set(open.map((p) => p.takenBy));
  const pick = (id) => {
    picked = picked === id ? null : id;
    draw();
    document.getElementById(`problem-${id}`)?.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
  };
  const set = (p, change, done) => act(() => api('PATCH', `/problems/${p.id}`, change), done, reload);
  const check = () => act(() => api('POST', '/checks', { drivers: [d.uid] }), null, reload);
  const portal = openUrl(d);

  return h('article', { class: 'driver', key: d.uid },
    heading(d.name, null, portal && h('a', { class: 'button', href: portal, target: '_blank', rel: 'noreferrer' }, d.source === 'zms' ? 'Open in ZMS' : 'Open in Rtelogs'),
      d.source === 'rtelogs' && h('button', { type: 'button', class: 'main', disabled: checking || !signIn, title: signIn ? null : 'Rtelogs is not connected', onclick: check }, checking ? 'Checking…' : d.check ? 'Check again' : 'Check the log')),
    h('dl', { class: 'facts' }, [['App', APPS[d.source]], ['Company', d.company && d.source === 'rtelogs' ? link(`/drivers/${encodeURIComponent(d.companyUid)}`, {}, d.company) : d.company], ['ID', d.publicId || (d.source === 'zms' && d.uid)], ['Username', d.username], ['Truck', d.check?.truck], ['Log checked', d.check && stamp(d.check.at)]]
      .filter(([, value]) => value).map(([name, value]) => h('div', { key: name }, h('dt', {}, name), h('dd', {}, value)))),
    h('section', { class: 'panel' }, h('h2', {}, 'Log, last 8 days'), d.check
      ? logSheet({ duty: d.duty, tz: d.tz, from: d.check.from, to: d.check.to, problems: inWindow, picked, onpick: pick })
      : h('p', { class: 'none' }, d.source === 'rtelogs' ? 'This log has not been checked yet. The check looks for missing certifications, wrong engine hours or odometer, impossible speeds and form mistakes.' : 'The server cannot read ZMS logs. Open this driver in ZMS and use Review there.')),

    d.check && h('section', { class: 'panel problems' },
      h('div', { class: 'panelhead' }, h('h2', {}, open.length ? `Open problems (${open.length})` : 'No open problems'),
        open.length > 0 && h('label', { class: 'choose' }, h('span', {}, 'Assigned to'), assignMenu(people, takers.size > 1 ? 'mixed' : [...takers][0], (id) => act(() => api('PUT', `/drivers/${encodeURIComponent(d.uid)}/assign`, { personId: id }), id ? `${people.find((p) => p.id === id).name} is assigned now.` : 'Nobody is assigned now.', reload), 'Assigned to'))),
      h('ul', {}, open.map((p) => h('li', { key: p.id, id: `problem-${p.id}`, class: picked === p.id ? 'picked' : null, onmouseenter: () => { if (picked !== p.id) { picked = p.id; draw(); } } },
        level(p.severity),
        h('div', { class: 'what' }, h('b', {}, p.title), h('p', {}, p.message), h('p', { class: 'soft' }, `Found ${ago(p.foundAt)} by ${who(p.foundBy)}`)),
        h('div', { class: 'actions' }, h('button', { type: 'button', onclick: () => set(p, { state: 'fixed' }, 'Marked as fixed.') }, 'Fixed'), h('button', { type: 'button', class: 'plain', title: 'Not a real problem. It stays hidden in later checks.', onclick: () => set(p, { state: 'ignored' }, 'Ignored from now on.') }, 'Ignore'))))),
      closed.length > 0 && h('button', { type: 'button', class: 'plain', 'aria-expanded': String(showClosed), onclick: () => { showClosed = !showClosed; draw(); } }, `${showClosed ? 'Hide' : 'Show'} ${plural(closed.length, 'closed problem')}`),
      showClosed && h('ul', { class: 'closed' }, closed.map((p) => h('li', { key: p.id }, level(p.severity), h('div', { class: 'what' }, h('b', {}, p.title), h('p', {}, p.message), h('p', { class: 'soft' }, `${p.state === 'fixed' ? 'Fixed' : 'Ignored'} ${ago(p.closedAt)} by ${who(p.closedBy)}`)),
        h('button', { type: 'button', class: 'plain', onclick: () => set(p, { state: 'open' }, 'Opened again.') }, 'Reopen'))))),

    h('section', { class: 'panel notes' }, h('h2', {}, 'Notes'),
      h('ul', {}, d.notes.map((n) => h('li', { key: n.id }, h('p', {}, n.body), h('p', { class: 'soft' }, `${n.by}, `, when(n.at), ' ', h('button', { type: 'button', class: 'text', onclick: () => act(() => api('DELETE', `/notes/${n.id}`), 'Note removed.', reload) }, 'Remove'))))),
      h('form', { onsubmit: (event) => {
        event.preventDefault();
        const field = event.target.elements.note;
        act(() => api('POST', `/drivers/${encodeURIComponent(d.uid)}/notes`, { body: field.value }), null, () => { field.value = ''; return reload(); });
      } }, h('input', { name: 'note', type: 'text', required: true, maxlength: 2000, placeholder: 'Write a note', 'aria-label': 'New note' }), h('button', {}, 'Add note'))),

    h('section', { class: 'panel' }, h('h2', {}, 'Work on this driver'), grid({ id: `done${d.uid}`, keyOf: (w) => `${w.at}${w.kind}`, rows: workLines(d.work), size: 15, what: ['action'], none: 'Nobody has worked on this driver yet.', columns: [
      { id: 'at', name: 'Time', cell: (w) => stamp(w.at) }, { id: 'who', name: 'Person', cell: (w) => who(w.email) }, { id: 'what', name: 'Action', class: 'wide', cell: lineText }] })));
}

function workLines(work) {
  const out = [];
  for (const w of work) {
    const same = out.find((o) => o.email === w.email && o.kind === w.kind && o.first - w.at < 15 * 60000);
    if (same) Object.assign(same, { n: same.kind === 'check' ? 1 : same.n + w.n, first: w.at });
    else out.push({ ...w, first: w.at });
  }
  return out;
}

let data = null;
let checking = false;
const load = async ([uid] = route.parts) => {
  data = await api('GET', `/drivers/${encodeURIComponent(uid)}`);
  checking = false;
};
export const driver = {
  id: 'driverpage', nav: '/drivers', topics: ['board', 'team'], title: () => data.driver.name, load,
  fresh: ([uid]) => data?.driver.uid !== uid,
  live(message) {
    if (message.topic !== 'queue') return false;
    checking = message.now === data?.driver.name;
    return true;
  },
  view: () => [h('p', { class: 'crumb' }, link('/drivers', {}, 'Drivers'), ' / '), driverSheet(data, { reload: async () => { await load(); draw(); }, checking })],
};
