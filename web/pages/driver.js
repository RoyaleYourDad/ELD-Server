// One driver: the log, what is wrong with it, notes, and who worked on it.
import { ago, full, h, plural, sign, when } from '../ui.js';
import { act, api, draw, link, route } from '../store.js';
import { logSheet } from '../log-sheet.js';

const DASH = 'https://dash.rtelogs.com';
let picked = null;
let showClosed = false;

// The same address the FX Console tool opens.
function openUrl(d) {
  if (d.source !== 'rtelogs' || !d.companyUid) return null;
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
  h('option', { value: '' }, 'Nobody yet'), value === 'mixed' && h('option', { value: 'mixed' }, 'Different people'), people.map((p) => h('option', { value: String(p.id), key: p.id }, p.name)));

export function driverSheet({ driver: d, people, signIn }, { reload, head = true, checking = false }) {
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
    h('header', {},
      h('div', {}, h(head ? 'h1' : 'h2', {}, d.name),
        h('p', { class: 'soft' }, [d.company && h('span', {}, link(`/fleet/${encodeURIComponent(d.companyUid)}`, {}, d.company)), d.check?.truck && h('span', {}, `Truck ${d.check.truck}`), d.publicId && h('span', {}, `ID ${d.publicId}`), d.username && h('span', {}, d.username), d.source === 'zms' && h('span', {}, 'ZMS')])),
      h('div', { class: 'actions' },
        portal && h('a', { class: 'button', href: portal, target: '_blank', rel: 'noreferrer' }, 'Open in Rtelogs'),
        d.source === 'rtelogs' && h('button', { type: 'button', class: d.check ? null : 'main', disabled: checking || !signIn, title: signIn ? null : 'Someone on the team has to open Rtelogs with the extension first', onclick: check }, checking ? 'Checking…' : d.check ? 'Check again' : 'Check the log'))),
    d.check
      ? [logSheet({ duty: d.duty, tz: d.tz, from: d.check.from, to: d.check.to, problems: inWindow, picked, onpick: pick }),
        h('p', { class: 'soft checkline' }, 'Checked ', when(d.check.at), ` by ${who(d.check.email)}`)]
      : h('p', { class: 'empty small' }, d.source === 'rtelogs' ? 'Nobody has run Log Check on this driver yet.' : 'Run Log Check in ZMS to see the log here.'),

    d.check && h('section', { class: 'problems' },
      h('div', { class: 'sectionhead' }, h('h3', {}, open.length ? plural(open.length, 'problem') : 'No open problems'),
        open.length > 0 && h('label', {}, 'Given to ', assignMenu(people, takers.size > 1 ? 'mixed' : [...takers][0], (id) => act(() => api('PUT', `/drivers/${encodeURIComponent(d.uid)}/assign`, { personId: id }), id ? `Given to ${people.find((p) => p.id === id).name}.` : 'Given back.', reload), 'Who fixes these'))),
      h('ul', {}, open.map((p) => h('li', { key: p.id, id: `problem-${p.id}`, class: picked === p.id ? 'picked' : null, onmouseenter: () => { if (picked !== p.id) { picked = p.id; draw(); } } },
        sign(p.severity, 18),
        h('div', { class: 'what' }, h('b', {}, p.title), h('p', {}, p.message), h('p', { class: 'soft' }, `Found ${ago(p.foundAt)} by ${who(p.foundBy)}`)),
        h('div', { class: 'actions' }, h('button', { type: 'button', onclick: () => set(p, { state: 'fixed' }, 'Marked as fixed.') }, 'Fixed'), h('button', { type: 'button', class: 'quiet', title: 'Not a real problem. It stays hidden in later checks too.', onclick: () => set(p, { state: 'ignored' }, 'Ignored from now on.') }, 'Ignore'))))),
      closed.length > 0 && h('button', { type: 'button', class: 'quiet', 'aria-expanded': String(showClosed), onclick: () => { showClosed = !showClosed; draw(); } }, `${showClosed ? 'Hide' : 'Show'} ${plural(closed.length, 'closed problem')}`),
      showClosed && h('ul', { class: 'closed' }, closed.map((p) => h('li', { key: p.id }, sign(p.severity, 14), h('div', { class: 'what' }, h('b', {}, p.title), h('p', {}, p.message), h('p', { class: 'soft' }, `${p.state === 'fixed' ? 'Fixed' : 'Ignored'} ${ago(p.closedAt)} by ${who(p.closedBy)}`)),
        h('button', { type: 'button', class: 'quiet', onclick: () => set(p, { state: 'open' }, 'Open again.') }, 'Reopen'))))),

    h('section', { class: 'notes' }, h('h3', {}, 'Notes'),
      h('ul', {}, d.notes.map((n) => h('li', { key: n.id }, h('p', {}, n.body), h('p', { class: 'soft' }, `${n.by}, `, when(n.at), ' ', h('button', { type: 'button', class: 'text', onclick: () => act(() => api('DELETE', `/notes/${n.id}`), 'Note removed.', reload) }, 'Remove'))))),
      h('form', { onsubmit: (event) => {
        event.preventDefault();
        const field = event.target.elements.note;
        act(() => api('POST', `/drivers/${encodeURIComponent(d.uid)}/notes`, { body: field.value }), null, () => { field.value = ''; return reload(); });
      } }, h('input', { name: 'note', type: 'text', required: true, maxlength: 2000, placeholder: 'Something the whole team should know', 'aria-label': 'New note' }), h('button', {}, 'Add note'))),

    d.work.length > 0 && h('section', { class: 'history' }, h('h3', {}, 'Who worked on this driver'),
      h('ul', {}, workLines(d.work).slice(0, 12).map((w) => h('li', { key: `${w.at}${w.kind}` }, h('span', { title: full(w.at) }, ago(w.at)), h('span', {}, who(w.email)), h('span', {}, workText(w)))))));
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
export const workText = (w) => (w.kind === 'mark' ? `marked ${plural(w.n, 'location')}${w.alarms ? `, ${w.alarms} wrong` : ''}` : w.kind === 'check' ? `checked the log${w.alarms ? `, found ${plural(w.alarms, 'problem')}` : ', all good'}` : `fixed ${plural(w.n, 'problem')}`);

let data = null;
let checking = false;
const load = async ([uid] = route.parts) => {
  data = await api('GET', `/drivers/${encodeURIComponent(uid)}`);
  checking = false;
};
export const driver = {
  id: 'driverpage', nav: '/fleet', topics: ['board', 'team'], title: () => data.driver.name, load,
  fresh: ([uid]) => data?.driver.uid !== uid,
  live(message) {
    if (message.topic !== 'queue') return false;
    checking = message.now === data?.driver.name;
    return true;
  },
  view: () => driverSheet(data, { reload: async () => { await load(); draw(); }, checking }),
};
