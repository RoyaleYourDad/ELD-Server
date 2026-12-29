// Overview: what needs attention, each app's numbers, the worst logs, and who is working.
import { APPS, h, kinds, level, number, plural, stamp } from '../ui.js';
import { act, api, ask, draw, link } from '../store.js';
import { PERIODS, grid, heading, span, tabs } from '../grid.js';
import { showTeam } from './team.js';
import { lineText } from './activity.js';

let data = null;
let period = 'today';
const load = async () => { data = await api('GET', `/overview?${span(period)}`); };
const reload = async () => { await load(); draw(); };

export async function checkEveryone(count) {
  const minutes = Math.max(1, Math.round((count * 2) / 60));
  if (await ask(`Check ${plural(count, 'Rtelogs log')}?`, `The server reads the last 8 days of every driver from Rtelogs, one after another. It takes about ${plural(minutes, 'minute')} and changes nothing in the logs. You can stop it at any time.`, 'Start check', false)) act(() => api('POST', '/checks', { everyone: true }), 'The check has started.');
}

function attention({ status: s, summary, noZms, neverSeen, team }) {
  const off = s.tools.filter((t) => t.paused);
  const list = [
    !s.login && ['Rtelogs is not connected', 'The server cannot read drivers or logs. One person has to open Rtelogs with the extension.', '/settings', 'Settings'],
    s.listError && ['The Rtelogs driver list did not update', s.listError, '/settings', 'Settings'],
    !s.zms.last && ['No reviews received from ZMS', 'The Review tool has to be updated. Each person also needs a ZMS email here, and has to open Rtelogs once in the same browser.', '/team', 'Team'],
    !summary.everChecked && ['No logs checked yet', `The server can check all ${number(summary.drivers)} Rtelogs logs for problems.`, '/problems', 'Log problems'],
    summary.everChecked > 0 && !s.autoCheck.on && ['Logs are not checked automatically', 'The daily check is off.', '/settings', 'Settings'],
    noZms > 0 && [`${noZms} of ${team} people have no ZMS email`, 'Their work in ZMS cannot be counted.', '/team', 'Show them', () => showTeam('nozms')],
    s.office.error && ['The office sync failed', s.office.error.text, s.office.blocked ? '/settings' : '/team', s.office.blocked ? 'Settings' : 'Team'],
    s.office.waiting > 0 && [`${plural(s.office.waiting, 'new person', 'new people')} without emails`, 'Added from the office. The extension cannot recognise them until they have an email here.', '/team', 'Show them', () => showTeam('fresh')],
    neverSeen > 0 && [`${neverSeen} of ${team} people have not used the extension`, 'They are recognised after opening Rtelogs once with the extension.', '/team', 'Show them', () => showTeam('never')],
    off.length > 0 && [`Turned off: ${off.map((t) => t.name).join(', ')}`, 'Nobody can use it until it is turned on again.', '/tools', 'Extension tools'],
    !s.backupAt && ['No backup yet', 'A backup is made every day while the server runs.', '/settings', 'Settings'],
  ].filter(Boolean);
  return h('section', { class: 'panel' }, h('h2', {}, 'Needs attention'),
    list.length ? h('ul', { class: 'issues' }, list.map(([title, text, href, name, then]) => h('li', { key: title }, h('div', {}, h('b', {}, title), h('p', {}, text)), link(href, { class: 'button', then }, name)))) : h('p', { class: 'none' }, 'Nothing. Both apps are connected and everything is running.'));
}

const APP_COLUMNS = [
  { id: 'app', name: 'App', value: (a) => a.name, cell: (a) => h('b', {}, a.name) }, { id: 'drivers', name: 'Drivers', num: true, value: (a) => a.drivers }, { id: 'people', name: 'People working', num: true, value: (a) => a.people },
  { id: 'reviewed', name: 'Drivers reviewed', num: true, value: (a) => a.reviewed }, { id: 'stops', name: 'Stops reviewed', num: true, value: (a) => a.stops }, { id: 'checked', name: 'Logs checked', num: true, value: (a) => a.checked },
  { id: 'problems', name: 'Open problems', num: true, value: (a) => a.problems },
];

function view() {
  const { apps, drivers, active, feed, summary, queue } = data;
  return [
    heading('Overview', new Date().toLocaleDateString('en-US', { weekday: 'long', month: 'long', day: 'numeric', year: 'numeric' }), tabs('Period', PERIODS, period, async (id) => { period = id; await reload(); })),
    h('section', { class: 'panel' }, h('h2', {}, 'By app'), grid({ id: 'apps', columns: APP_COLUMNS.map((c) => ({ ...c, plain: true })), rows: Object.entries(APPS).map(([id, name]) => ({ id, name, ...apps[id] })), what: null })),
    attention(data),
    h('div', { class: 'pair' },
      h('section', { class: 'panel' }, h('div', { class: 'panelhead' }, h('h2', {}, 'Drivers with the most serious problems'), summary.everChecked > 0 && link('/problems', {}, 'All problems')),
        grid({ id: 'worst', keyOf: (d) => d.uid, rows: drivers, what: null, none: summary.everChecked ? 'No open problems.' : ['No logs have been checked yet. ', queue.now === null && data.signIn && h('button', { type: 'button', onclick: () => checkEveryone(summary.drivers) }, 'Check all Rtelogs logs')], columns: [
          { id: 'name', name: 'Driver', cell: (d) => [link(`/driver/${encodeURIComponent(d.uid)}`, { class: 'name' }, d.name), h('p', { class: 'sub' }, [APPS[d.source], d.company].filter(Boolean).join(', '))] },
          { id: 'worst', name: 'Problem', class: 'wrap', cell: (d) => { const [worst, ...rest] = kinds(d.problems); return [h('span', {}, level(worst.severity), ' ', worst.title), rest.length > 0 && h('p', { class: 'sub' }, `and ${plural(rest.length, 'other kind')}`)]; } },
          { id: 'n', name: 'Total', num: true, value: (d) => d.problems.length, plain: true }] })),
      h('section', { class: 'panel' }, h('div', { class: 'panelhead' }, h('h2', {}, 'People working'), link('/activity', {}, 'All activity')),
        grid({ id: 'active', rows: active, sort: 'seen', down: true, what: null, none: 'Nobody has used the extension in this period.', columns: [
          { id: 'name', name: 'Name', value: (p) => p.name, cell: (p) => link(`/team/${p.id}`, { class: 'name' }, p.name) },
          ...Object.entries(APPS).map(([id, name]) => ({ id, name: `${name} drivers`, num: true, down: true, value: (p) => p.apps[id].drivers })),
          { id: 'seen', name: 'Last active', down: true, value: (p) => p.lastSeen, cell: (p) => stamp(p.lastSeen) }] }))),
    h('section', { class: 'panel' }, h('div', { class: 'panelhead' }, h('h2', {}, 'Latest activity'), link('/activity/log', {}, 'Full log')),
      grid({ id: 'latest', keyOf: (w) => `${w.at}${w.driverUid}${w.kind}`, rows: feed, what: null, none: 'No activity yet.', columns: [
        { id: 'at', name: 'Time', cell: (w) => stamp(w.at) }, { id: 'who', name: 'Person', cell: (w) => w.who }, { id: 'app', name: 'App', cell: (w) => APPS[w.source] },
        { id: 'driver', name: 'Driver', cell: (w) => link(`/driver/${encodeURIComponent(w.driverUid)}`, { class: 'name' }, w.driver) }, { id: 'what', name: 'Action', cell: (w) => lineText(w) }] })),
  ];
}

export const overview = { id: 'overview', nav: '/', topics: ['board', 'fleet', 'team', 'tools'], title: () => 'Overview', load, view, fresh: () => !data, live: (message) => { if (message.topic === 'queue' && message.now === null) reload(); return false; } };
