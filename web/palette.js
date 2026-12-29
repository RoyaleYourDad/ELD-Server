// Search (Ctrl+K): any driver, company, person, message, tool or page.
import { h, icon } from './ui.js';
import { api, app, draw, go } from './store.js';

let list = null;
let text = '';
let at = 0;
const PAGES = [['Home', '/'], ['Drivers', '/drivers'], ['Team', '/team'], ['Copy messages', '/copy'], ['Extension tools', '/tools'], ['Settings', '/settings']];

export async function openPalette() {
  if (app.palette) return;
  Object.assign(app, { palette: true });
  text = '';
  at = 0;
  draw();
  const [fleet, team, copy, tools] = await Promise.all(['/fleet', '/team', '/copy', '/tools'].map((path) => api('GET', path).catch(() => null)));
  const companies = new Map((fleet?.companies || []).map((c) => [c.uid, c.name]));
  list = [
    ...PAGES.map(([name, href]) => ({ name, href, kind: 'Page' })),
    ...(team?.people || []).map((p) => ({ name: p.name, more: [p.operatorId, p.email].filter(Boolean).join(' '), href: `/team/${p.id}`, kind: 'Team' })),
    ...(fleet?.drivers || []).map((d) => ({ name: d.name, more: [d.source === 'zms' ? 'ZMS' : companies.get(d.company), d.publicId || (d.source === 'zms' && d.uid), d.username].filter(Boolean).join(' · '), href: `/driver/${encodeURIComponent(d.uid)}`, kind: 'Driver' })),
    ...(fleet?.companies || []).map((c) => ({ name: c.name, more: c.usdot ? `USDOT ${c.usdot}` : '', href: `/drivers/${encodeURIComponent(c.uid)}`, kind: 'Company' })),
    ...(copy?.templates || []).map((t) => ({ name: t.name, href: `/copy/${encodeURIComponent(t.id)}`, kind: 'Copy message' })),
    ...(tools?.tools || []).map((t) => ({ name: t.meta.name, more: t.meta.tagline, href: `/tools/${t.id}`, kind: 'Tool' })),
  ];
  draw();
}
const close = () => { app.palette = false; draw(); };

function find() {
  if (!list) return [];
  const words = text.toLowerCase().split(/\s+/).filter(Boolean);
  if (!words.length) return list.slice(0, 6);
  return list.map((item) => {
    const name = item.name.toLowerCase();
    const all = `${name} ${(item.more || '').toLowerCase()}`;
    if (!words.every((word) => all.includes(word))) return null;
    return { item, score: (name.startsWith(words[0]) ? 0 : words.every((word) => name.includes(word)) ? 1 : 2) };
  }).filter(Boolean).sort((a, b) => a.score - b.score).slice(0, 12).map(({ item }) => item);
}

export function palette() {
  const found = find();
  at = Math.min(at, Math.max(0, found.length - 1));
  const open = (item) => { close(); go(item.href); };
  return h('dialog', { class: 'palette', key: 'palette', 'aria-label': 'Find', oncancel: close, onclick: (event) => { if (event.target === event.currentTarget) close(); } },
    h('label', {}, icon('search', 18), h('input', {
      type: 'text', role: 'combobox', placeholder: 'Type a driver, company or person', autocomplete: 'off', spellcheck: 'false', value: text, 'aria-expanded': 'true', 'aria-controls': 'found', 'aria-activedescendant': found.length ? `found-${at}` : null,
      oninput: (event) => { text = event.target.value; at = 0; draw(); },
      onkeydown: (event) => {
        const step = { ArrowDown: 1, ArrowUp: -1 }[event.key];
        if (step) { event.preventDefault(); at = (at + step + found.length) % (found.length || 1); draw(); }
        if (event.key === 'Enter' && found[at]) open(found[at]);
      },
    })),
    h('ul', { id: 'found', role: 'listbox' }, found.map((item, i) => h('li', { id: `found-${i}`, role: 'option', 'aria-selected': i === at ? 'true' : 'false', onclick: () => open(item), onmousemove: () => { if (at !== i) { at = i; draw(); } } },
      h('b', {}, item.name), h('span', { class: 'soft' }, item.more), h('span', { class: 'kind' }, item.kind)))),
    list ? !found.length && h('p', { class: 'soft none' }, `Nothing matches "${text}".`) : h('p', { class: 'soft none' }, 'Loading…'));
}
// The dialog has to be opened as a modal once it is on the page.
new MutationObserver(() => {
  const node = document.querySelector('dialog.palette:not([open])');
  if (node) { node.showModal(); node.querySelector('input').focus(); }
}).observe(document.getElementById('app'), { childList: true });
