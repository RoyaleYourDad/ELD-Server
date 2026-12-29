// A small view layer: h() describes the page, sync() changes only what differs,
// so typing, focus and scrolling survive live updates.
const flat = (list, out = []) => {
  for (const child of list) {
    if (Array.isArray(child)) flat(child, out);
    else if (child !== null && child !== undefined && child !== false && child !== true && child !== '') out.push(typeof child === 'object' ? child : String(child));
  }
  return out;
};
export const h = (tag, props, ...children) => ({ tag, props: props || {}, key: props?.key, kids: flat(children) });

const SVG = 'http://www.w3.org/2000/svg';
const LIVE = new Set(['value', 'checked', 'disabled', 'open', 'selected', 'indeterminate']);

function setProp(node, name, value, old) {
  if (name === 'key' || name === 'mount' || name === 'init') return;
  if (name.startsWith('on')) {
    if (value !== old) node[name] = value || null;
  } else if (LIVE.has(name) && !(node instanceof SVGElement)) {
    const next = value ?? (name === 'value' ? '' : false);
    if (node[name] !== next) node[name] = next;
  } else if (value !== old) {
    if (value === null || value === undefined || value === false) node.removeAttribute(name);
    else node.setAttribute(name, value === true ? '' : value);
  }
}

function create(v, svg) {
  if (typeof v === 'string') return document.createTextNode(v);
  const inSvg = svg || v.tag === 'svg';
  const node = inSvg ? document.createElementNS(SVG, v.tag) : document.createElement(v.tag);
  for (const [name, value] of Object.entries(v.props)) if (name !== 'value') setProp(node, name, value);
  sync(node, v.kids, inSvg);
  if ('value' in v.props) setProp(node, 'value', v.props.value); // after the options of a select
  if ('init' in v.props) node.value = v.props.init ?? '';
  if (v.props.mount) queueMicrotask(() => { node.unmount = v.props.mount(node); });
  return node;
}

function drop({ v, node }) {
  const clean = (item) => {
    if (item.node.unmount) item.node.unmount();
    (item.node.kids_ || []).forEach(clean);
  };
  clean({ v, node });
  node.remove();
}

export function sync(parent, next, svg = false) {
  const old = parent.kids_ || [];
  const keyed = new Map(old.filter((k) => k.v.key !== undefined).map((k) => [k.v.key, k]));
  const plain = old.filter((k) => k.v.key === undefined);
  const used = new Set();
  const kids = flat(next).map((v) => {
    let match;
    if (v.key !== undefined) match = keyed.get(v.key);
    else if (typeof v === 'string') match = plain.find((k) => !used.has(k) && typeof k.v === 'string');
    else match = plain.find((k) => !used.has(k) && k.v.tag === v.tag && !k.v.props?.mount === !v.props.mount);
    if (!match || used.has(match) || match.v.tag !== v.tag) return { v, node: create(v, svg) };
    used.add(match);
    const { node } = match;
    if (typeof v === 'string') {
      if (match.v !== v) node.data = v;
    } else {
      const before = match.v.props;
      for (const name of Object.keys(before)) if (!(name in v.props)) setProp(node, name, undefined, before[name]);
      if (!v.props.mount) sync(node, v.kids, svg || v.tag === 'svg');
      for (const [name, value] of Object.entries(v.props)) setProp(node, name, value, before[name]);
    }
    return { v, node };
  });
  for (const k of old) if (!used.has(k)) drop(k);
  kids.forEach(({ node }, i) => {
    const here = parent.childNodes[i];
    if (here !== node) parent.insertBefore(node, here || null);
  });
  parent.kids_ = kids;
}

// ---- Words and numbers ------------------------------------------------------------

export const plural = (n, word, many = `${word}s`) => `${n.toLocaleString('en-US')} ${n === 1 ? word : many}`;
export const number = (n) => n.toLocaleString('en-US');
export function ago(time) {
  if (!time) return 'never';
  const minutes = Math.round((Date.now() - time) / 60000);
  if (minutes < 1) return 'just now';
  if (minutes < 60) return `${minutes} min ago`;
  const hours = Math.round(minutes / 60);
  if (hours < 24) return hours === 1 ? 'an hour ago' : `${hours} hours ago`;
  const days = Math.round(hours / 24);
  if (days === 1) return 'yesterday';
  return days < 14 ? `${days} days ago` : new Date(time).toLocaleDateString('en-US', { month: 'short', day: 'numeric' });
}
export const clock = (time) => new Date(time).toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' });
// For tables: "10:38 AM" today, "Dec 28, 4:05 PM" this year, "Dec 28, 2025" before.
export function stamp(time) {
  if (!time) return h('span', { class: 'soft' }, 'Never');
  const date = new Date(time);
  const text = time >= startOfToday() ? `Today, ${clock(time)}` : date.getFullYear() === new Date().getFullYear()
    ? `${date.toLocaleDateString('en-US', { month: 'short', day: 'numeric' })}, ${clock(time)}` : date.toLocaleDateString('en-US', { dateStyle: 'medium' });
  return h('time', { datetime: date.toISOString(), title: `${full(time)}, ${ago(time)}` }, text);
}
export const full = (time) => new Date(time).toLocaleString('en-US', { dateStyle: 'medium', timeStyle: 'short' });
export const when = (time) => h('time', { datetime: new Date(time).toISOString(), title: full(time) }, ago(time));
export const startOfToday = () => new Date().setHours(0, 0, 0, 0);
export const bytes = (n) => (n > 1e6 ? `${(n / 1e6).toFixed(1)} MB` : `${Math.max(1, Math.round(n / 1e3))} KB`);

// "today at 10:38 PM", "yesterday at …", "Dec 20 at …"
export function day(time) {
  const days = Math.round((startOfToday() - new Date(time).setHours(0, 0, 0, 0)) / 864e5);
  if (days <= 0) return 'Today';
  if (days === 1) return 'Yesterday';
  return new Date(time).toLocaleDateString('en-US', days < 7 ? { weekday: 'long' } : { month: 'long', day: 'numeric' });
}

// ---- Icons --------------------------------------------------------------------------

const PATHS = {
  menu: 'M4 7h16M4 12h16M4 17h16',
  search: 'M10.5 4a6.5 6.5 0 1 0 0 13 6.5 6.5 0 0 0 0-13zM20 20l-4.8-4.8', close: 'M6 6l12 12M18 6 6 18', up: 'm6 14 6-6 6 6', down: 'm6 10 6 6 6-6', back: 'm14.5 5-7 7 7 7',
  map: 'M9 4 3 6.5v13L9 17l6 2.5 6-2.5V4l-6 2.5zM9 4v13M15 6.5v13', clipboard: 'M9 4H6v16h12V4h-3M9 3h6v3H9zM9 11h6M9 15h4',
  pin: 'M12 21s-6.5-6-6.5-11.2a6.5 6.5 0 0 1 13 0C18.5 15 12 21 12 21zM12 7.6a2.2 2.2 0 1 0 0 4.4 2.2 2.2 0 0 0 0-4.4z', check: 'm5 12.5 4.5 4.5L19 7.5', alert: 'M12 6v7.5M12 17.5v.5', wrench: 'M14.5 6.5a4.5 4.5 0 0 1 5.7-1l-3 3 .8 2.3 2.3.8 3-3M14.5 6.5 14 11l-9.5 6.5 3 3L14 11',
};
export const icon = (name, size = 18) => h('svg', { viewBox: '0 0 24 24', width: size, height: size, fill: 'none', stroke: 'currentColor', 'stroke-width': 1.75, 'stroke-linecap': 'round', 'stroke-linejoin': 'round', 'aria-hidden': 'true' }, h('path', { d: PATHS[name] || PATHS.wrench }));

// The two apps the team works in. Their reviews and checks are never mixed.
export const APPS = { rtelogs: 'Rtelogs', zms: 'ZMS' };

export const WORD = { high: 'Serious', medium: 'Medium', low: 'Minor' };
export const RANK = { high: 3, medium: 2, low: 1 };
export const level = (severity) => h('span', { class: `level ${severity}` }, WORD[severity]);
// The same problem several times is one line: "Engine hours decreased (3)".
export function kinds(problems) {
  const found = new Map();
  for (const p of problems) found.set(p.title, { severity: p.severity, title: p.title, n: (found.get(p.title)?.n || 0) + 1 });
  return [...found.values()].sort((a, b) => 'high medium low'.indexOf(a.severity) - 'high medium low'.indexOf(b.severity));
}
// Marks on the drawn log: severity by shape as well as colour.
export const sign = (severity, size = 14) => h('svg', { class: `sign ${severity}`, viewBox: '0 0 16 16', width: size, height: size, role: 'img', 'aria-label': WORD[severity] },
  h('path', { d: { high: 'M5 1h6l4 4v6l-4 4H5l-4-4V5z', medium: 'M8 .6 15.4 8 8 15.4.6 8z', low: 'M8 2.5a5.5 5.5 0 1 0 0 11 5.5 5.5 0 0 0 0-11z' }[severity] }));
