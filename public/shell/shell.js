
import { api } from '../data/client.js';
import { onAuthFailure } from '../data/client.js';
import { store } from '../data/store.js';
import { emptyState, createModal } from '../primitives.js';
import { renderAuth, openChangePassword } from './auth.js';

const auth = {
  status: () => api.auth.status(),
  verify: () => api.auth.verify(),
  logout: () => api.auth.logout(),
  listSessions: () => api.auth.listSessions(),
};

const STRIP_SOURCES = ['health', 'crawlerStatus', 'backups'];


const NAV = [
  { route: 'people', label: 'People', segment: 'directory', icon: 'people' },
  { route: 'content', label: 'Content', segment: 'templates', icon: 'content' },
  { route: 'index', label: 'Index', segment: null, icon: 'index' },
  { route: 'tools', label: 'Tools', segment: null, icon: 'content' },
  { route: 'log', label: 'Log', segment: 'admin', icon: 'log' },
  { route: 'system', label: 'System', segment: 'backups', icon: 'system' },
];

const NAV_BY_ROUTE = new Map(NAV.map((n) => [n.route, n]));

const ICONS = {
  people:
    '<svg viewBox="0 0 24 24" width="17" height="17" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2"/><circle cx="9" cy="7" r="4"/><path d="M22 21v-2a4 4 0 0 0-3-3.87"/><path d="M16 3.13a4 4 0 0 1 0 7.75"/></svg>',
  content:
    '<svg viewBox="0 0 24 24" width="17" height="17" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="3" y="3" width="18" height="18" rx="2"/><path d="M3 9h18"/><path d="M9 21V9"/></svg>',
  index:
    '<svg viewBox="0 0 24 24" width="17" height="17" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="11" cy="11" r="7"/><path d="M21 21l-4.3-4.3"/></svg>',
  log:
    '<svg viewBox="0 0 24 24" width="17" height="17" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4 4h16v16H4z"/><path d="M8 8h8"/><path d="M8 12h8"/><path d="M8 16h5"/></svg>',
  system:
    '<svg viewBox="0 0 24 24" width="17" height="17" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 15a3 3 0 1 0 0-6 3 3 0 0 0 0 6Z"/><path d="M19.4 15a1.7 1.7 0 0 0 .34 1.87l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.7 1.7 0 0 0-1.87-.34 1.7 1.7 0 0 0-1 1.55V21a2 2 0 1 1-4 0v-.09a1.7 1.7 0 0 0-1.1-1.55 1.7 1.7 0 0 0-1.88.34l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06A1.7 1.7 0 0 0 4.6 15a1.7 1.7 0 0 0-1.55-1H3a2 2 0 1 1 0-4h.09A1.7 1.7 0 0 0 4.6 8.9a1.7 1.7 0 0 0-.34-1.87l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06A1.7 1.7 0 0 0 9 4.6a1.7 1.7 0 0 0 1-1.55V3a2 2 0 1 1 4 0v.09a1.7 1.7 0 0 0 1 1.55 1.7 1.7 0 0 0 1.87-.34l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06A1.7 1.7 0 0 0 19.4 9c.14.6.67 1.03 1.29 1.03H21a2 2 0 1 1 0 4h-.09a1.7 1.7 0 0 0-1.55 1Z"/></svg>',
  menu:
    '<svg viewBox="0 0 24 24" width="17" height="17" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" aria-hidden="true"><path d="M4 6h16"/><path d="M4 12h16"/><path d="M4 18h16"/></svg>',
  history:
    '<svg viewBox="0 0 24 24" width="17" height="17" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3 12a9 9 0 1 0 3-6.7L3 8"/><path d="M3 3v5h5"/><path d="M12 7v5l3.5 2"/></svg>',
  chevron:
    '<svg viewBox="0 0 24 24" width="12" height="12" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m6 9 6 6 6-6"/></svg>',
  themeAuto:
    '<svg viewBox="0 0 24 24" width="17" height="17" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="3" y="4" width="18" height="12" rx="2"/><path d="M8 20h8"/><path d="M12 16v4"/></svg>',
  themeLight:
    '<svg viewBox="0 0 24 24" width="17" height="17" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="4"/><path d="M12 2v2"/><path d="M12 20v2"/><path d="m4.9 4.9 1.4 1.4"/><path d="m17.7 17.7 1.4 1.4"/><path d="M2 12h2"/><path d="M20 12h2"/><path d="m4.9 19.1 1.4-1.4"/><path d="m17.7 6.3 1.4-1.4"/></svg>',
  themeDark:
    '<svg viewBox="0 0 24 24" width="17" height="17" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M21 12.8A9 9 0 1 1 11.2 3a7 7 0 0 0 9.8 9.8Z"/></svg>',
};


function h(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

function svg(html) {
  const span = h('span', 'svg');
  span.innerHTML = html;
  return span.firstChild;
}

function readStore(path) {
  const source = store && store.state ? store.state : store;
  if (source && typeof source === 'object') {
    let cur = source;
    for (const key of path.split('.')) {
      if (cur === null || cur === undefined) break;
      cur = cur[key];
    }
    if (cur !== undefined) return cur;
  }
  if (store && typeof store.get === 'function') {
    try {
      const got = store.get(path);
      if (got !== undefined) return got;
    } catch {   }
  }
  return undefined;
}

function readAny(...paths) {
  for (const path of paths) {
    const value = readStore(path);
    if (value !== undefined) return value;
  }
  return undefined;
}

function formatRelative(iso) {
  const then = typeof iso === 'number' ? iso : Date.parse(iso);
  if (!Number.isFinite(then)) return null;
  const diff = Date.now() - then;
  if (diff < 0) return 'in the future';
  const min = Math.floor(diff / 60000);
  if (min < 1) return 'just now';
  if (min < 60) return `${min}m ago`;
  const hours = Math.floor(min / 60);
  if (hours < 24) return `${hours}h ago`;
  const days = Math.floor(hours / 24);
  return `${days}d ago`;
}

function isEmDash(value) {
  return value === undefined || value === null || value === '';
}


let activeView = null;
let activeRoute = null;
let activeSegment = null;

async function loadPageModule(name) {
  const mod = await import(`../pages/${name}.js`);
  return mod && mod.default ? mod.default : mod;
}

function notImplemented(route, segment, detail) {
  const known = NAV_BY_ROUTE.has(route);
  const target = segment ? `${route}/${segment}` : route;
  const body = known
    ? `This page is registered in the shell but its module is not available in this build. Route: #/${target}.`
    : `No page module is registered for this route. Route: #/${target}.`;
  try {
    const node = emptyState({
      title: 'Not implemented in this build',
      hint: detail ? `${body} ${detail}` : body,
    });
    if (node instanceof Element) return node;
  } catch {   }
  const wrap = h('div', 'page-missing');
  wrap.append(
    h('p', 'page-missing-title', 'Not implemented in this build'),
    h('p', 'page-missing-body', body),
  );
  if (detail) wrap.append(h('p', 'page-missing-detail', detail));
  return wrap;
}

function normalizeView(result) {
  if (!result) return null;
  if (typeof result === 'object' && result.el instanceof Element) {
    return {
      el: result.el,
      unmount: typeof result.unmount === 'function' ? result.unmount : null,
      onEvent: typeof result.onEvent === 'function' ? result.onEvent : null,
      canLeave: typeof result.canLeave === 'function' ? result.canLeave : null,
    };
  }
  if (result instanceof Element) return { el: result, unmount: null, onEvent: null, canLeave: null };
  return null;
}

let mountSeq = 0;

async function mountInto(container, route, segment) {
  const seq = ++mountSeq;
  if (activeView && typeof activeView.unmount === 'function') {
    try { activeView.unmount(); } catch {   }
  }
  activeView = null;
  container.replaceChildren();

  let view = null;
  try {
    let mod = null;
    try {
      mod = await loadPageModule(route);
    } catch (err) {
      if (seq === mountSeq) {
        container.append(notImplemented(route, segment, err && err.message ? err.message : String(err)));
      }
      return;
    }
    if (seq !== mountSeq) return;
    const fn = mod && typeof mod.mount === 'function' ? mod.mount : (typeof mod === 'function' ? mod : null);
    if (!fn) {
      container.append(notImplemented(route, segment));
      return;
    }
    view = normalizeView(fn({ route, segment, navigate }));
    if (view && typeof mod.unmount === 'function') {
      const pageUnmount = mod.unmount;
      const own = view.unmount;
      view.unmount = () => {
        try { if (own) own(); } finally { pageUnmount(); }
      };
    }
  } catch (err) {
    if (seq === mountSeq) {
      container.append(notImplemented(route, segment, err && err.message ? err.message : String(err)));
    }
    return;
  }

  if (!view) {
    if (seq === mountSeq) container.append(notImplemented(route, segment));
    return;
  }
  if (seq !== mountSeq) {
    if (typeof view.unmount === 'function') {
      try { view.unmount(); } catch {   }
    }
    return;
  }
  activeView = view;
  container.append(view.el);
}

export function navigate(route, segment) {
  const target = NAV_BY_ROUTE.get(route) ? route : 'people';
  const seg = segment || NAV_BY_ROUTE.get(target).segment;
  const hash = seg ? `#/${target}/${seg}` : `#/${target}`;
  if (location.hash === hash) renderRoute();
  else location.hash = hash;
}


let appEl = null;
let started = false;

function parseHash() {
  const raw = location.hash.replace(/^#\/?/, '');
  const parts = raw.split('/').filter(Boolean);
  let route = parts[0] || 'people';
  let segment = parts[1] || null;
  if (!NAV_BY_ROUTE.has(route)) {
    route = 'people';
    segment = null;
    location.replace('#/people');
  }
  if (!segment) segment = NAV_BY_ROUTE.get(route).segment;
  return { route, segment };
}

let routeToken = 0;

async function renderRoute() {
  const { route, segment } = parseHash();
  const token = ++routeToken;
  const changed = activeRoute !== null && (route !== activeRoute || segment !== activeSegment);
  if (changed && activeView && typeof activeView.canLeave === 'function') {
    let allowed = true;
    try {
      allowed = await activeView.canLeave({ route, segment });
    } catch {
      allowed = false;
    }
    if (token !== routeToken) return;
    if (!allowed) {
      // Abort navigation: restore the previous hash without re-triggering the guard.
      const prev = activeSegment ? `#/${activeRoute}/${activeSegment}` : `#/${activeRoute}`;
      if (location.hash !== prev) location.hash = prev;
      return;
    }
  }
  activeRoute = route;
  activeSegment = segment;

  if (appEl) {
    appEl.setAttribute('data-route', route);
    const title = appEl.querySelector('#page-title');
    if (title) title.textContent = NAV_BY_ROUTE.get(route).label;
    for (const link of appEl.querySelectorAll('[data-nav-route]')) {
      const active = link.getAttribute('data-nav-route') === route;
      link.classList.toggle('is-active', active);
      if (active) link.setAttribute('aria-current', 'page');
      else link.removeAttribute('aria-current');
    }
    closeNav();
    const content = appEl.querySelector('#view');
    if (content) mountInto(content, route, segment);
  }

  if (changed && started) {
    const main = appEl && appEl.querySelector('#main');
    if (main) main.focus({ preventScroll: true });
  }
}


function buildNav() {
  const nav = h('nav', 'nav');
  nav.setAttribute('aria-label', 'Primary');
  const list = h('ul', 'nav-list');
  for (const item of NAV) {
    const li = h('li', 'nav-item');
    const link = h('a', 'nav-link');
    link.href = item.segment ? `#/${item.route}/${item.segment}` : `#/${item.route}`;
    link.setAttribute('data-nav-route', item.route);
    link.title = item.label;
    link.append(svg(ICONS[item.icon]), h('span', 'nav-label', item.label));
    li.append(link);
    list.append(li);
  }
  nav.append(list);
  return nav;
}

function buildStatusStrip() {
  const strip = h('nav', 'strip');
  strip.setAttribute('aria-label', 'Server status');
  strip.setAttribute('aria-live', 'polite');

  const revision = h('a', 'strip-link strip-revision');
  revision.href = '#/index';
  revision.dataset.strip = 'revision';

  const index = h('a', 'strip-link strip-index');
  index.href = '#/index';
  index.dataset.strip = 'index';

  const backup = h('a', 'strip-link strip-backup');
  backup.href = '#/system/backups';
  backup.dataset.strip = 'backup';

  const left = h('div', 'strip-items');
  left.append(revision, sep(), index, sep(), backup);

  const conn = h('div', 'strip-conn');
  conn.dataset.conn = 'unknown';
  const dot = h('span', 'conn-dot');
  dot.setAttribute('aria-hidden', 'true');
  conn.append(dot, h('span', 'conn-label', 'Connecting…'));

  strip.append(left, conn);
  return strip;
}

function sep() {
  const s = h('span', 'strip-sep', '·');
  s.setAttribute('aria-hidden', 'true');
  return s;
}

function renderStatusStrip() {
  if (!appEl) return;
  const strip = appEl.querySelector('.strip');
  if (!strip) return;

  const sig = JSON.stringify([
    readAny('config.revision', 'health.revision'),
    readAny('crawler.status.state', 'crawler.status'),
    readAny('crawler.status.indexed', 'crawler.indexMeta'),
    readAny('crawler.status.progress.done', 'crawler.progress.done'),
    readAny('crawler.status.progress.total', 'crawler.progress.total'),
    (() => {
      const backups = readAny('backups.items', 'backups.backups');
      return Array.isArray(backups) ? (backups[0] || {}).modifiedAt || null : backups;
    })(),
    connectionKind(),
  ]);
  if (strip.dataset.sig === sig) return;
  strip.dataset.sig = sig;

  const revEl = strip.querySelector('[data-strip="revision"]');
  const revision = readAny('config.revision', 'health.revision');
  if (isEmDash(revision)) {
    revEl.textContent = '—';
    revEl.removeAttribute('title');
  } else {
    const mono = h('span', 'mono tabular', `rev ${revision}`);
    revEl.replaceChildren(mono);
    revEl.title = 'Config revision';
  }

  const indexEl = strip.querySelector('[data-strip="index"]');
  const crawlerStatus = readAny('crawler.status', 'index');
  const state = crawlerStatus && crawlerStatus.state;
  const indexed = crawlerStatus && crawlerStatus.indexed;
  const progress = (crawlerStatus && crawlerStatus.progress) || readAny('crawler.progress');
  const done = progress ? progress.done : undefined;
  const total = progress ? progress.total : undefined;
  let label = '—';
  let tone = 'neutral';
  if (!isEmDash(state)) {
    if (state === 'ok') { label = 'Index: ok'; tone = 'success'; }
    else if (state === 'running') {
      const pct = Number.isFinite(done) && Number.isFinite(total) && total > 0
        ? Math.round((done / total) * 100)
        : null;
      label = pct === null ? 'Index: running' : `Index: running ${pct}%`;
      tone = 'warning';
    } else if (state === 'degraded') { label = 'Index: degraded'; tone = 'warning'; }
    else if (state === 'error') { label = 'Index: error'; tone = 'danger'; }
    else { label = 'Index: not built'; tone = 'neutral'; }
  } else if (indexed === false) {
    label = 'Index: not built';
  }
  const idot = h('span', `strip-dot is-${tone}`);
  idot.setAttribute('aria-hidden', 'true');
  indexEl.replaceChildren(idot, document.createTextNode(label));

  const backupEl = strip.querySelector('[data-strip="backup"]');
  const backups = readAny('backups.items', 'backups.backups');
  const modifiedAt = Array.isArray(backups) && backups[0] ? backups[0].modifiedAt : undefined;
  if (isEmDash(backups)) {
    backupEl.textContent = '—';
    backupEl.removeAttribute('title');
  } else if (!Array.isArray(backups) || backups.length === 0) {
    backupEl.textContent = 'No backups';
    backupEl.removeAttribute('title');
  } else {
    const rel = formatRelative(modifiedAt);
    backupEl.textContent = rel ? `Backup ${rel}` : 'Backup —';
    const abs = Date.parse(modifiedAt);
    if (Number.isFinite(abs)) backupEl.title = new Date(abs).toISOString();
  }

  renderConnection();
}

let sawLive = false;

function connectionKind() {
  return readStore('ui.connection');
}

function renderConnection() {
  if (!appEl) return;
  const conn = appEl.querySelector('.strip-conn');
  if (!conn) return;
  const kind = connectionKind();
  if (kind === 'live') sawLive = true;
  const map = {
    live: ['Live', 'live'],
    reconnecting: ['Reconnecting…', 'reconnecting'],
    offline: ['Disconnected', 'offline'],
  };
  let entry = map[kind];
  if (!entry || (kind === 'offline' && !sawLive && !hasOfflineError())) {
    entry = ['Connecting…', 'unknown'];
  }
  conn.dataset.conn = entry[1];
  const label = conn.querySelector('.conn-label');
  if (label) label.textContent = entry[0];
}

function hasOfflineError() {
  const errors = readAny('ui.errors');
  if (!errors || typeof errors !== 'object') return false;
  return Object.values(errors).some((e) => e && e.kind === 'offline');
}

function renderBanner() {
  if (!appEl) return;
  const bannerEl = appEl.querySelector('.banner:not(.banner--recovery)');
  if (bannerEl) {
    const offline = hasOfflineError() || (sawLive && connectionKind() === 'offline');
    bannerEl.hidden = !offline;
  }
  renderRecoveryBanner();
}

function renderRecoveryBanner() {
  if (!appEl) return;
  const elb = appEl.querySelector('.banner--recovery');
  if (!elb) return;
  const rec = readAny('health.recoveries');
  const list = Array.isArray(rec) ? rec : [];
  if (!list.length) {
    elb.hidden = true;
    return;
  }
  const sig = list.map((r) => `${r.file}@${r.at}`).join('|');
  let dismissed = '';
  try { dismissed = sessionStorage.getItem('recoveries.dismissed') || ''; } catch {}
  if (dismissed === sig) {
    elb.hidden = true;
    return;
  }
  const text = elb.querySelector('.banner-text');
  if (text) {
    text.textContent = `Data file recovery: ${list.map((r) => `${r.file} (${r.reason})`).join('; ')}`;
  }
  elb.dataset.sig = sig;
  elb.hidden = false;
}


async function fetchSessionId() {
  const fromStore = readAny('sessions.items');
  if (Array.isArray(fromStore)) {
    const current = fromStore.find((s) => s && s.current);
    if (current && current.id) return String(current.id).slice(0, 8);
  }
  try {
    if (!auth || typeof auth.listSessions !== 'function') return null;
    const result = await auth.listSessions();
    const sessions = result && Array.isArray(result.sessions) ? result.sessions : null;
    if (!sessions) return null;
    const current = sessions.find((s) => s && s.current);
    return current && current.id ? String(current.id).slice(0, 8) : null;
  } catch {
    return null;
  }
}


const THEME_KEY = 'theme';
const THEME_ORDER = ['auto', 'light', 'dark'];
const THEME_NEXT_LABEL = { auto: 'light', light: 'dark', dark: 'auto' };
const THEME_ICON = { auto: 'themeAuto', light: 'themeLight', dark: 'themeDark' };

function readThemeMode() {
  try {
    const stored = localStorage.getItem(THEME_KEY);
    return stored === 'light' || stored === 'dark' ? stored : 'auto';
  } catch {
    return 'auto';
  }
}

function applyThemeMode(mode) {
  const root = document.documentElement;
  if (mode === 'light' || mode === 'dark') root.dataset.theme = mode;
  else delete root.dataset.theme;
}

function persistThemeMode(mode) {
  try {
    if (mode === 'auto') localStorage.removeItem(THEME_KEY);
    else localStorage.setItem(THEME_KEY, mode);
  } catch {   }
}

function buildThemeToggle() {
  const mode = readThemeMode();
  applyThemeMode(mode);

  const btn = h('button', 'theme-toggle');
  btn.type = 'button';
  btn.dataset.themeMode = mode;
  const icon = h('span', 'theme-toggle-icon');
  icon.append(svg(ICONS[THEME_ICON[mode]]));
  btn.append(icon);

  const sync = (next) => {
    btn.dataset.themeMode = next;
    btn.title = `Theme: ${next} (click for ${THEME_NEXT_LABEL[next]})`;
    btn.setAttribute('aria-label', btn.title);
    icon.replaceChildren(svg(ICONS[THEME_ICON[next]]));
  };
  sync(mode);

  btn.addEventListener('click', () => {
    const current = btn.dataset.themeMode || 'auto';
    const next = THEME_ORDER[(THEME_ORDER.indexOf(current) + 1) % THEME_ORDER.length];
    applyThemeMode(next);
    persistThemeMode(next);
    sync(next);
  });

  return btn;
}

const DENSITY_KEY = 'ui.density';
function readDensity() {
  try {
    return localStorage.getItem(DENSITY_KEY) === 'compact' ? 'compact' : 'comfortable';
  } catch {
    return 'comfortable';
  }
}

function applyDensity(mode) {
  const root = document.documentElement;
  if (mode === 'compact') root.dataset.density = 'compact';
  else delete root.dataset.density;
}

function cycleDensity() {
  const next = readDensity() === 'compact' ? 'comfortable' : 'compact';
  applyDensity(next);
  try { localStorage.setItem(DENSITY_KEY, next); } catch {}
  const btn = appEl && appEl.querySelector('.density-toggle');
  if (btn) {
    btn.textContent = next === 'compact' ? 'Compact' : 'Comfortable';
    btn.title = `Density: ${next} (click to toggle)`;
    btn.setAttribute('aria-label', btn.title);
  }
  toast(`Density: ${next}.`, { kind: 'neutral' });
}

function buildDensityToggle() {
  const mode = readDensity();
  applyDensity(mode);
  const btn = h('button', 'density-toggle', mode === 'compact' ? 'Compact' : 'Comfortable');
  btn.type = 'button';
  btn.title = `Density: ${mode} (click to toggle)`;
  btn.setAttribute('aria-label', btn.title);
  btn.addEventListener('click', cycleDensity);
  return btn;
}

function fuzzyScore(query, text) {
  const q = String(query || '').toLowerCase();
  const t = String(text || '').toLowerCase();
  if (!q) return 1;
  let ti = 0;
  let score = 0;
  let streak = 0;
  for (let qi = 0; qi < q.length; qi += 1) {
    const idx = t.indexOf(q[qi], ti);
    if (idx === -1) return -1;
    if (idx === ti) {
      streak += 1;
      score += 2 + streak;
    } else {
      streak = 0;
      score += 1;
    }
    ti = idx + 1;
  }
  return score;
}

function clickAfterNav(route, label) {
  const target = `#/${route}`;
  if (location.hash !== target) location.hash = target;
  let tries = 0;
  const tick = () => {
    tries += 1;
    if (!appEl) return;
    const btn = Array.from(appEl.querySelectorAll('button')).find(
      (b) => b.offsetParent !== null && b.textContent.trim().toLowerCase() === label.toLowerCase(),
    );
    if (btn) {
      btn.click();
      return;
    }
    if (tries < 25) setTimeout(tick, 80);
  };
  setTimeout(tick, 80);
}

function paletteItems() {
  const items = [];
  for (const nav of NAV) {
    items.push({
      label: `Go to ${nav.label}`,
      hint: 'Page',
      run: () => { location.hash = nav.segment ? `#/${nav.route}/${nav.segment}` : `#/${nav.route}`; },
    });
  }
  items.push({
    label: 'Rebuild index',
    hint: 'Action',
    run: async () => {
      try {
        await api.crawler.rebuild();
        toast('Index rebuild started.', { kind: 'success' });
      } catch (err) {
        toast(err && err.message ? err.message : 'Rebuild failed.', { kind: 'danger' });
      }
    },
  });
  items.push({
    label: 'Create backup',
    hint: 'Action',
    run: async () => {
      try {
        const res = await api.ops.createBackup();
        toast(`Backup created: ${(res && res.name) || 'ok'}`, { kind: 'success' });
        if (store && typeof store.refresh === 'function') store.refresh('backups').catch(() => {});
      } catch (err) {
        toast(err && err.message ? err.message : 'Backup failed.', { kind: 'danger' });
      }
    },
  });
  items.push({ label: 'New employee', hint: 'People', run: () => clickAfterNav('people', 'New employee') });
  items.push({ label: 'New template', hint: 'Content', run: () => clickAfterNav('content', 'New template') });
  items.push({
    label: 'Refresh tools',
    hint: 'Tools',
    run: () => {
      if (location.hash !== '#/tools') location.hash = '#/tools';
      window.dispatchEvent(new CustomEvent('eld:refresh-tools'));
    },
  });
  items.push({
    label: 'Toggle theme',
    hint: 'View',
    run: () => {
      const btn = appEl && appEl.querySelector('.theme-toggle');
      if (btn) btn.click();
    },
  });
  items.push({ label: 'Toggle density', hint: 'View', run: () => cycleDensity() });

  const employees = readAny('config.employees');
  if (Array.isArray(employees)) {
    for (const e of employees.slice(0, 200)) {
      if (!e || !(e.name || e.email)) continue;
      items.push({
        label: e.name || e.email,
        hint: 'Employee',
        sub: e.email || '',
        run: () => navigate('people', 'directory'),
      });
    }
  }
  const templates = readAny('config.templates.templates');
  if (Array.isArray(templates)) {
    for (const t of templates.slice(0, 50)) {
      if (!t || !t.name) continue;
      items.push({ label: t.name, hint: 'Template', run: () => navigate('content', 'templates') });
    }
  }
  return items;
}

function openCommandPalette() {
  if (!appEl) return;
  const wrap = h('div', 'cmdk');
  const box = h('input', 'ui-input cmdk-input');
  box.type = 'text';
  box.placeholder = 'Type a command or search…';
  box.autocomplete = 'off';
  box.setAttribute('aria-label', 'Command palette');
  box.setAttribute('role', 'combobox');
  box.setAttribute('aria-expanded', 'true');
  const list = h('div', 'cmdk-list');
  list.setAttribute('role', 'listbox');
  wrap.append(box, list);

  const all = paletteItems();
  let filtered = all.slice();
  let active = 0;

  const render = () => {
    list.replaceChildren();
    if (!filtered.length) {
      list.append(h('div', 'cmdk-empty', 'No matching commands.'));
      box.removeAttribute('aria-activedescendant');
      return;
    }
    filtered.slice(0, 40).forEach((item, i) => {
      const row = h('button', 'cmdk-item');
      row.type = 'button';
      row.id = `cmdk-item-${i}`;
      row.setAttribute('role', 'option');
      row.setAttribute('aria-selected', i === active ? 'true' : 'false');
      if (i === active) row.classList.add('is-active');
      row.append(h('span', 'cmdk-label', item.sub ? `${item.label} · ${item.sub}` : item.label));
      row.append(h('span', 'cmdk-hint', item.hint));
      row.addEventListener('mousemove', () => { if (active !== i) { active = i; render(); } });
      row.addEventListener('click', () => runItem(item));
      list.append(row);
    });
    box.setAttribute('aria-activedescendant', `cmdk-item-${active}`);
  };

  let modal = null;
  const runItem = (item) => {
    if (modal) modal.close();
    try { item.run(); } catch (err) { toast(err && err.message ? err.message : 'Command failed.', { kind: 'danger' }); }
  };

  box.addEventListener('input', () => {
    const q = box.value.trim();
    if (!q) {
      filtered = all.slice();
    } else {
      filtered = all
        .map((item, idx) => ({ item, idx, score: fuzzyScore(q, `${item.label} ${item.hint} ${item.sub || ''}`) }))
        .filter((r) => r.score >= 0)
        .sort((a, b) => b.score - a.score || a.idx - b.idx)
        .map((r) => r.item);
    }
    active = 0;
    render();
  });
  box.addEventListener('keydown', (e) => {
    if (e.key === 'ArrowDown') {
      e.preventDefault();
      if (filtered.length) active = (active + 1) % Math.min(filtered.length, 40);
      render();
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      if (filtered.length) active = (active - 1 + Math.min(filtered.length, 40)) % Math.min(filtered.length, 40);
      render();
    } else if (e.key === 'Enter') {
      e.preventDefault();
      const item = filtered[active];
      if (item) runItem(item);
    }
  });

  modal = createModal({
    title: 'Command palette',
    body: wrap,
    actions: [],
    variant: 'form',
  });
  modal.open();
  render();
  setTimeout(() => box.focus(), 0);
}

function buildTopbar() {
  const bar = h('header', 'topbar');
  const menuBtn = h('button', 'nav-toggle');
  menuBtn.type = 'button';
  menuBtn.setAttribute('aria-label', 'Open navigation');
  menuBtn.setAttribute('aria-expanded', 'false');
  menuBtn.setAttribute('aria-controls', 'sidebar');
  menuBtn.append(svg(ICONS.menu));
  menuBtn.addEventListener('click', toggleNav);

  const title = h('h1', 'page-title');
  title.id = 'page-title';
  title.textContent = 'People';

  const session = h('div', 'session');
  const trigger = h('button', 'session-trigger');
  trigger.type = 'button';
  trigger.setAttribute('aria-haspopup', 'menu');
  trigger.setAttribute('aria-expanded', 'false');
  const triggerLabel = h('span', 'session-name', 'Admin');
  const triggerId = h('span', 'session-id mono', '');
  triggerId.hidden = true;
  trigger.append(triggerLabel, triggerId, svg(ICONS.chevron));

  const menu = h('div', 'session-menu');
  menu.hidden = true;
  menu.setAttribute('role', 'menu');
  const menuLabel = h('div', 'session-menu-label', 'Admin');
  menuLabel.setAttribute('role', 'presentation');
  const cpw = h('button', 'session-item', 'Change password');
  cpw.type = 'button';
  cpw.setAttribute('role', 'menuitem');
  const signout = h('button', 'session-item', 'Sign out');
  signout.type = 'button';
  signout.setAttribute('role', 'menuitem');
  menu.append(menuLabel, cpw, signout);

  trigger.addEventListener('click', () => {
    const open = trigger.getAttribute('aria-expanded') === 'true';
    trigger.setAttribute('aria-expanded', String(!open));
    menu.hidden = open;
    if (!open) menu.querySelector('.session-item').focus();
  });
  menu.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') {
      trigger.setAttribute('aria-expanded', 'false');
      menu.hidden = true;
      trigger.focus();
    }
  });
  cpw.addEventListener('click', () => {
    trigger.setAttribute('aria-expanded', 'false');
    menu.hidden = true;
    openChangePassword({ onSignedOut: showLogin });
  });
  signout.addEventListener('click', () => {
    trigger.setAttribute('aria-expanded', 'false');
    menu.hidden = true;
    signOut();
  });

  session.append(trigger, menu);
  bar.append(menuBtn, title, buildDensityToggle(), buildThemeToggle(), session);
  return bar;
}

function toggleNav() {
  if (!appEl) return;
  const open = appEl.getAttribute('data-nav') === 'open';
  appEl.setAttribute('data-nav', open ? 'closed' : 'open');
  const btn = appEl.querySelector('.nav-toggle');
  if (btn) btn.setAttribute('aria-expanded', String(!open));
  const backdrop = appEl.querySelector('.nav-backdrop');
  if (backdrop) backdrop.hidden = open;
}

function closeNav() {
  if (!appEl) return;
  appEl.setAttribute('data-nav', 'closed');
  const btn = appEl.querySelector('.nav-toggle');
  if (btn) btn.setAttribute('aria-expanded', 'false');
  const backdrop = appEl.querySelector('.nav-backdrop');
  if (backdrop) backdrop.hidden = true;
}

async function signOut() {
  let failed = false;
  try {
    await auth.logout();
  } catch {
    failed = true;
  }
  if (failed) {
    toast('Could not reach the server to sign out. Your session is still active.', {
      kind: 'danger',
    });
  }
  teardownApp();
  showLogin();
}


function buildApp() {
  const shell = h('div', 'shell');
  shell.id = 'shell';
  shell.setAttribute('data-nav', 'closed');

  const skip = h('a', 'skip-link', 'Skip to content');
  skip.href = '#main';
  skip.addEventListener('click', (e) => {
    e.preventDefault();
    const main = shell.querySelector('#main');
    if (main) main.focus();
  });

  const sidebar = h('aside', 'sidebar');
  sidebar.id = 'sidebar';
  const wordmark = h('div', 'wordmark');
  wordmark.append(h('span', 'wordmark-label', 'ELD Tools'));

  const footer = h('div', 'sidebar-footer');
  const sid = h('span', 'sidebar-session mono', '');
  sid.dataset.session = 'id';
  const sideLogout = h('button', 'sidebar-logout', 'Log out');
  sideLogout.type = 'button';
  sideLogout.addEventListener('click', signOut);
  footer.append(sid, sideLogout);

  sidebar.append(wordmark, buildNav(), footer);

  const mainCol = h('div', 'main');
  const topbar = buildTopbar();
  const strip = buildStatusStrip();

  const banner = h('div', 'banner');
  banner.hidden = true;
  banner.setAttribute('role', 'alert');
  banner.append(h('span', 'banner-text', 'Cannot reach the server.'));
  const retry = h('button', 'banner-retry', 'Retry');
  retry.type = 'button';
  retry.addEventListener('click', () => {
    loadStripSources();
    renderStatusStrip();
    renderBanner();
    renderRoute();
  });
  banner.append(retry);

  const recoveryBanner = h('div', 'banner banner--warning banner--recovery');
  recoveryBanner.hidden = true;
  recoveryBanner.setAttribute('role', 'status');
  recoveryBanner.append(h('span', 'banner-text', ''));
  const recoveryDismiss = h('button', 'banner-retry', 'Dismiss');
  recoveryDismiss.type = 'button';
  recoveryDismiss.addEventListener('click', () => {
    try { sessionStorage.setItem('recoveries.dismissed', recoveryBanner.dataset.sig || ''); } catch {}
    recoveryBanner.hidden = true;
  });
  recoveryBanner.append(recoveryDismiss);

  const content = h('main', 'content');
  content.id = 'main';
  content.tabIndex = -1;
  const view = h('div', 'view');
  view.id = 'view';
  content.append(view);

  const backdrop = h('div', 'nav-backdrop');
  backdrop.hidden = true;
  backdrop.addEventListener('click', closeNav);

  mainCol.append(topbar, strip, banner, recoveryBanner, content);
  shell.append(skip, sidebar, mainCol, backdrop);
  return shell;
}


function mountApp() {
  appEl = buildApp();
  const root = document.getElementById('app');
  root.replaceChildren(appEl);
  started = true;

  if (!location.hash || location.hash === '#' || location.hash === '#/') {
    location.replace('#/people');
  }

  renderStatusStrip();
  renderBanner();
  renderRoute();
  hydrateSession();

  if (store && typeof store.subscribe === 'function') {
    try {
      unsubscribeStore = store.subscribe(() => {
        renderStatusStrip();
        renderBanner();
      });
    } catch {   }
  }

  loadStripSources();
  startEvents();
}

function teardownApp() {
  stopEvents();
  if (typeof unsubscribeStore === 'function') {
    try { unsubscribeStore(); } catch {   }
  }
  unsubscribeStore = null;
  if (activeView && typeof activeView.unmount === 'function') {
    try { activeView.unmount(); } catch {   }
  }
  activeView = null;
  activeRoute = null;
  activeSegment = null;
  started = false;
  appEl = null;
  const root = document.getElementById('app');
  if (root) root.replaceChildren();
}

async function hydrateSession() {
  const id = await fetchSessionId();
  if (!id || !appEl) return;
  const sid = appEl.querySelector('[data-session="id"]');
  if (sid) sid.textContent = `session ${id}`;
  const triggerId = appEl.querySelector('.session-id');
  if (triggerId) {
    triggerId.textContent = id;
    triggerId.hidden = false;
  }
  const menuLabel = appEl.querySelector('.session-menu-label');
  if (menuLabel) menuLabel.textContent = `Session ${id}`;
}


let unsubscribeStore = null;
let unsubscribeEvents = null;
let refreshTimer = null;

function loadStripSources() {
  if (!store || typeof store.load !== 'function') return;
  for (const name of STRIP_SOURCES) {
    try {
      const p = store.load(name);
      if (p && typeof p.catch === 'function') p.catch(() => {});
    } catch {   }
  }
}

function startEvents() {
  unsubscribeEvents = null;

  if (store && typeof store.attachEvents === 'function') {
    try {
      unsubscribeEvents = store.attachEvents({
        onEvent: (event) => {
          renderStatusStrip();
          renderBanner();
          if (activeView && typeof activeView.onEvent === 'function') {
            try { activeView.onEvent(event); } catch {   }
          }
        },
      });
    } catch { unsubscribeEvents = null; }
  } else if (api && typeof api.subscribeEvents === 'function') {
    try {
      const handle = api.subscribeEvents({
        onOpen: () => store.setConnected && store.setConnected(true, 'live'),
        onError: () => store.setConnected && store.setConnected(false, 'offline'),
        onReconnect: () => store.setConnected && store.setConnected(true, 'live'),
        onEvent: (event) => {
          renderStatusStrip();
          renderBanner();
          if (activeView && typeof activeView.onEvent === 'function') {
            try { activeView.onEvent(event); } catch {   }
          }
        },
      });
      if (handle && typeof handle.close === 'function') unsubscribeEvents = () => handle.close();
    } catch { unsubscribeEvents = null; }
  }

  if (refreshTimer) clearInterval(refreshTimer);
  refreshTimer = setInterval(() => {
    if (readAny('ui.connection') !== 'live') loadStripSources();
    renderStatusStrip();
    renderBanner();
  }, 60000);
}

function stopEvents() {
  if (typeof unsubscribeEvents === 'function') {
    try { unsubscribeEvents(); } catch {   }
  }
  unsubscribeEvents = null;
  if (refreshTimer) clearInterval(refreshTimer);
  refreshTimer = null;
}


let authCleanup = null;

function clearAuth() {
  if (authCleanup) { try { authCleanup(); } catch {   } }
  authCleanup = null;
  const root = document.getElementById('app');
  if (root) root.replaceChildren();
}

function showSetup() {
  teardownApp();
  clearAuth();
  const root = document.getElementById('app');
  const node = renderAuth({
    mode: 'setup',
    onAuthed: () => { clearAuth(); mountApp(); },
    onNeedsSetup: showSetup,
  });
  root.append(node);
}

function showLogin(lockoutUntil, banner) {
  teardownApp();
  clearAuth();
  const root = document.getElementById('app');
  const node = renderAuth({
    mode: 'login',
    lockoutUntil: Number.isFinite(lockoutUntil) ? lockoutUntil : undefined,
    banner: banner || undefined,
    onAuthed: () => { clearAuth(); mountApp(); },
    onNeedsSetup: showSetup,
  });
  authCleanup = node.__cleanup || null;
  root.append(node);
}


function renderFatal(message) {
  const root = document.getElementById('app');
  root.replaceChildren();
  let node = null;
  try {
    node = emptyState({ title: 'Cannot start the admin console', hint: message });
  } catch { node = null; }
  if (!(node instanceof Element)) {
    node = h('div', 'page-missing');
    node.append(
      h('p', 'page-missing-title', 'Cannot start the admin console'),
      h('p', 'page-missing-body', message),
    );
  }
  root.append(node);
  const retry = h('button', 'auth-submit', 'Retry');
  retry.type = 'button';
  retry.addEventListener('click', boot);
  root.append(retry);
}

async function boot() {
  let status;
  try {
    status = await auth.status();
  } catch (err) {
    renderFatal(err && err.message ? err.message : 'Cannot reach the server.');
    return;
  }

  if (!status || status.hasPassword === false) {
    showSetup();
    return;
  }

  if (status.corrupt) {
    showLogin(undefined, status.error || 'admin.json is unreadable; admin auth is disabled until it is restored or removed.');
    return;
  }

  if (status.lockout && Number.isFinite(status.lockout.until)) {
    showLogin(status.lockout.until);
    return;
  }

  try {
    await auth.verify();
    mountApp();
  } catch (err) {
    if (err && err.kind === 'unavailable') {
      renderFatal('The server is temporarily unavailable. Try again in a moment.');
      return;
    }
    showLogin();
  }
}


window.addEventListener('hashchange', renderRoute);

let authTeardown = false;
onAuthFailure(() => {
  if (authTeardown) return;
  authTeardown = true;
  try {
    if (appEl) {
      appEl.remove();
      appEl = null;
    }
    showLogin();
  } finally {
    setTimeout(() => {
      authTeardown = false;
    }, 500);
  }
});

document.addEventListener('keydown', (e) => {
  if ((e.ctrlKey || e.metaKey) && !e.shiftKey && !e.altKey && e.key.toLowerCase() === 'k' && appEl) {
    e.preventDefault();
    openCommandPalette();
    return;
  }
  if (e.key === 'Escape' && appEl) {
    const trigger = appEl.querySelector('.session-trigger');
    const menu = appEl.querySelector('.session-menu');
    if (menu && !menu.hidden) {
      menu.hidden = true;
      if (trigger) {
        trigger.setAttribute('aria-expanded', 'false');
        trigger.focus();
      }
    }
  }
});

boot();
