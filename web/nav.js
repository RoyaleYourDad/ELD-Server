// The sidebar: every page, how much is waiting there, and whether the two apps are connected.
import { ago, h, icon, number } from './ui.js';
import { act, api, app, draw, link, route } from './store.js';
import { openPalette } from './palette.js';

export const MENU = [
  ['Operations', [['/', 'Overview'], ['/problems', 'Log problems', 'problems'], ['/drivers', 'Drivers', 'drivers'], ['/companies', 'Companies', 'companies'], ['/activity', 'Activity'], ['/pcs', 'PCs']]],
  ['Management', [['/team', 'Team', 'people'], ['/copy', 'Copy messages'], ['/tools', 'Extension tools']]],
  ['System', [['/history', 'Change history'], ['/settings', 'Settings']]],
];
let now = null;
let open = false; // small screens only
let later = null;
export async function loadNav() {
  now = await api('GET', '/nav').catch(() => now);
  draw();
}
const TOPICS = ['board', 'fleet', 'team', 'server'];
export function navLive(message) {
  if (message.topic === 'queue' && now) now.queue = message;
  if ((TOPICS.includes(message.topic) || (message.topic === 'queue' && message.now === null)) && !later) later = setTimeout(() => { later = null; loadNav(); }, 1000);
}
export const closeNav = () => { open = false; };

const state = (good, name, text) => h('li', { class: good ? 'up' : 'down' }, h('b', {}, name), h('span', {}, text));

export function sidebar() {
  const here = route.page?.nav;
  const q = now?.queue;
  return h('aside', { class: `side ${open ? 'open' : ''}`, key: 'side' },
    h('div', { class: 'brand' }, link('/', {}, 'ELD Tools'), h('button', { type: 'button', class: 'toggle', 'aria-expanded': String(open), 'aria-label': 'Menu', onclick: () => { open = !open; draw(); } }, icon('menu', 20))),
    h('div', { class: 'sidebody' },
      h('button', { type: 'button', class: 'find', onclick: openPalette }, icon('search', 15), h('span', {}, 'Search'), h('kbd', {}, 'Ctrl K')),
      h('nav', { 'aria-label': 'Pages' }, MENU.map(([group, items]) => h('section', { key: group }, h('h2', {}, group), h('ul', {}, items.map(([href, name, count]) => h('li', { key: href },
        link(href, { 'aria-current': here === href ? 'page' : null }, h('span', {}, name), count && now && now[count] > 0 && h('span', { class: 'count' }, number(now[count]))))))))),
      h('div', { class: 'foot' },
        q && q.now !== null && h('div', { class: 'progress', role: 'status' }, h('p', {}, `Checking log ${number(q.done + 1)} of ${number(q.total)}`), h('progress', { max: q.total, value: q.done, 'aria-label': 'Logs checked' }), h('button', { type: 'button', onclick: () => act(() => api('DELETE', '/checks'), 'The check was stopped.') }, 'Stop')),
        now && h('ul', { class: 'states' }, state(now.rtelogs, 'Rtelogs', now.rtelogs ? 'Connected' : 'Not connected'), state(now.zms.last, 'ZMS', now.zms.last ? `Data ${ago(now.zms.last)}` : 'No data received'),
          now.office && state(!now.office.error, 'Office', now.office.error ? 'Sync failed' : now.office.last ? `Synced ${ago(now.office.last.at)}` : 'Connected')),
        h('button', { type: 'button', class: 'plain', onclick: async () => { await api('POST', '/logout').catch(() => {}); app.signedIn = false; app.start(); } }, 'Sign out'))));
}
