import { h, plural, sign, startOfToday, when } from '../ui.js';
import { act, api, ask, draw, link } from '../store.js';
import { driverSheet, workText } from './driver.js';

let data = null;
let queue = null;
let open = null; // the driver shown on the right
let detail = null;
let filter = 'all';

const loadDetail = async () => {
  detail = open ? await api('GET', `/drivers/${encodeURIComponent(open)}`).catch(() => null) : null;
  if (!detail) open = null;
};
async function load() {
  data = await api('GET', `/today?since=${startOfToday()}`);
  queue = data.queue;
  if (open) await loadDetail();
}
const reload = async () => { await load(); draw(); };
const select = async (uid) => {
  open = open === uid ? null : uid;
  await loadDetail();
  draw();
  if (open && innerWidth < 1000) document.querySelector('.side')?.scrollIntoView();
};

export const queueLine = (q, small = false) => q && q.now !== null && h('div', { class: `queue ${small ? 'small' : ''}`, role: 'status' },
  h('progress', { max: q.total, value: q.done, 'aria-label': 'Checked so far' }), h('span', {}, `Checking ${q.now}, ${q.done + 1} of ${q.total}${q.failed ? `, ${q.failed} failed` : ''}`),
  h('button', { type: 'button', onclick: () => act(() => api('DELETE', '/checks'), 'Stopped.') }, 'Stop'));

export async function checkEveryone(count) {
  const minutes = Math.max(1, Math.round((count * 2) / 60));
  if (await ask('Check every driver?', `The server reads the last 8 days of ${plural(count, 'driver')} from Rtelogs, one after another, with a sign-in from your team. It takes roughly ${plural(minutes, 'minute')} and you can stop it.`, 'Start checking', false)) act(() => api('POST', '/checks', { everyone: true }), null, reload);
}

function view() {
  const { drivers, summary, feed, people, signIn } = data;
  const count = (test) => drivers.filter(test).length;
  const FILTERS = {
    all: ['All', () => true],
    high: ['Serious', (d) => d.problems.some((p) => p.severity === 'high')],
    free: ['Nobody on it', (d) => d.problems.some((p) => !p.takenBy)],
  };
  const list = drivers.filter(FILTERS[filter][1]);
  const problems = drivers.reduce((sum, d) => sum + d.problems.length, 0);
  const nameOf = new Map(people.map((p) => [p.id, p.name]));

  return [
    h('div', { class: 'top' },
      h('div', {}, h('h1', {}, drivers.length ? `${plural(drivers.length, 'driver')} to fix` : summary.everChecked ? 'Nothing to fix' : 'No checks yet'),
        h('p', { class: 'facts' }, problems > 0 && h('span', {}, plural(problems, 'open problem')), h('span', {}, `${plural(summary.reviewed, 'driver')} reviewed today`), h('span', {}, `${plural(summary.checked, 'log')} checked today`), summary.fixed > 0 && h('span', {}, `${plural(summary.fixed, 'problem')} fixed today`))),
      queueLine(queue) || h('button', { type: 'button', class: summary.everChecked ? null : 'main', disabled: !signIn || !summary.drivers, onclick: () => checkEveryone(summary.drivers) }, 'Check every driver')),
    queue.error && queue.now === null && h('p', { class: 'warning' }, `The last check run had ${plural(queue.failed, 'failure')}: ${queue.error}`),
    !signIn && h('p', { class: 'warning' }, 'Nobody is signed in to Rtelogs, so the server cannot check logs or update the driver list. It signs in by itself when someone on the team opens Rtelogs with the extension.'),
    h('div', { class: 'split' },
      h('section', { class: 'boardlist', 'aria-label': 'Drivers with problems' },
        drivers.length > 0 && h('div', { class: 'tabs', role: 'group', 'aria-label': 'Show' }, Object.entries(FILTERS).map(([id, [name, test]]) => h('button', { type: 'button', key: id, 'aria-pressed': String(filter === id), onclick: () => { filter = id; draw(); } }, `${name} `, h('span', {}, count(test))))),
        drivers.length === 0 && h('div', { class: 'empty' }, h('p', {}, summary.everChecked ? `All ${plural(summary.everChecked, 'checked driver')} are clean.` : 'Problems show up here when someone runs Log Check in the Review tool, or when the server checks the logs itself.'), summary.drivers > summary.everChecked && h('p', { class: 'soft' }, `${plural(summary.drivers - summary.everChecked, 'driver')} not checked yet.`)),
        h('ul', { class: 'rows' }, list.map((d) => {
          const takers = [...new Set(d.problems.map((p) => p.takenBy).filter(Boolean))].map((id) => nameOf.get(id));
          return h('li', { key: d.uid }, h('button', { type: 'button', 'aria-pressed': String(open === d.uid), onclick: () => select(d.uid) },
            h('span', { class: 'signs' }, ['high', 'medium', 'low'].map((s) => { const n = d.problems.filter((p) => p.severity === s).length; return n > 0 && h('span', { key: s }, sign(s, 15), n); })),
            h('span', { class: 'who' }, h('b', {}, d.name), h('span', { class: 'soft' }, d.company || (d.source === 'zms' ? 'ZMS' : '')), h('span', { class: 'line' }, [...new Set(d.problems.map((p) => p.title))].join(', '))),
            h('span', { class: 'end' }, takers.length > 0 && h('span', { class: 'taker' }, takers.join(', ')), d.check && when(d.check.at))));
        })),
        list.length === 0 && drivers.length > 0 && h('p', { class: 'empty small' }, 'None of these right now.')),
      h('section', { class: 'side', key: open || 'feed' }, detail
        ? [h('div', { class: 'sidehead' }, link(`/driver/${encodeURIComponent(open)}`, {}, 'Open as a page'), h('button', { type: 'button', class: 'quiet', onclick: () => select(open) }, 'Close')), driverSheet(detail, { reload, head: false, checking: queue.now === detail.driver.name })]
        : [h('h2', {}, 'Latest work'), feed.length ? h('ol', { class: 'feed' }, feed.map((w) => h('li', { key: `${w.first}${w.email}${w.driverUid}${w.kind}` }, h('span', { class: `dot ${w.kind}`, 'aria-hidden': 'true' }),
          h('p', {}, h('b', {}, w.who), ` ${workText(w)} on `, link(`/driver/${encodeURIComponent(w.driverUid)}`, {}, w.driver), w.company && h('span', { class: 'soft' }, ` ${w.company}`)), when(w.at)))) : h('p', { class: 'soft' }, 'Reviews and checks by your team appear here as they happen.')])),
  ];
}

export const today = {
  id: 'today', nav: '/', topics: ['board', 'fleet', 'team'], title: () => 'Today', load, view,
  live(message) {
    if (message.topic !== 'queue') return false;
    queue = message;
    if (message.now === null) reload();
    return true;
  },
};
