// The one table used everywhere: sorting, pages, ticking rows, and export.
import { h, number, plural } from './ui.js';
import { draw } from './store.js';

const states = new Map();
export const firstPage = (id) => { const s = states.get(id); if (s) s.page = 0; };
const stateOf = (id, sort, down) => {
  if (!states.has(id)) states.set(id, { sort, down, page: 0, picked: new Set() });
  return states.get(id);
};
const words = new Intl.Collator('en', { numeric: true, sensitivity: 'base' });
const isEmpty = (value) => value === null || value === undefined || value === '';

function sorted(rows, column, down) {
  if (!column) return rows;
  const keys = new Map(rows.map((row) => [row, column.value(row)]));
  return [...rows].sort((a, b) => {
    const [x, y] = [keys.get(a), keys.get(b)];
    if (isEmpty(x) || isEmpty(y)) return isEmpty(x) - isEmpty(y); // empty ones last, both ways
    const order = typeof x === 'number' && typeof y === 'number' ? x - y : words.compare(x, y);
    return down ? -order : order;
  });
}

const tick = (label, props) => h('input', { type: 'checkbox', 'aria-label': label, ...props });

// columns: { id, name, value(row), cell(row), num, down, group, class, plain }
// bulk(rows, clear) draws the buttons shown while rows are ticked.
export function grid({ id, columns, rows, keyOf = (row) => row.id, sort = null, down = false, size = 50, none = 'Nothing to show.', bulk = null, what = ['row'] }) {
  const state = stateOf(id, sort, down);
  const shownColumns = columns.filter(Boolean);
  const pages = Math.max(1, Math.ceil(rows.length / size));
  const page = Math.min(state.page, pages - 1);
  const shown = sorted(rows, shownColumns.find((c) => c.id === state.sort), state.down).slice(page * size, (page + 1) * size);
  const picked = bulk ? rows.filter((row) => state.picked.has(keyOf(row))) : [];
  const pick = (list, on) => { for (const row of list) state.picked[on ? 'add' : 'delete'](keyOf(row)); draw(); };
  const clear = () => { state.picked.clear(); draw(); };
  const order = (c) => {
    if (state.sort === c.id) state.down = !state.down;
    else Object.assign(state, { sort: c.id, down: Boolean(c.down) });
    state.page = 0;
    draw();
  };
  const cls = (c) => [c.num && 'num', c.class].filter(Boolean).join(' ') || null;
  const groups = [];
  for (const c of shownColumns) {
    if (groups.at(-1)?.name === (c.group || '')) groups.at(-1).n += 1;
    else groups.push({ name: c.group || '', n: 1 });
  }
  const step = (n) => { state.page = page + n; draw(); document.querySelector(`#grid-${id} .scroll`).scrollTop = 0; };

  return h('div', { class: 'gridbox', key: `grid-${id}`, id: `grid-${id}` },
    picked.length > 0 && h('div', { class: 'bulk', role: 'toolbar', 'aria-label': 'Selected rows' }, h('b', {}, `${number(picked.length)} selected`), bulk(picked, clear),
      picked.length < rows.length && h('button', { type: 'button', class: 'plain', onclick: () => pick(rows, true) }, `Select all ${number(rows.length)}`), h('button', { type: 'button', class: 'plain', onclick: clear }, 'Clear')),
    h('div', { class: 'scroll' }, h('table', { class: 'grid' },
      h('thead', {}, groups.length > 1 && h('tr', { class: 'groups' }, bulk && h('th', { class: 'tick' }), groups.map((g, i) => h('th', { key: i, colspan: g.n, scope: 'colgroup', class: i ? 'edge' : null }, g.name))),
        h('tr', {}, bulk && h('th', { class: 'tick' }, tick('Select this page', { checked: shown.length > 0 && shown.every((row) => state.picked.has(keyOf(row))), onchange: (event) => pick(shown, event.target.checked) })),
          shownColumns.map((c) => h('th', { key: c.id, class: cls(c), scope: 'col', 'aria-sort': state.sort === c.id ? (state.down ? 'descending' : 'ascending') : null },
            c.value && !c.plain ? h('button', { type: 'button', class: 'sort', onclick: () => order(c) }, c.name) : c.name)))),
      h('tbody', {}, shown.map((row) => { const key = keyOf(row); const on = state.picked.has(key); return h('tr', { key, class: bulk && on ? 'on' : null },
        bulk && h('td', { class: 'tick' }, tick('Select this row', { checked: on, onchange: (event) => pick([row], event.target.checked) })),
        shownColumns.map((c) => h('td', { key: c.id, class: cls(c) }, c.cell ? c.cell(row) : isEmpty(c.value(row)) ? h('span', { class: 'soft' }, '–') : typeof c.value(row) === 'number' ? number(c.value(row)) : c.value(row)))); }))),
    !rows.length && h('p', { class: 'none' }, none)),
    rows.length > 0 && what && h('div', { class: 'pager' }, h('span', {}, pages > 1 ? `${number(page * size + 1)} to ${number(page * size + shown.length)} of ${plural(rows.length, ...what)}` : plural(rows.length, ...what)),
      pages > 1 && h('div', {}, h('button', { type: 'button', disabled: page === 0, onclick: () => step(-1) }, 'Previous'), h('button', { type: 'button', disabled: page >= pages - 1, onclick: () => step(1) }, 'Next'))));
}

export function exportCsv(name, columns, rows) {
  const cell = (value) => {
    let text = isEmpty(value) ? '' : String(value);
    if (/^[=+\-@\t\r]/.test(text) && typeof value !== 'number') text = `'${text}`; // spreadsheets would run it as a formula
    return /[",\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
  };
  const list = columns.filter((c) => c && (c.csv || c.value));
  const lines = [list.map((c) => cell(c.group ? `${c.group} ${c.name}` : c.name)), ...rows.map((row) => list.map((c) => cell((c.csv || c.value)(row))))];
  const url = URL.createObjectURL(new Blob([`\ufeff${lines.map((line) => line.join(',')).join('\r\n')}`], { type: 'text/csv' }));
  Object.assign(document.createElement('a'), { href: url, download: `${name}-${new Date().toLocaleDateString('en-CA')}.csv` }).click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

// ---- Above a table ------------------------------------------------------------------

export const searchBox = (placeholder, value, oninput) => h('input', { type: 'search', class: 'search', key: 'search', placeholder, 'aria-label': placeholder, value, oninput: (event) => oninput(event.target.value) });
// options: [value, text] pairs
export const choose = (name, value, options, onchange) => h('label', { class: 'choose', key: name }, h('span', {}, name), h('select', { value: String(value), onchange: (event) => onchange(event.target.value) }, options.map(([v, text]) => h('option', { key: String(v), value: String(v) }, text))));
export const tabs = (label, items, now, onpick) => h('div', { class: 'tabs', role: 'group', 'aria-label': label }, items.map(([id, name]) => h('button', { type: 'button', key: id, 'aria-pressed': String(now === id), onclick: () => onpick(id) }, name)));
export const matches = (text, ...values) => { const all = values.join(' ').toLowerCase(); return text.toLowerCase().split(/\s+/).every((word) => all.includes(word)); };

// Top of every page: where you are, what it is, what you can do.
export const heading = (title, text, ...actions) => h('header', { class: 'heading' }, h('div', {}, h('h1', {}, title), text && h('p', {}, text)), actions.some(Boolean) && h('div', { class: 'actions' }, actions));

// A window on top of the page.
export const modal = (key, title, close, ...children) => h('dialog', { class: 'modal', key, 'aria-label': title, oncancel: (event) => { event.preventDefault(); close(); } },
  h('span', { hidden: true, mount: (node) => { node.closest('dialog').showModal(); } }), h('h2', {}, title), children);

const DAY = 864e5;
const midnight = (days) => new Date(new Date().setHours(12, 0, 0, 0) - days * DAY).setHours(0, 0, 0, 0);
export const PERIODS = [['today', 'Today', 0, -1], ['yesterday', 'Yesterday', 1, 0], ['week', 'Last 7 days', 6, -1], ['month', 'Last 30 days', 29, -1]];
export const span = (period) => { const [, , first, last] = PERIODS.find(([id]) => id === period); return `from=${midnight(first)}&to=${midnight(last)}`; };
