import { ago, bytes, clock, full, h, plural, when } from '../ui.js';
import { act, api, app, ask, draw, undo } from '../store.js';

let data = null;
let log = [];
let more = false;
let search = '';
let build = null;
let passwordOpen = false;
let problem = '';

async function loadLog(before = '') {
  const reply = await api('GET', `/log?search=${encodeURIComponent(search)}&before=${before}`);
  log = before ? [...log, ...reply.log] : reply.log;
  more = reply.log.length === 60;
}
async function load() {
  [data] = await Promise.all([api('GET', '/server'), loadLog()]);
  build = data.build;
}
const reload = async () => { await load(); draw(); };
let timer;
const searchLog = (text) => { search = text; clearTimeout(timer); timer = setTimeout(async () => { await loadLog(); draw(); }, 200); draw(); };

const browser = (agent) => {
  const name = /Edg\//.test(agent) ? 'Edge' : /OPR\//.test(agent) ? 'Opera' : /Firefox\//.test(agent) ? 'Firefox' : /Chrome\//.test(agent) ? 'Chrome' : /Safari\//.test(agent) ? 'Safari' : 'A script';
  const system = /Windows/.test(agent) ? ' on Windows' : /Android/.test(agent) ? ' on Android' : /iPhone|iPad/.test(agent) ? ' on iPhone' : /Mac OS/.test(agent) ? ' on Mac' : /Linux/.test(agent) ? ' on Linux' : '';
  return name + system;
};
const row = (title, text, ...control) => h('li', { key: title }, h('div', {}, h('h3', {}, title), h('p', { class: 'soft' }, text)), h('div', { class: 'control' }, control));
const group = (title, ...rows) => h('section', { class: 'card', key: title }, h('h2', {}, title), h('ul', { class: 'settings' }, rows));

function passwordForm() {
  return h('form', { class: 'fields', onsubmit: async (event) => {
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

// "check-locations" -> "Check Locations"; the same change many times is one line.
const pretty = (text) => (/^[a-z]+(-[a-z]+)+$/.test(text) ? text.replace(/-/g, ' ').replace(/\b[a-z]/g, (c) => c.toUpperCase()) : text);
function grouped() {
  const out = [];
  for (const l of log) {
    const last = out.at(-1);
    if (last && !l.can_undo && !last.can_undo && ['who', 'what', 'target'].every((key) => last[key] === l[key])) last.times += 1;
    else out.push({ ...l, times: 1 });
  }
  return out;
}

function view() {
  const { list, builds, autoCheck, backups, sessions, signIns, portalAccount } = data;
  const setTheme = (value) => { if (value) localStorage.theme = value; else delete localStorage.theme; applyTheme(); draw(); };
  const working = signIns.filter((s) => !s.expired_at);
  const others = sessions.filter((s) => !s.current);
  const listText = build.running ? `Updating now${build.total ? `: company ${build.done} of ${build.total}` : ''}…` : list ? `Updated ${ago(list.builtAt)}. It updates by itself every 6 hours.` : 'Not loaded yet.';
  return [
    h('div', { class: 'top' }, h('h1', {}, 'Settings')),
    !data.accessKey && h('p', { class: 'warning' }, 'Anyone who can reach this server over the network can read your team list and driver list without a password. This matters if the server is open to the internet.'),
    group('Rtelogs',
      row('Which login the server uses', working.length ? 'The server needs one person\'s Rtelogs login to read drivers and logs. People are added here by themselves when they open Rtelogs with the extension.' : 'Nobody is connected. Someone on your team has to open Rtelogs with the extension once.',
        working.length > 0 && h('select', { 'aria-label': 'Which login the server uses', value: portalAccount || '', onchange: (event) => act(() => api('PUT', '/portal-account', { email: event.target.value || null }), 'Saved.', reload) }, h('option', { value: '' }, `Newest (${working[0].name || working[0].email})`), signIns.map((s) => h('option', { key: s.email, value: s.email }, `${s.name || s.email}${s.expired_at ? ' (expired)' : ''}`)))),
      row('Driver list', [listText, builds[0]?.error && h('span', { class: 'badtext' }, ` The last update failed: ${builds[0].error}`), builds[0]?.skipped > 0 && ` ${plural(builds[0].skipped, 'company', 'companies')} did not answer and kept their old drivers.`], h('button', { type: 'button', disabled: build.running || !working.length, onclick: () => act(() => api('POST', '/list')) }, 'Update now')),
      row('Check all logs every day', 'The server looks for log problems by itself, so the list is ready on Home when your team starts.',
        h('select', { 'aria-label': 'Time of the daily check', disabled: !autoCheck.on, value: String(autoCheck.hour), onchange: (event) => act(() => api('PUT', '/auto-check', { on: autoCheck.on, hour: Number(event.target.value) }), 'Saved.', reload) }, Array.from({ length: 24 }, (_, i) => h('option', { value: String(i), key: i }, `at ${clock(new Date().setHours(i, 0, 0, 0))}`))),
        h('input', { type: 'checkbox', role: 'switch', checked: autoCheck.on, 'aria-label': 'Check all logs every day', onchange: (event) => act(() => api('PUT', '/auto-check', { on: event.target.checked, hour: autoCheck.hour }), event.target.checked ? `Logs are checked every day at ${clock(new Date().setHours(autoCheck.hour, 0, 0, 0))}.` : 'The daily check is off.', reload) }))),
    group('This page',
      row('Password', 'The password to open this page.', !passwordOpen && h('button', { type: 'button', onclick: () => { passwordOpen = true; problem = ''; draw(); } }, 'Change password'), h('button', { type: 'button', onclick: async () => { await api('POST', '/logout').catch(() => {}); app.signedIn = false; app.start(); } }, 'Sign out')),
      passwordOpen && h('li', { key: 'form' }, passwordForm()),
      others.length > 0 && row('Other browsers signed in', others.map((s) => h('span', { key: s.id, class: 'browser' }, `${browser(s.agent || '')}, ${ago(s.seenAt)} `, h('button', { type: 'button', class: 'text', onclick: () => act(() => api('DELETE', `/sessions/${s.id}`), 'That browser was signed out.', reload) }, 'Sign it out')))),
      row('Colours', 'Light or dark page.', h('div', { class: 'tabs', role: 'group', 'aria-label': 'Colours' }, [['', 'Same as Windows'], ['light', 'Light'], ['dark', 'Dark']].map(([value, name]) => h('button', { type: 'button', key: name, 'aria-pressed': String((localStorage.theme || '') === value), onclick: () => setTheme(value) }, name))))),
    group('Backup',
      row('Copy of all data', [backups.length ? `Last one: ${full(backups[0].at)}. ` : 'None yet. ', 'Made every day by itself. The last 14 are kept on this computer.'], backups.length > 0 && h('a', { class: 'button', href: `/api/admin/backups/${backups[0].name}`, download: backups[0].name }, `Download (${bytes(backups[0].size)})`), h('button', { type: 'button', onclick: () => act(() => api('POST', '/backups'), 'Backup made.', reload) }, 'Back up now'))),
    h('section', { class: 'card changes' }, h('div', { class: 'cardhead' }, h('div', {}, h('h2', {}, 'History'), h('p', { class: 'soft' }, 'Everything that was changed on this page. Most changes can be undone.')), h('input', { type: 'search', placeholder: 'Search the history', 'aria-label': 'Search the history', value: search, oninput: (event) => searchLog(event.target.value) })),
      h('ul', {}, grouped().map((l) => h('li', { key: l.id, class: l.undone_at ? 'undone' : null }, when(l.at), h('div', {}, h('p', {}, `${l.what} `, h('b', {}, pretty(l.target)), l.times > 1 && ` (${l.times} times)`), l.detail && l.detail !== 'From the old server' && h('p', { class: 'soft' }, l.detail)),
        l.undone_at ? h('span', { class: 'soft' }, 'Undone') : l.can_undo ? h('button', { type: 'button', onclick: async () => { if (await ask('Undo this change?', `${l.what} ${l.target}. Later changes stay as they are.`, 'Undo', false)) undo(l.id); } }, 'Undo') : null))),
      !log.length && h('p', { class: 'soft' }, search ? 'Nothing matches.' : 'Nothing has changed yet.'), more && h('button', { type: 'button', onclick: async () => { await loadLog(log.at(-1).id); draw(); } }, 'Show older')),
  ];
}
export const applyTheme = () => { document.documentElement.style.colorScheme = localStorage.theme || ''; };
applyTheme();

export const settings = {
  id: 'settingspage', nav: '/settings', topics: ['server', 'fleet'], title: () => 'Settings', load, view,
  live(message) {
    if (message.topic !== 'build') return false;
    build = message;
    if (!message.running) reload();
    return true;
  },
};
