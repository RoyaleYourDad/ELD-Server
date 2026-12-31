import './style.css';
import { h, icon, sync } from './ui.js';
import { api, app, draw, go, link, refresh, route, setLoader, setRedraw, toast, undo, unsaved } from './store.js';
import { overview } from './pages/overview.js';
import { problems } from './pages/problems.js';
import { companies, drivers } from './pages/drivers.js';
import { driver } from './pages/driver.js';
import { activity } from './pages/activity.js';
import { pcs } from './pages/pcs.js';
import { team } from './pages/team.js';
import { copy } from './pages/copy.js';
import { tools } from './pages/tools.js';
import { history as changes } from './pages/history.js';
import { settings } from './pages/settings.js';
import { signIn } from './pages/signin.js';
import { closeNav, loadNav, navLive, sidebar } from './nav.js';
import { palette, openPalette } from './palette.js';

const PAGES = { '': overview, problems, drivers, driver, companies, activity, pcs, team, copy, tools, history: changes, settings, fleet: drivers, server: settings }; // the last two: old bookmarks
const root = document.getElementById('app');

// ---- Drawing -------------------------------------------------------------------------

const errorBox = (error) => h('main', { class: 'page' }, h('div', { class: 'panel none' }, h('h1', {}, error.status === 404 ? 'Nothing here' : 'This page did not load'), h('p', {}, error.message), h('button', { type: 'button', class: 'main', onclick: () => go(location.pathname) }, 'Try again')));

function question() {
  const q = app.question;
  return q && h('dialog', { class: 'ask', key: 'question', mount: (node) => {
    sync(node, [h('h2', {}, q.title), h('p', {}, q.text), h('div', { class: 'actions' },
      h('button', { type: 'button', class: q.danger ? 'danger' : 'main', onclick: () => q.answer(true) }, q.yes), h('button', { type: 'button', onclick: () => q.answer(false) }, 'Cancel'))]);
    node.oncancel = () => q.answer(false);
    node.showModal();
    return () => node.close();
  } });
}

setRedraw(() => {
  if (app.signedIn === null) return;
  const page = route.page;
  const { toast: message } = app;
  sync(root, !app.signedIn ? [signIn()] : [
    h('div', { class: 'shell', key: 'shell' }, sidebar(), h('div', { class: 'content' },
      app.offline && h('p', { class: 'offline', key: 'offline', role: 'status' }, 'The connection to the server is lost. Trying again…'),
      route.error ? errorBox(route.error) : page && route.ready ? h('main', { class: `page ${page.id} ${page.fill ? 'fill' : ''}`, key: page.id }, page.view()) : h('main', { class: 'page', key: 'loading', 'aria-busy': 'true' }))),
    app.palette && palette(),
    question(),
    h('div', { class: 'toasts', key: 'toasts', role: 'status' }, message && h('div', { class: `toast ${message.bad ? 'bad' : ''}` }, h('span', {}, message.text),
      message.undo && h('button', { type: 'button', onclick: () => { app.toast = null; undo(message.undo); } }, 'Undo'),
      h('button', { type: 'button', class: 'icon', 'aria-label': 'Close', onclick: () => { app.toast = null; draw(); } }, icon('close', 14)))),
  ]);
});

let ticket = 0;
setLoader(async (moved) => {
  const mine = (ticket += 1);
  const [name = '', ...parts] = location.pathname.split('/').filter(Boolean).map(decodeURIComponent);
  const page = PAGES[name];
  if (moved) {
    const same = route.page === page;
    Object.assign(route, { page, parts, error: null, ready: same && !page?.fresh?.(parts) });
    window.scrollTo(0, 0);
    closeNav();
  }
  if (!page) route.error = Object.assign(new Error('There is no page at this address.'), { status: 404 });
  else {
    try {
      await page.load(parts);
      if (mine !== ticket) return;
      route.ready = true;
      document.title = `${page.title()} - ELD Tools`;
    } catch (err) {
      if (mine !== ticket) return;
      if (moved || !route.ready) route.error = err;
      else toast(err.message, { bad: true });
    }
  }
  draw();
});

// ---- Live updates ------------------------------------------------------------------------

let source = null;
let build = null; // the server this page was loaded from
let later = null;
// A page that is slow to load is updated less often, so it does not keep the server busy.
let wait = 250;
async function update() {
  const start = performance.now();
  try {
    await refresh();
  } finally {
    wait = Math.min(30000, Math.max(250, (performance.now() - start) * 10));
    later = null;
  }
}

function listen() {
  if (source) return;
  source = new EventSource('/api/admin/live');
  source.onopen = () => {
    if (app.offline) refresh();
    app.offline = false;
    draw();
  };
  source.onerror = async () => {
    if (!app.offline) {
      app.offline = true;
      draw();
    }
    // The browser gives up after an error reply (signed out, restarting).
    if (source.readyState === EventSource.CLOSED) {
      source = null;
      setTimeout(start, 3000);
    }
  };
  source.onmessage = (event) => {
    const message = JSON.parse(event.data);
    if (message.topic === 'hello') {
      if (build && build !== message.build && !unsaved()) location.reload();
      build ||= message.build;
      return;
    }
    navLive(message);
    const { page } = route;
    if (!page || !app.signedIn) return;
    if (page.live?.(message)) return draw();
    if (page.topics.includes(message.topic) && !later) later = setTimeout(update, wait);
  };
}

export async function start() {
  try {
    const status = await api('GET', '/status');
    Object.assign(app, { signedIn: status.authed, configured: status.configured });
  } catch {
    if (app.signedIn === null) Object.assign(root, { textContent: 'The server cannot be reached. Trying again…' });
    setTimeout(start, 3000);
    return;
  }
  if (root.textContent && !root.kids_) root.textContent = '';
  if (app.signedIn) {
    listen();
    loadNav();
    await go(location.pathname);
  } else {
    source?.close();
    source = null;
    draw();
  }
}
app.start = start;

window.addEventListener('popstate', () => go(location.pathname));
window.addEventListener('keydown', (event) => {
  if (app.signedIn && (event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'k') {
    event.preventDefault();
    openPalette();
  }
});
setInterval(draw, 30000); // keeps "2 min ago" right
start();
