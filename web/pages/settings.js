import { ago, bytes, clock, full, h, plural, stamp } from '../ui.js';
import { act, api, app, ask, draw, toast } from '../store.js';
import { officeText, syncNow } from './team.js';
import { grid, heading, modal } from '../grid.js';

const LIST_EVERY = [[30, 'Every 30 minutes'], [60, 'Every hour'], [120, 'Every 2 hours'], [180, 'Every 3 hours'], [360, 'Every 6 hours'], [720, 'Every 12 hours'], [1440, 'Once a day'], [0, 'Only by hand']];
let data = null;
let build = null;
let passwordOpen = false;
let problem = '';
let officeOpen = false;
let officeBusy = false;
const testing = new Set(); // logins being tested now

async function load() {
  data = await api('GET', '/server');
  build = data.build;
}
const reload = async () => { await load(); draw(); };

const browser = (agent) => {
  const name = /Edg\//.test(agent) ? 'Edge' : /OPR\//.test(agent) ? 'Opera' : /Firefox\//.test(agent) ? 'Firefox' : /Chrome\//.test(agent) ? 'Chrome' : /Safari\//.test(agent) ? 'Safari' : 'A script';
  const system = /Windows/.test(agent) ? ' on Windows' : /Android/.test(agent) ? ' on Android' : /iPhone|iPad/.test(agent) ? ' on iPhone' : /Mac OS/.test(agent) ? ' on Mac' : /Linux/.test(agent) ? ' on Linux' : '';
  return name + system;
};
const row = (title, text, ...control) => h('li', { key: title }, h('div', {}, h('h3', {}, title), h('p', { class: 'soft' }, text)), h('div', { class: 'control' }, control));
const group = (title, ...rows) => h('section', { class: 'panel', key: title }, h('h2', {}, title), h('ul', { class: 'settings' }, rows));

function passwordForm() {
  return h('form', { class: 'form', onsubmit: async (event) => {
    event.preventDefault();
    const { current, next } = event.target.elements;
    try {
      await api('POST', '/password', { current: current.value, next: next.value });
      passwordOpen = false;
      await act(async () => null, 'Password changed. Other browsers were signed out.', reload);
    } catch (err) {
      problem = err.message;
      draw();
    }
  } }, h('label', {}, 'Password now', h('input', { type: 'password', name: 'current', required: true, autocomplete: 'current-password' })), h('label', {}, 'New password, at least 12 characters', h('input', { type: 'password', name: 'next', required: true, minlength: 12, autocomplete: 'new-password' })), h('p', { class: 'error', role: 'alert' }, problem), h('div', { class: 'actions' }, h('button', { class: 'main' }, 'Change password'), h('button', { type: 'button', onclick: () => { passwordOpen = false; draw(); } }, 'Cancel')));
}

function officeForm(o) {
  const close = () => { officeOpen = false; problem = ''; draw(); };
  return h('form', { class: 'form', onsubmit: async (event) => {
    event.preventDefault();
    const { url, key } = event.target.elements;
    officeBusy = true;
    problem = '';
    draw();
    try {
      const reply = await api('PUT', '/office', { url: url.value, key: key.value });
      officeOpen = false;
      toast(`Connected. ${plural(reply.found, 'employee')} in the office, ${plural(reply.added, 'new person', 'new people')} added to the team.`);
    } catch (err) {
      problem = err.message;
    }
    officeBusy = false;
    await reload();
  } }, h('label', {}, 'Address of the office site', h('input', { type: 'url', name: 'url', required: true, init: o.url, placeholder: 'https://', autocomplete: 'off' })),
  h('label', {}, 'API key', h('input', { type: 'password', name: 'key', required: true, minlength: 16, autocomplete: 'off', spellcheck: 'false' })),
  h('p', { class: 'soft' }, 'Create it on the office site under Settings, API Keys. A login token also works, but only until that login ends.'),
  problem && h('p', { class: 'error', role: 'alert' }, problem), h('div', { class: 'actions' }, h('button', { class: 'main', disabled: officeBusy }, officeBusy ? 'Checking…' : 'Connect'), h('button', { type: 'button', onclick: close }, 'Cancel')));
}
const officeGroup = (o) => group('Office',
  row('Employees from the office site', o.connected ? [h('span', { class: o.error ? 'bad' : null }, `${officeText(o)}.`), ' New employees are added to the team every 30 minutes. Nobody is removed or renamed.'] : 'Adds new employees to the team with their name, operator ID and internal ID.',
    o.connected && h('button', { type: 'button', disabled: o.running, onclick: () => syncNow(reload) }, 'Sync now'), !officeOpen && h('button', { type: 'button', class: o.connected ? null : 'main', onclick: () => { officeOpen = true; passwordOpen = false; problem = ''; draw(); } }, o.connected ? 'Change key' : 'Connect'),
    o.connected && h('button', { type: 'button', class: 'plain danger', onclick: async () => { if (await ask('Disconnect the office site?', 'New employees are not added any more. Everyone on the team stays.', 'Disconnect')) act(() => api('DELETE', '/office'), 'The office site is disconnected.', reload); } }, 'Disconnect')),
  officeOpen && h('li', { key: 'officeform' }, officeForm(o)),
  o.connected && o.differs.length > 0 && row('Different in the office', h('span', {}, o.differs.map((line) => h('span', { key: line, class: 'block' }, line)))),
  o.connected && o.skipped > 0 && row('Removed here', `${plural(o.skipped, 'person', 'people')} you removed from the team ${o.skipped === 1 ? 'is' : 'are'} not added again.`, h('button', { type: 'button', onclick: () => act(() => api('DELETE', '/office/skipped'), 'They can be added again.', reload) }, 'Add them again')));

let restoring = null; // the picked backup: { file, found, now }
let restoreBusy = false;
async function pickBackup(event) {
  const [file] = event.target.files;
  event.target.value = '';
  if (!file) return;
  restoreBusy = true;
  draw();
  try {
    restoring = { file, ...(await api('POST', '/restore', file)) };
  } catch (err) {
    toast(err.message, { bad: true });
  }
  restoreBusy = false;
  draw();
}
async function restoreNow() {
  restoreBusy = true;
  draw();
  await act(() => api('POST', '/restore?go=1', restoring.file), 'The backup is restored. The data from before is saved as the newest backup.', async () => { restoring = null; await reload(); });
  restoreBusy = false;
  draw();
}
const IN_BACKUP = [['people', 'People on the team'], ['drivers', 'Drivers'], ['problems', 'Open problems'], ['notes', 'Notes'], ['buttons', 'Copy buttons'], ['tools', 'Extension tools']];
function restoreWindow() {
  const { file, found, now } = restoring;
  const close = () => { if (!restoreBusy) { restoring = null; draw(); } };
  return modal('restore', 'Restore this backup?', close,
    h('p', {}, `${file.name}. ${found.lastAt ? `The last work in it is from ${full(found.lastAt)}.` : 'There is no work in it yet.'}`),
    h('div', { class: 'panel' }, grid({ id: 'restore', what: null, rows: IN_BACKUP.map(([id, name]) => ({ id, name })), columns: [
      { id: 'name', name: '', cell: (r) => r.name }, { id: 'now', name: 'Now', num: true, plain: true, value: (r) => now[r.id] }, { id: 'found', name: 'In the backup', num: true, plain: true, value: (r) => found[r.id] }] })),
    h('p', {}, 'All data on the server, the extension tools too, is replaced for the whole team, and work done after this backup is gone. Today\'s data is saved as a backup first, so you can go back.'),
    h('p', { class: 'soft' }, 'Your admin password stays the same and you stay signed in.'),
    h('div', { class: 'actions' }, h('button', { type: 'button', class: 'danger', disabled: restoreBusy, onclick: restoreNow }, restoreBusy ? 'Restoring…' : 'Replace all data'), h('button', { type: 'button', disabled: restoreBusy, onclick: close }, 'Cancel')));
}

// One after another, so Rtelogs is not asked for everyone at once.
async function testLogins(emails) {
  const waiting = emails.filter((email) => !testing.has(email));
  for (const email of waiting) testing.add(email);
  draw();
  for (const email of waiting) {
    try {
      await api('POST', '/login-test', { email });
    } catch (err) {
      toast(err.message, { bad: true });
    }
    testing.delete(email);
    await reload().catch(() => draw());
  }
}
const loginColumns = [
  { id: 'name', name: 'Person', value: (s) => s.name || s.email, cell: (s) => [h('b', {}, s.name || s.email), s.name && h('p', { class: 'sub' }, s.email)] },
  { id: 'sent', name: 'Login received', down: true, value: (s) => s.updated_at, cell: (s) => stamp(s.updated_at) },
  { id: 'state', name: 'Login', value: (s) => (s.expired_at ? 'Expired' : 'Working'), cell: (s) => h('span', { class: s.expired_at ? 'bad' : null }, s.expired_at ? 'Expired' : 'Working') },
  { id: 'companies', name: 'Companies', num: true, down: true, value: (s) => s.test?.companies ?? null },
  { id: 'tested', name: 'Last test', down: true, value: (s) => s.test?.at, cell: (s) => (testing.has(s.email) ? 'Testing…' : [stamp(s.test?.at), s.test?.error && h('p', { class: 'sub bad' }, s.test.error)]) },
  { id: 'do', name: '', class: 'do', cell: (s) => h('button', { type: 'button', disabled: testing.has(s.email), 'aria-label': `Test the login of ${s.name || s.email}`, onclick: () => testLogins([s.email]) }, 'Test') },
];
const loginsPanel = (signIns) => h('section', { class: 'panel', key: 'logins' },
  h('div', { class: 'panelhead' }, h('h2', {}, 'Rtelogs logins from the extension'), signIns.length > 1 && h('button', { type: 'button', disabled: testing.size > 0, onclick: () => testLogins(signIns.map((s) => s.email)) }, 'Test all')),
  h('p', { class: 'soft' }, 'Test asks Rtelogs whether the login still works and how many active companies it can open.'),
  grid({ id: 'logins', keyOf: (s) => s.email, columns: loginColumns, rows: signIns, sort: 'name', what: ['login'], none: 'No logins yet. They arrive by themselves when someone opens Rtelogs with the extension.' }));

function view() {
  const { list, builds, autoCheck, backups, sessions, signIns, portalAccount } = data;
  const setTheme = (value) => { if (value) localStorage.theme = value; else delete localStorage.theme; applyTheme(); draw(); };
  const working = signIns.filter((s) => !s.expired_at);
  const others = sessions.filter((s) => !s.current);
  const listText = build.running ? `Updating now${build.total ? `: company ${build.done} of ${build.total}` : ''}…` : list ? `Updated ${ago(list.builtAt)}.${data.listEvery ? '' : ' It only updates when you press Update now.'}` : 'Not loaded yet.';
  return [
    heading('Settings'),
    !data.accessKey && h('p', { class: 'notice' }, 'Anyone who can reach this server over the network can read your driver list, copy menu and tools without a password. This matters if the server is open to the internet.'),
    group('Rtelogs',
      row('Rtelogs login used by the server', working.length ? 'The server needs one person\'s Rtelogs login to read drivers and logs. People are added here by themselves when they open Rtelogs with the extension.' : 'Nobody is connected. Someone on your team has to open Rtelogs with the extension once.',
        working.length > 0 && h('select', { 'aria-label': 'Which login the server uses', value: portalAccount || '', onchange: (event) => act(() => api('PUT', '/portal-account', { email: event.target.value || null }), 'Saved.', reload) }, h('option', { value: '' }, `Newest (${working[0].name || working[0].email})`), signIns.map((s) => h('option', { key: s.email, value: s.email }, `${s.name || s.email}${s.expired_at ? ' (expired)' : ''}`)))),
      row('Driver list', [listText, builds[0]?.error && h('span', { class: 'bad' }, ` The last update failed: ${builds[0].error}`), builds[0]?.skipped > 0 && ` ${plural(builds[0].skipped, 'company', 'companies')} did not answer and kept their old drivers.`], h('select', { 'aria-label': 'How often the driver list updates', value: String(data.listEvery), onchange: (event) => act(() => api('PUT', '/list-every', { minutes: Number(event.target.value) }), 'Saved.', reload) }, LIST_EVERY.map(([minutes, name]) => h('option', { value: String(minutes), key: minutes }, name))), h('button', { type: 'button', disabled: build.running || !working.length, onclick: () => act(() => api('POST', '/list')) }, 'Update now')),
      row('Check all logs every day', 'The server looks for log problems by itself, so Log problems is up to date when your team starts.',
        h('select', { 'aria-label': 'Time of the daily check', disabled: !autoCheck.on, value: String(autoCheck.hour), onchange: (event) => act(() => api('PUT', '/auto-check', { on: autoCheck.on, hour: Number(event.target.value) }), 'Saved.', reload) }, Array.from({ length: 24 }, (_, i) => h('option', { value: String(i), key: i }, `at ${clock(new Date().setHours(i, 0, 0, 0))}`))),
        h('input', { type: 'checkbox', role: 'switch', checked: autoCheck.on, 'aria-label': 'Check all logs every day', onchange: (event) => act(() => api('PUT', '/auto-check', { on: event.target.checked, hour: autoCheck.hour }), event.target.checked ? `Logs are checked every day at ${clock(new Date().setHours(autoCheck.hour, 0, 0, 0))}.` : 'The daily check is off.', reload) }))),
    loginsPanel(signIns),
    officeGroup(data.office),
    group('Admin access',
      row('Password', 'Used to open this console.', !passwordOpen && h('button', { type: 'button', onclick: () => { passwordOpen = true; officeOpen = false; problem = ''; draw(); } }, 'Change password'), h('button', { type: 'button', onclick: async () => { await api('POST', '/logout').catch(() => {}); app.signedIn = false; app.start(); } }, 'Sign out')),
      passwordOpen && h('li', { key: 'form' }, passwordForm()),
      others.length > 0 && row('Other browsers signed in', others.map((s) => h('span', { key: s.id, class: 'browser' }, h('span', {}, `${browser(s.agent || '')}, ${ago(s.seenAt)}`), h('button', { type: 'button', class: 'text', onclick: () => act(() => api('DELETE', `/sessions/${s.id}`), 'That browser was signed out.', reload) }, 'Sign it out')))),
      row('Appearance', 'Light or dark.', h('div', { class: 'tabs', role: 'group', 'aria-label': 'Appearance' }, [['', 'System'], ['light', 'Light'], ['dark', 'Dark']].map(([value, name]) => h('button', { type: 'button', key: name, 'aria-pressed': String((localStorage.theme || '') === value), onclick: () => setTheme(value) }, name))))),
    group('Backups',
      row('Database backup', [backups.length ? `Last one: ${full(backups[0].at)}. ` : 'None yet. ', 'Made every day by itself. The last 14 are kept on this computer.'], backups.length > 0 && h('a', { class: 'button', href: `/api/admin/backups/${backups[0].name}`, download: backups[0].name }, `Download (${bytes(backups[0].size)})`), h('label', { class: 'button' }, restoreBusy && !restoring ? 'Checking…' : 'Upload backup', h('input', { type: 'file', accept: '.db', class: 'away', disabled: restoreBusy, onchange: pickBackup })), h('button', { type: 'button', onclick: () => act(() => api('POST', '/backups'), 'Backup made.', reload) }, 'Back up now'))),
    restoring && restoreWindow(),
  ];
}
export const applyTheme = () => { document.documentElement.style.colorScheme = localStorage.theme || ''; };
applyTheme();

export const settings = {
  id: 'settingspage', nav: '/settings', topics: ['server', 'fleet', 'team'], title: () => 'Settings', load, view,
  live(message) {
    if (message.topic !== 'build') return false;
    build = message;
    if (!message.running) reload();
    return true;
  },
};
