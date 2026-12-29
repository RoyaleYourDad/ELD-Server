// Talking to the server, moving between pages, messages and questions.
import { h } from './ui.js';

let redraw = () => {};
let waiting = false;
export const setRedraw = (fn) => { redraw = fn; };
export function draw() {
  if (waiting) return;
  waiting = true;
  const now = () => {
    if (!waiting) return;
    waiting = false;
    redraw();
  };
  requestAnimationFrame(now);
  setTimeout(now, 100); // a tab in the background gets no animation frames
}

export const app = { signedIn: null, configured: true, offline: false, toast: null, question: null, palette: false };

export async function api(method, path, body) {
  let res;
  const file = body instanceof Blob;
  try {
    res = await fetch(`/api/admin${path}`, { method, headers: { 'x-eld-admin': '1', ...(body === undefined ? {} : { 'content-type': file ? 'application/zip' : 'application/json' }) }, body: body === undefined || file ? body : JSON.stringify(body) });
  } catch {
    throw new Error('The server cannot be reached.');
  }
  const reply = await res.json().catch(() => ({}));
  if (res.status === 401 && reply.code === 'signin') {
    app.signedIn = false;
    draw();
  }
  if (!res.ok) throw Object.assign(new Error(reply.error || `The server answered with error ${res.status}.`), { status: res.status, field: reply.field });
  return reply;
}

// ---- Messages ---------------------------------------------------------------------------

let timer;
export function toast(text, { bad = false, undo = null } = {}) {
  app.toast = { text, bad, undo };
  clearTimeout(timer);
  timer = setTimeout(() => { app.toast = null; draw(); }, undo || bad ? 9000 : 4000);
  draw();
}

// Does something, says what happened, and offers undo when the server can.
export async function act(work, done, after) {
  try {
    const reply = await work();
    if (done) toast(done, { undo: reply?.undo });
    if (after) await after(reply);
    return reply;
  } catch (err) {
    toast(err.message, { bad: true });
    return null;
  }
}
export const undo = (id) => act(() => api('POST', `/log/${id}/undo`), 'Undone.', () => refresh());

export const ask = (title, text, yes, danger = true) => new Promise((resolve) => {
  app.question = { title, text, yes, danger, answer: (value) => { app.question = null; draw(); resolve(value); } };
  draw();
});

// ---- Pages --------------------------------------------------------------------------------

export const route = { page: null, parts: [] };
let guard = null; // asks before leaving unsaved work
export const setGuard = (fn) => { guard = fn; };
export const unsaved = () => Boolean(guard?.());
let loadPage = async () => {};
export const setLoader = (fn) => { loadPage = fn; };
export const refresh = () => loadPage(false);

export async function go(path, replace = false) {
  if (path !== location.pathname && guard && guard() && !(await ask('Leave without saving?', 'Your changes on this page are not saved.', 'Leave'))) return;
  if (path !== location.pathname) {
    guard = null;
    history[replace ? 'replaceState' : 'pushState'](null, '', path);
  }
  await loadPage(true);
}
window.addEventListener('beforeunload', (event) => { if (guard && guard()) event.preventDefault(); });
export const link = (href, props, ...children) => h('a', {
  href, class: props?.class, title: props?.title, key: props?.key, 'aria-current': props?.['aria-current'], 'aria-label': props?.['aria-label'],
  onclick: (event) => {
    if (event.ctrlKey || event.metaKey || event.shiftKey || event.button) return;
    event.preventDefault();
    props?.then?.();
    go(href);
  },
}, ...children);
