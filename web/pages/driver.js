// One driver: the log, what is wrong with it, notes, and who worked on it.
import { ago, appTag, full, h, level, plural, when } from '../ui.js';
import { act, api, draw, link, route } from '../store.js';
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
    h('header', {},
      h('div', {}, h('h1', {}, d.name),
        h('p', { class: 'soft' }, [appTag(d.source), d.company && h('span', {}, link(`/drivers/${encodeURIComponent(d.companyUid)}`, {}, d.company)), d.check?.truck && h('span', {}, `Truck ${d.check.truck}`), d.publicId && h('span', {}, `ID ${d.publicId}`), d.username && h('span', {}, `Username ${d.username}`), d.source === 'zms' && h('span', {}, `ID ${d.uid}`)])),
      h('div', { class: 'actions' },
        portal && h('a', { class: 'button', href: portal, target: '_blank', rel: 'noreferrer' }, d.source === 'zms' ? 'Open in ZMS' : 'Open in Rtelogs'),
        d.source === 'rtelogs' && h('button', { type: 'button', class: d.check ? null : 'main', disabled: checking || !signIn, title: signIn ? null : 'Someone on the team has to open Rtelogs with the extension first', onclick: check }, checking ? 'Checking…' : d.check ? 'Check again' : 'Check the log'))),
    d.check && h('h2', { class: 'part' }, 'The last 8 days'),
    d.check
      ? [logSheet({ duty: d.duty, tz: d.tz, from: d.check.from, to: d.check.to, problems: inWindow, picked, onpick: pick }),
        h('p', { class: 'soft checkline' }, 'Log checked ', when(d.check.at), ` by ${who(d.check.email)}. The marks on the log show where the problems are.`)]
      : h('div', { class: 'start' }, h('h2', {}, 'This log has not been checked yet'), h('p', {}, d.source === 'rtelogs' ? 'Press "Check the log" to look for problems in the last 8 days: missing certifications, wrong engine hours, wrong odometer and form mistakes.' : 'The server cannot read ZMS logs. Open this driver in ZMS and use Review there.')),

    d.check && h('section', { class: 'problems' },
      h('div', { class: 'sectionhead' }, h('h2', {}, open.length ? `${plural(open.length, 'problem')} to fix` : 'No problems left'),
        open.length > 0 && h('label', {}, 'Who fixes them: ', assignMenu(people, takers.size > 1 ? 'mixed' : [...takers][0], (id) => act(() => api('PUT', `/drivers/${encodeURIComponent(d.uid)}/assign`, { personId: id }), id ? `${people.find((p) => p.id === id).name} fixes them now.` : 'Nobody is on it now.', reload), 'Who fixes these'))),
      h('ul', {}, open.map((p) => h('li', { key: p.id, id: `problem-${p.id}`, class: picked === p.id ? 'picked' : null, onmouseenter: () => { if (picked !== p.id) { picked = p.id; draw(); } } },
        level(p.severity),
        h('div', { class: 'what' }, h('b', {}, p.title), h('p', {}, p.message), h('p', { class: 'soft' }, `Found ${ago(p.foundAt)} by ${who(p.foundBy)}`)),
        h('div', { class: 'actions' }, h('button', { type: 'button', onclick: () => set(p, { state: 'fixed' }, 'Marked as fixed.') }, 'It is fixed'), h('button', { type: 'button', class: 'quiet', title: 'Not a real problem. It stays hidden in later checks too.', onclick: () => set(p, { state: 'ignored' }, 'It will not be shown again.') }, 'Not a problem'))))),
      closed.length > 0 && h('button', { type: 'button', class: 'quiet', 'aria-expanded': String(showClosed), onclick: () => { showClosed = !showClosed; draw(); } }, `${showClosed ? 'Hide' : 'Show'} ${plural(closed.length, 'finished problem')}`),
      showClosed && h('ul', { class: 'closed' }, closed.map((p) => h('li', { key: p.id }, level(p.severity), h('div', { class: 'what' }, h('b', {}, p.title), h('p', {}, p.message), h('p', { class: 'soft' }, `${p.state === 'fixed' ? 'Fixed' : 'Marked as not a problem'} ${ago(p.closedAt)} by ${who(p.closedBy)}`)),
        h('button', { type: 'button', class: 'quiet', onclick: () => set(p, { state: 'open' }, 'Back on the list.') }, 'Put it back'))))),

    h('section', { class: 'notes' }, h('h2', {}, 'Notes'), h('p', { class: 'soft' }, 'Things worth knowing about this driver.'),
      h('ul', {}, d.notes.map((n) => h('li', { key: n.id }, h('p', {}, n.body), h('p', { class: 'soft' }, `${n.by}, `, when(n.at), ' ', h('button', { type: 'button', class: 'text', onclick: () => act(() => api('DELETE', `/notes/${n.id}`), 'Note removed.', reload) }, 'Remove'))))),
      h('form', { onsubmit: (event) => {
        event.preventDefault();
        const field = event.target.elements.note;
        act(() => api('POST', `/drivers/${encodeURIComponent(d.uid)}/notes`, { body: field.value }), null, () => { field.value = ''; return reload(); });
      } }, h('input', { name: 'note', type: 'text', required: true, maxlength: 2000, placeholder: 'For example: speaks Spanish, call after 6 PM', 'aria-label': 'New note' }), h('button', {}, 'Add note'))),

    d.work.length > 0 && h('section', { class: 'history' }, h('h2', {}, 'Who worked on this driver'),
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
export const workText = (w) => (w.kind === 'mark' ? `reviewed ${plural(w.n, 'stop')}${w.alarms ? `, ${w.alarms} marked wrong` : ''}` : w.kind === 'check' ? `checked the log${w.alarms ? `, found ${plural(w.alarms, 'problem')}` : ', nothing wrong'}` : `fixed ${plural(w.n, 'problem')}`);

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
  view: () => [h('p', { class: 'crumb' }, link('/drivers', {}, 'All drivers')), driverSheet(data, { reload: async () => { await load(); draw(); }, checking })],
};
