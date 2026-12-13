/**
 * ELD Tools — auth surfaces.
 *
 * Three visual states share one treatment: centered card, max 360, no
 * decoration. Setup, login, and locked-out (a state of login, not a screen of
 * its own). Also owns the change-password dialog.
 *
 * All error strings render verbatim from the server; form inputs are never
 * cleared on a failed request, only on success.
 */

import { api } from '../data/client.js';
import { toast } from '../primitives.js';

const PRODUCT = 'ELD Tools';

/**
 * Canonical auth surface: `api.auth.*` from data/client.js.
 */
const auth = {
  setup: (password, label) => api.auth.setup(password, label),
  login: (password, label) => api.auth.login(password, label),
  changePassword: (currentPassword, newPassword) =>
    api.auth.changePassword(currentPassword, newPassword),
};

/** Pull the error fields from either a thrown ApiError or a resolved body. */
function errorInfo(err) {
  const e = err || {};
  return {
    message: typeof e.message === 'string' && e.message ? e.message : 'Request failed.',
    attemptsLeft: Number.isFinite(e.attemptsLeft) ? e.attemptsLeft : null,
    retryAfter: Number.isFinite(e.retryAfter) ? e.retryAfter : null,
    kind: typeof e.kind === 'string' ? e.kind : 'error',
  };
}

/** Normalize both failure shapes: rejected promise or `{ok:false}` body. */
function failure(result, err) {
  if (err) return errorInfo(err);
  if (result && result.ok === false) return errorInfo(result);
  return null;
}

function attemptsText(n) {
  return n === 1 ? '1 attempt left' : `${n} attempts left`;
}

function formatCountdown(ms) {
  const total = Math.max(0, Math.ceil(ms / 1000));
  return `${Math.floor(total / 60)}:${String(total % 60).padStart(2, '0')}`;
}

function el(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

/** Fire a toast when the primitives layer provides one. */
function showToast(message, options) {
  try {
    if (typeof toast === 'function') toast(message, options);
  } catch { /* the dialog closing is the success signal when toast is absent */ }
}

function field(label, input, hint) {
  const wrap = el('div', 'auth-field');
  const lab = el('label', 'auth-label', label);
  lab.htmlFor = input.id;
  wrap.append(lab, input);
  if (hint) {
    const h = el('p', 'auth-hint', hint);
    h.id = `${input.id}-hint`;
    input.setAttribute('aria-describedby', h.id);
    wrap.append(h);
  }
  return wrap;
}

function passwordInput(id, autocomplete) {
  const input = el('input', 'auth-input');
  input.type = 'password';
  input.id = id;
  input.name = id;
  input.autocomplete = autocomplete || 'current-password';
  input.required = true;
  input.spellcheck = false;
  return input;
}

function labelInput(id) {
  const input = el('input', 'auth-input');
  input.type = 'text';
  input.id = id;
  input.name = 'label';
  input.maxLength = 40;
  input.placeholder = 'This machine, e.g. dispatch PC';
  input.autocomplete = 'off';
  return input;
}

/** Shared card chrome: wordmark, title, optional hint, form, error slot. */
function card({ title, hint, fields, submitLabel, footnote }) {
  const root = el('div', 'auth');
  const box = el('div', 'auth-card');
  const form = el('form', 'auth-form');
  form.noValidate = true;

  const errorBox = el('p', 'auth-error');
  errorBox.setAttribute('role', 'alert');
  errorBox.hidden = true;

  const btn = el('button', 'auth-submit', submitLabel);
  btn.type = 'submit';

  form.append(...fields, errorBox, btn);
  box.append(el('p', 'auth-wordmark', PRODUCT), el('h1', 'auth-title', title));
  if (hint) box.append(el('p', 'auth-hint', hint));
  box.append(form);
  if (footnote) box.append(el('p', 'auth-footnote', footnote));
  root.append(box);
  return { root, form, errorBox, btn };
}

function showError(errorBox, message) {
  errorBox.textContent = message;
  errorBox.hidden = false;
}

function clearError(errorBox) {
  errorBox.textContent = '';
  errorBox.hidden = true;
}

/** Shows an error and, when the server returned attempt counts, appends them. */
function showLoginError(errorBox, info) {
  showError(errorBox, info.message);
  if (info.attemptsLeft !== null) {
    errorBox.append(document.createTextNode(' '), el('span', 'auth-note', attemptsText(info.attemptsLeft)));
  }
}

/**
 * Live lockout countdown. Disables submit until zero, then re-enables and
 * clears the message. Returns a stop function.
 */
function startLockout(ctx, untilEpoch) {
  const { form, btn, errorBox } = ctx;
  let timer = null;

  const onCapture = (e) => {
    if (btn.disabled) e.preventDefault();
  };
  form.addEventListener('submit', onCapture, true);

  let stopped = false;
  const stop = () => {
    if (stopped) return;
    stopped = true;
    if (timer) clearInterval(timer);
    timer = null;
    form.removeEventListener('submit', onCapture, true);
    ctx.locked = false;
  };

  const tick = () => {
    const remaining = untilEpoch - Date.now();
    if (remaining <= 0) {
      stop();
      btn.disabled = false;
      btn.textContent = 'Sign in';
      clearError(errorBox);
      return;
    }
    ctx.locked = true;
    btn.disabled = true;
    showError(errorBox, `Too many attempts. Try again in ${formatCountdown(remaining)}.`);
    btn.textContent = `Sign in (${formatCountdown(remaining)})`;
  };

  ctx.locked = true;
  btn.disabled = true;
  tick();
  if (!stopped) timer = setInterval(tick, 250);

  return stop;
}

/* ------------------------------------------------------------------ setup */

export function renderSetup({ onAuthed, onNeedsSetup } = {}) {
  const password = passwordInput('setup-password', 'new-password');
  const label = labelInput('setup-label');
  const ctx = card({
    title: 'Set the admin password',
    hint: 'At least 12 characters.',
    fields: [field('Password', password), field('Label (optional)', label)],
    submitLabel: 'Set password',
  });

  let busy = false;
  ctx.form.addEventListener('submit', async (e) => {
    e.preventDefault();
    if (busy) return;
    clearError(ctx.errorBox);
    busy = true;
    ctx.btn.disabled = true;
    ctx.btn.textContent = 'Setting…';
    try {
      const result = await auth.setup(password.value, label.value.trim() || undefined);
      const info = failure(result, null);
      if (info) {
        showError(ctx.errorBox, info.message);
        if (info.kind === 'unavailable' && onNeedsSetup) onNeedsSetup();
        return;
      }
      if (onAuthed) onAuthed();
    } catch (err) {
      const info = failure(null, err);
      showError(ctx.errorBox, info.message);
      if (info.kind === 'unavailable' && onNeedsSetup) onNeedsSetup();
    } finally {
      busy = false;
      ctx.btn.disabled = false;
      ctx.btn.textContent = 'Set password';
    }
  });

  queueMicrotask(() => password.focus());
  return ctx.root;
}

/* ------------------------------------------------------------------ login */

export function renderLogin({ onAuthed, onNeedsSetup, lockoutUntil } = {}) {
  const password = passwordInput('login-password');
  const label = labelInput('login-label');
  const ctx = card({
    title: 'Sign in',
    fields: [field('Password', password), field('Label (optional)', label)],
    submitLabel: 'Sign in',
    footnote: 'Admin console for this machine.',
  });

  let stopLockout = null;
  const lock = (until) => {
    if (stopLockout) stopLockout();
    stopLockout = startLockout(ctx, until);
  };
  if (Number.isFinite(lockoutUntil) && lockoutUntil > Date.now()) lock(lockoutUntil);

  ctx.root.__cleanup = () => { if (stopLockout) stopLockout(); };

  let busy = false;
  ctx.form.addEventListener('submit', async (e) => {
    e.preventDefault();
    if (busy || ctx.btn.disabled) return;
    clearError(ctx.errorBox);
    busy = true;
    const wasEnabled = !ctx.btn.disabled;
    ctx.btn.disabled = true;
    ctx.btn.textContent = 'Signing in…';
    try {
      const result = await auth.login(password.value, label.value.trim() || undefined);
      const info = failure(result, null);
      if (info) {
        // A 503 is server unavailability, not a missing password: never bounce
        // a login attempt to the setup screen for it.
        showLoginError(ctx.errorBox, info);
        if (info.retryAfter !== null) {
          lock(Date.now() + info.retryAfter * 1000);
          return;
        }
        return;
      }
      if (onAuthed) onAuthed();
    } catch (err) {
      const info = failure(null, err);
      showLoginError(ctx.errorBox, info);
      if (info.retryAfter !== null) {
        lock(Date.now() + info.retryAfter * 1000);
        return;
      }
    } finally {
      busy = false;
      if (wasEnabled && !ctx.locked) {
        ctx.btn.disabled = false;
        ctx.btn.textContent = 'Sign in';
      }
    }
  });

  queueMicrotask(() => password.focus());
  return ctx.root;
}

export function renderAuth({ mode, onAuthed, onNeedsSetup, lockoutUntil } = {}) {
  return mode === 'setup'
    ? renderSetup({ onAuthed, onNeedsSetup })
    : renderLogin({ onAuthed, onNeedsSetup, lockoutUntil });
}

/* -------------------------------------------------------- change password */

/**
 * Change-password dialog: current + new + confirm.
 * The server revokes every other session; this session is kept.
 */
export function openChangePassword({ onSignedOut } = {}) {
  const overlay = el('div', 'auth-overlay');
  const dialog = el('div', 'auth-dialog');
  dialog.setAttribute('role', 'dialog');
  dialog.setAttribute('aria-modal', 'true');
  dialog.setAttribute('aria-labelledby', 'cpw-title');

  const title = el('h2', 'auth-dialog-title', 'Change password');
  title.id = 'cpw-title';
  const desc = el('p', 'auth-dialog-desc', 'Other sessions are signed out when the password changes.');

  const current = passwordInput('cpw-current');
  const next = passwordInput('cpw-new', 'new-password');
  const confirm = passwordInput('cpw-confirm', 'new-password');

  const errorBox = el('p', 'auth-error');
  errorBox.setAttribute('role', 'alert');
  errorBox.hidden = true;

  const cancel = el('button', 'auth-secondary', 'Cancel');
  cancel.type = 'button';
  const save = el('button', 'auth-submit', 'Change password');
  save.type = 'submit';
  const actions = el('div', 'auth-dialog-actions');
  actions.append(cancel, save);

  const form = el('form', 'auth-form');
  form.noValidate = true;
  form.append(
    field('Current password', current),
    field('New password', next, 'At least 12 characters.'),
    field('Confirm new password', confirm),
    errorBox,
    actions,
  );
  dialog.append(title, desc, form);
  overlay.append(dialog);
  document.body.append(overlay);

  let timer = null;
  const stopCountdown = () => { if (timer) clearInterval(timer); timer = null; };

  const close = () => {
    stopCountdown();
    document.removeEventListener('keydown', onKey, true);
    overlay.remove();
    if (opener && typeof opener.focus === 'function') opener.focus();
  };

  const lock = (retryAfter) => {
    const until = Date.now() + retryAfter * 1000;
    save.disabled = true;
    const tick = () => {
      const remaining = until - Date.now();
      if (remaining <= 0) {
        stopCountdown();
        save.disabled = false;
        save.textContent = 'Change password';
        clearError(errorBox);
        return;
      }
      showError(errorBox, `Too many attempts. Try again in ${formatCountdown(remaining)}.`);
      save.textContent = `Change password (${formatCountdown(remaining)})`;
    };
    tick();
    timer = setInterval(tick, 250);
  };

  const onKey = (e) => {
    if (e.key === 'Escape') {
      e.preventDefault();
      close();
      return;
    }
    if (e.key !== 'Tab') return;
    const nodes = overlay.querySelectorAll('input, button');
    if (!nodes.length) return;
    const first = nodes[0];
    const last = nodes[nodes.length - 1];
    if (e.shiftKey && document.activeElement === first) {
      e.preventDefault();
      last.focus();
    } else if (!e.shiftKey && document.activeElement === last) {
      e.preventDefault();
      first.focus();
    }
  };

  const opener = document.activeElement;
  document.addEventListener('keydown', onKey, true);
  cancel.addEventListener('click', close);
  overlay.addEventListener('mousedown', (e) => { if (e.target === overlay) close(); });

  let busy = false;
  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    if (busy || save.disabled) return;
    clearError(errorBox);
    if (next.value !== confirm.value) {
      showError(errorBox, 'Passwords do not match.');
      return;
    }
    busy = true;
    save.disabled = true;
    save.textContent = 'Saving…';
    try {
      const result = await auth.changePassword(current.value, next.value);
      const info = failure(result, null);
      if (info) {
        showError(errorBox, info.message);
        if (info.attemptsLeft !== null) {
          errorBox.append(document.createTextNode(' '), el('span', 'auth-note', attemptsText(info.attemptsLeft)));
        }
        if (info.retryAfter !== null) {
          lock(info.retryAfter);
          return;
        }
        if (info.kind === 'auth') {
          close();
          if (onSignedOut) onSignedOut();
        }
        return;
      }
      close();
      showToast('Password changed. Other sessions were signed out.', { kind: 'success' });
    } catch (err) {
      const info = failure(null, err);
      showError(errorBox, info.message);
      if (info.attemptsLeft !== null) {
        errorBox.append(document.createTextNode(' '), el('span', 'auth-note', attemptsText(info.attemptsLeft)));
      }
      if (info.retryAfter !== null) {
        lock(info.retryAfter);
        return;
      }
      if (info.kind === 'auth') {
        close();
        if (onSignedOut) onSignedOut();
      }
    } finally {
      busy = false;
      if (!timer) {
        save.disabled = false;
        save.textContent = 'Change password';
      }
    }
  });

  queueMicrotask(() => current.focus());
}
