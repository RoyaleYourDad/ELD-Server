// Home: which logs need fixing, who worked, and whether everything runs.
import { APPS, ago, appTag, clock, day, h, icon, kinds, level, listed, plural, startOfToday, when } from '../ui.js';
import { act, api, ask, draw, link } from '../store.js';
import { assignMenu } from './driver.js';

let data = null;
let queue = null;
let filter = 'all';
let shown = 25;

async function load() {
  data = await api('GET', `/today?since=${startOfToday()}`);
  queue = data.queue;
}
const reload = async () => { await load(); draw(); };
const driverLink = (uid, name) => link(`/driver/${encodeURIComponent(uid)}`, { key: uid }, name);

export const queueLine = (q) => q && q.now !== null && h('div', { class: 'queue', role: 'status' },
  h('p', {}, h('b', {}, `Checking logs: ${q.done + 1} of ${q.total}`), h('span', { class: 'soft' }, ` ${q.now}${q.failed ? `, ${q.failed} could not be read` : ''}`)),
  h('progress', { max: q.total, value: q.done, 'aria-label': 'Logs checked so far' }),
  h('button', { type: 'button', onclick: () => act(() => api('DELETE', '/checks'), 'Stopped.') }, 'Stop'));

export async function checkEveryone(count) {
  const minutes = Math.max(1, Math.round((count * 2) / 60));
  if (await ask(`Check the logs of ${plural(count, 'Rtelogs driver')}?`, `This reads the last 8 days of every driver from Rtelogs, one by one. It takes about ${plural(minutes, 'minute')}. Nothing in the logs is changed, and you can stop it any time.`, 'Start', false)) act(() => api('POST', '/checks', { everyone: true }), null, reload);
}

// ---- Logs to fix ------------------------------------------------------------------

const firstTime = (summary) => h('section', { class: 'card start' },
  h('h2', {}, 'Find the logs that need fixing'),
  h('p', {}, `The server can look through the last 8 days of all ${plural(summary.drivers, 'Rtelogs driver')} and list what is wrong:`),
  h('ul', { class: 'bullets' }, ['Days that were not certified', 'Engine hours or odometer that jump or go down', 'Impossible speeds between two places', 'Missing trailer, document or other form mistakes'].map((line) => h('li', { key: line }, line))),
  data.signIn
    ? h('button', { type: 'button', class: 'main', disabled: !summary.drivers, onclick: () => checkEveryone(summary.drivers) }, `Check all ${plural(summary.drivers, 'Rtelogs driver')}`)
    : h('p', { class: 'warning' }, 'First, someone on your team has to open Rtelogs with the extension. That connects the server.'),
  h('p', { class: 'soft' }, 'Or check one driver: open the driver on the Drivers page. The server cannot read ZMS logs, so ZMS drivers are not in this check.'));

function toFix(drivers, people, summary) {
  const FILTERS = { all: ['All', () => true], high: ['Serious', (d) => d.problems.some((p) => p.severity === 'high')], free: ['Nobody is on it', (d) => d.problems.some((p) => !p.takenBy)] };
  const list = drivers.filter(FILTERS[filter][1]);
  return h('section', { class: 'card' },
    h('div', { class: 'cardhead' }, h('h2', {}, drivers.length ? `${plural(drivers.length, 'driver')} with log problems` : 'No log problems'),
      queue.now === null && h('button', { type: 'button', disabled: !data.signIn, onclick: () => checkEveryone(summary.drivers) }, 'Check all Rtelogs logs again')),
    summary.drivers > summary.everChecked && h('p', { class: 'soft' }, `${plural(summary.everChecked, 'Rtelogs driver')} checked, ${summary.drivers - summary.everChecked} not checked yet.`),
    drivers.length > 0 && h('div', { class: 'tabs', role: 'group', 'aria-label': 'Show' }, Object.entries(FILTERS).map(([id, [name, test]]) => h('button', { type: 'button', key: id, 'aria-pressed': String(filter === id), onclick: () => { filter = id; draw(); } }, `${name} (${drivers.filter(test).length})`))),
    h('ul', { class: 'fixlist' }, list.slice(0, shown).map((d) => {
      const takers = new Set(d.problems.map((p) => p.takenBy));
      return h('li', { key: d.uid },
        h('div', {}, h('p', {}, h('b', {}, driverLink(d.uid, d.name)), ' ', appTag(d.source), h('span', { class: 'soft' }, ` ${d.company || ''}`)),
          h('ul', {}, kinds(d.problems).map((p) => h('li', { key: p.title }, level(p.severity), h('span', {}, p.title, p.n > 1 && ` (${p.n} times)`))))),
        h('label', { class: 'soft' }, 'Who fixes it', assignMenu(people, takers.size > 1 ? 'mixed' : [...takers][0], (id) => act(() => api('PUT', `/drivers/${encodeURIComponent(d.uid)}/assign`, { personId: id }), id ? `${people.find((p) => p.id === id).name} fixes ${d.name}.` : 'Nobody is on it now.', reload), `Who fixes ${d.name}`)));
    })),
    list.length > shown && h('button', { type: 'button', onclick: () => { shown += 50; draw(); } }, `Show more (${list.length - shown} left)`),
    drivers.length > 0 && !list.length && h('p', { class: 'soft' }, 'None of these right now.'));
}

// ---- Who did what, one line per person and day ---------------------------------------

const VERBS = { mark: 'reviewed the stops of', check: 'checked the log of', fixed: 'fixed problems of' };
function diary(feed) {
  const days = new Map();
  for (const w of feed) {
    const key = day(w.at);
    if (!days.has(key)) days.set(key, new Map());
    const people = days.get(key);
    const id = `${w.email}|${w.source}|${w.kind}`;
    if (!people.has(id)) people.set(id, { who: w.who, kind: w.kind, source: w.source, drivers: new Map() });
    people.get(id).drivers.set(w.driverUid, w.driver);
  }
  return [...days].slice(0, 7).map(([name, people]) => h('div', { class: 'diary', key: name }, h('h3', {}, name), h('ul', {}, [...people].map(([id, line]) =>
    h('li', { key: id }, h('b', {}, line.who), ` ${VERBS[line.kind]} ${plural(line.drivers.size, 'driver')} in `, appTag(line.source), ': ', listed([...line.drivers].map(([uid, driver]) => driverLink(uid, driver))))))));
}

// ---- Is everything working -------------------------------------------------------------

function health({ login, list, build, listError, tools, autoCheck, zms, backupAt }, drivers) {
  const off = tools.filter((t) => t.paused);
  const rows = [
    [Boolean(login), 'Rtelogs', login ? `Connected with ${login.name}'s login` : 'Not connected. Someone has to open Rtelogs with the extension.', '/settings'],
    [Boolean(zms.last), 'ZMS', zms.last ? `Last review arrived ${ago(zms.last)}` : 'No reviews have arrived from ZMS yet. Open Team to see why.', '/team'],
    [Boolean(list) && !listError, 'Rtelogs driver list', build.running ? 'Updating now…' : listError ? `The last update failed: ${listError}` : list ? `${plural(drivers, 'driver')}, updated ${ago(list.builtAt)}` : 'Empty until Rtelogs is connected', '/settings'],
    [!off.length, 'Extension tools', off.length ? `Turned off: ${off.map((t) => t.name).join(', ')}` : `All ${tools.length} are on`, '/tools'],
    [Boolean(backupAt), 'Backup', backupAt ? `${day(backupAt)} at ${clock(backupAt)}` : 'None yet', '/settings'],
  ];
  return h('section', { class: 'card' }, h('h2', {}, rows.every(([good]) => good) ? 'Everything is working' : 'Needs your attention'),
    h('ul', { class: 'health' }, rows.map(([good, name, text, href]) => h('li', { key: name, class: good ? 'good' : 'bad' }, icon(good ? 'check' : 'alert', 18), h('div', {}, link(href, {}, name), h('p', { class: 'soft' }, text))))),
    !autoCheck.on && h('p', { class: 'soft' }, 'Want the logs checked every morning by itself? ', link('/settings', {}, 'Turn it on')));
}

function view() {
  const { drivers, summary, feed, people, active, neverSeen, status } = data;
  const worked = active.filter((p) => p.drivers || p.checks);
  return [
    h('div', { class: 'top' }, h('h1', {}, new Date().toLocaleDateString('en-US', { weekday: 'long', month: 'long', day: 'numeric' }))),
    queueLine(queue),
    queue.error && queue.now === null && h('p', { class: 'warning' }, `${plural(queue.failed, 'log')} could not be checked: ${queue.error}`),
    h('div', { class: 'two' },
      h('div', { class: 'stack' },
        summary.everChecked ? toFix(drivers, people, summary) : queue.now === null && firstTime(summary),
        h('section', { class: 'card' }, h('h2', {}, 'What your team did'), feed.length ? diary(feed) : h('p', { class: 'soft' }, 'When someone reviews a driver with the extension, it shows here.'))),
      h('div', { class: 'stack' },
        h('section', { class: 'card' }, h('h2', {}, 'Working today'),
          active.length ? h('ul', { class: 'people' }, active.sort((a, b) => b.lastSeen - a.lastSeen).map((p) => h('li', { key: p.id }, h('div', {}, link(`/team/${p.id}`, {}, p.name), h('p', { class: 'soft' }, worked.includes(p) ? Object.entries(APPS).filter(([app]) => p.apps[app].drivers).map(([app, name]) => `${name}: ${plural(p.apps[app].drivers, 'driver')}`).join(', ') || 'Checked logs only' : 'Signed in, no drivers yet')), h('span', { class: 'soft' }, 'last active ', when(p.lastSeen))))) : h('p', { class: 'soft' }, 'Nobody has used the extension today.'),
          neverSeen > 0 && h('p', { class: 'soft' }, `${plural(neverSeen, 'person has', 'people have')} never used the extension. `, link('/team', {}, 'See who'))),
        health(status, summary.drivers))),
  ];
}

export const home = {
  id: 'home', nav: '/', topics: ['board', 'fleet', 'team', 'tools'], title: () => 'Home', load, view,
  live(message) {
    if (message.topic !== 'queue') return false;
    queue = message;
    if (message.now === null) reload();
    return true;
  },
};
