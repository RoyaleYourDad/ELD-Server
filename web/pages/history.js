// Everything that was changed in this console, and undo.
import { h, stamp } from '../ui.js';
import { api, ask, draw, undo } from '../store.js';
import { heading, searchBox } from '../grid.js';

let log = null;
let more = false;
let search = '';
async function load(_, before = '') {
  const reply = await api('GET', `/log?search=${encodeURIComponent(search)}&before=${before}`);
  log = before ? [...log, ...reply.log] : reply.log;
  more = reply.log.length === 60;
}
let timer;
const find = (text) => { search = text; clearTimeout(timer); timer = setTimeout(async () => { await load(); draw(); }, 200); draw(); };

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

const view = () => [
  heading('Change history', 'Changes made in this console, and notes and problems changed by the team. Changes to the team, copy messages and notes can be undone.'),
  h('div', { class: 'toolbar' }, searchBox('Search the history', search, find)),
  h('div', { class: 'gridbox' }, h('div', { class: 'scroll' }, h('table', { class: 'grid' }, h('thead', {}, h('tr', {}, ['Time', 'Person', 'Change', 'Item', 'Details', ''].map((name, i) => h('th', { key: i, scope: 'col' }, name)))),
    h('tbody', {}, grouped().map((l) => h('tr', { key: l.id, class: l.undone_at ? 'undone' : null }, h('td', {}, stamp(l.at)), h('td', {}, l.who), h('td', {}, l.what, l.times > 1 && ` (${l.times} times)`), h('td', {}, pretty(l.target)), h('td', { class: 'wide soft' }, l.detail !== 'From the old server' && l.detail),
      h('td', { class: 'do' }, l.undone_at ? h('span', { class: 'soft' }, 'Undone') : l.can_undo ? h('button', { type: 'button', onclick: async () => { if (await ask('Undo this change?', `${l.what} ${l.target}. Later changes stay as they are.`, 'Undo', false)) undo(l.id); } }, 'Undo') : null))))), !log.length && h('p', { class: 'none' }, search ? 'Nothing matches.' : 'Nothing has been changed yet.')),
  more && h('div', { class: 'pager' }, h('span', {}), h('div', {}, h('button', { type: 'button', onclick: async () => { await load(null, log.at(-1).id); draw(); } }, 'Show older')))),
];

export const history = { id: 'history', fill: true, nav: '/history', topics: ['server'], title: () => 'Change history', load: () => load(), view, fresh: () => !log };
