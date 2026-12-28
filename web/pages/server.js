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
const block = (title, ...content) => h('section', { class: 'block', key: title }, h('h2', {}, title), content);

function view() {
  const { list, builds, autoCheck, backups, sessions, signIns, portalAccount } = data;
  const setTheme = (value) => { if (value) localStorage.theme = value; else delete localStorage.theme; applyTheme(); draw(); };
  const good = signIns.filter((s) => !s.expired_at);
  return [
    h('div', { class: 'top' }, h('div', {}, h('h1', {}, 'Server'), h('p', { class: 'facts' }, h('span', {}, `Running since ${full(data.startedAt)}`), h('span', {}, `Database ${bytes(data.dbSize)}`), h('span', {}, data.accessKey ? 'Access key is on' : 'No access key: anyone who can reach this server can read the tools and lists')))),
    h('div', { class: 'blocks' },
      block('Driver list',
        h('p', {}, build.running ? `Reading ${build.total ? `company ${build.done} of ${build.total}` : 'the companies'}…` : list ? ['Updated ', when(list.builtAt), '. It refreshes every 6 hours.'] : 'Not loaded yet.'), build.running && build.total > 0 && h('progress', { max: build.total, value: build.done }),
        builds[0]?.error && h('p', { class: 'warning' }, `The last update failed: ${builds[0].error}`), builds[0]?.skipped > 0 && h('p', { class: 'warning' }, `${plural(builds[0].skipped, 'company', 'companies')} did not answer and kept the old drivers.`),
        h('button', { type: 'button', disabled: build.running || !good.length, onclick: () => act(() => api('POST', '/list')) }, 'Update now')),
      block('Rtelogs sign-in',
        h('p', {}, good.length ? 'The server reads Rtelogs as one of these people. If a sign-in expires it uses the next one.' : 'Nobody is signed in. It happens by itself when someone on the team opens Rtelogs with the extension.'),
        good.length > 0 && h('select', { 'aria-label': 'Account the server uses', value: portalAccount || '', onchange: (event) => act(() => api('PUT', '/portal-account', { email: event.target.value || null }), 'Saved.', reload) }, h('option', { value: '' }, 'Newest sign-in'), signIns.map((s) => h('option', { key: s.email, value: s.email }, `${s.email}${s.expired_at ? ' (expired)' : ''}`)))),
      block('Daily fleet check',
        h('p', {}, 'The server can check every driver\'s log by itself once a day, so problems are waiting when the team starts.'),
        h('label', { class: 'check' }, h('input', { type: 'checkbox', role: 'switch', checked: autoCheck.on, onchange: (event) => act(() => api('PUT', '/auto-check', { on: event.target.checked, hour: autoCheck.hour }), event.target.checked ? 'The daily check is on.' : 'The daily check is off.', reload) }), 'Every day at'),
        h('select', { 'aria-label': 'Hour of the daily check', value: String(autoCheck.hour), onchange: (event) => act(() => api('PUT', '/auto-check', { on: autoCheck.on, hour: Number(event.target.value) }), 'Saved.', reload) }, Array.from({ length: 24 }, (_, i) => h('option', { value: String(i), key: i }, clock(new Date().setHours(i, 0, 0, 0)))))),
      block('Backups',
        h('p', {}, 'Made every day, the last 14 are kept.'),
        h('ul', { class: 'plain' }, backups.slice(0, 5).map((b) => h('li', { key: b.name }, h('a', { href: `/api/admin/backups/${b.name}`, download: b.name }, full(b.at)), h('span', { class: 'soft' }, ` ${bytes(b.size)}`)))),
        h('button', { type: 'button', onclick: () => act(() => api('POST', '/backups'), 'Backup made.', reload) }, 'Back up now')),
      block('Signed-in browsers',
        h('ul', { class: 'plain' }, sessions.map((s) => h('li', { key: s.id }, h('span', {}, browser(s.agent || '')), h('span', { class: 'soft' }, s.current ? ' this one' : ` ${ago(s.seenAt)}`), !s.current && h('button', { type: 'button', class: 'text', onclick: () => act(() => api('DELETE', `/sessions/${s.id}`), 'Signed out.', reload) }, 'Sign out')))),
        h('div', { class: 'actions' }, h('button', { type: 'button', onclick: async () => { await api('POST', '/logout').catch(() => {}); app.signedIn = false; app.start(); } }, 'Sign out here'), h('button', { type: 'button', 'aria-expanded': String(passwordOpen), onclick: () => { passwordOpen = !passwordOpen; problem = ''; draw(); } }, 'Change password')),
        passwordOpen && h('form', { class: 'fields', onsubmit: async (event) => {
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
        } }, h('label', {}, 'Current password', h('input', { type: 'password', name: 'current', required: true, autocomplete: 'current-password' })), h('label', {}, 'New password', h('input', { type: 'password', name: 'next', required: true, minlength: 12, autocomplete: 'new-password' })), h('p', { class: 'error', role: 'alert' }, problem), h('button', { class: 'main' }, 'Change it'))),
      block('Look', h('div', { class: 'tabs', role: 'group', 'aria-label': 'Look' }, [['', 'Same as Windows'], ['light', 'Day'], ['dark', 'Night']].map(([value, name]) => h('button', { type: 'button', key: name, 'aria-pressed': String((localStorage.theme || '') === value), onclick: () => setTheme(value) }, name))))),
    h('section', { class: 'changes' }, h('div', { class: 'sectionhead' }, h('h2', {}, 'Every change'), h('input', { type: 'search', placeholder: 'Search changes', 'aria-label': 'Search changes', value: search, oninput: (event) => searchLog(event.target.value) })),
      h('ul', {}, log.map((l) => h('li', { key: l.id, class: l.undone_at ? 'undone' : null }, when(l.at), h('p', {}, h('b', {}, l.who), ` ${l.what[0].toLowerCase()}${l.what.slice(1)} `, l.target, l.detail && h('span', { class: 'soft' }, ` ${l.detail}`)),
        l.undone_at ? h('span', { class: 'soft' }, 'Undone') : l.can_undo ? h('button', { type: 'button', onclick: async () => { if (await ask('Undo this change?', `${l.what} ${l.target}. Later changes stay as they are.`, 'Undo', false)) undo(l.id); } }, 'Undo') : null))),
      !log.length && h('p', { class: 'empty small' }, search ? 'No change matches.' : 'Nothing has changed yet.'), more && h('button', { type: 'button', onclick: async () => { await loadLog(log.at(-1).id); draw(); } }, 'Show older')),
  ];
}
export const applyTheme = () => { document.documentElement.style.colorScheme = localStorage.theme || ''; };
applyTheme();

export const server = {
  id: 'server', nav: '/server', topics: ['server', 'fleet'], title: () => 'Server', load, view,
  live(message) {
    if (message.topic !== 'build') return false;
    build = message;
    if (!message.running) reload();
    return true;
  },
};
