/* ==========================================================================
   ELD Tools Hub — UI primitives (vanilla ES module)
   No framework, no build, no dependencies. Exports DOM factories.
   All styling comes from tokens.css via primitives.css.
   ========================================================================== */

let uid = 0;
const nextId = (prefix) => `${prefix}-${++uid}`;

/* --------------------------------------------------------------------------
   Tiny DOM helper. Never injects HTML strings.
   -------------------------------------------------------------------------- */

export function el(tag, props = {}, ...children) {
  const node = document.createElement(tag);
  for (const [key, value] of Object.entries(props || {})) {
    if (value == null || value === false) continue;
    if (key === 'class' || key === 'className') node.className = value;
    else if (key === 'text') node.textContent = value;
    else if (key === 'style' && typeof value === 'object') {
      for (const [prop, val] of Object.entries(value)) {
        if (val == null) continue;
        /* setProperty needs kebab-case CSS names, but callers write camelCase
           (fontSize, fontFamily, whiteSpace, …) which the browser silently
           discards. Normalise so inline styles actually apply. */
        const cssProp = prop.startsWith('--') ? prop : prop.replace(/[A-Z]/g, (m) => '-' + m.toLowerCase());
        node.style.setProperty(cssProp, String(val));
      }
    } else if (key === 'dataset') Object.assign(node.dataset, value);
    else if (key === 'on' && typeof value === 'object') {
      for (const [event, handler] of Object.entries(value)) {
        if (typeof handler === 'function') node.addEventListener(event, handler);
      }
    } else if (/^on[A-Z]/.test(key) && typeof value === 'function') {
      /* camelCase handler props: onClick, onInput, onChange, onKeydown, … */
      node.addEventListener(key.slice(2).toLowerCase(), value);
    } else if (key === 'attrs' && typeof value === 'object') {
      for (const [attr, val] of Object.entries(value)) {
        if (val == null || val === false) continue;
        node.setAttribute(attr, val === true ? '' : String(val));
      }
    } else if (key in node && key !== 'list' && key !== 'form') {
      try {
        node[key] = value;
      } catch {
        node.setAttribute(key, String(value));
      }
    } else {
      node.setAttribute(key, String(value));
    }
  }
  append(node, children);
  return node;
}

function append(parent, children) {
  for (const child of children.flat(Infinity)) {
    if (child == null || child === false || child === true) continue;
    parent.appendChild(child instanceof Node ? child : document.createTextNode(String(child)));
  }
}

function svg(d, size = 10) {
  const ns = 'http://www.w3.org/2000/svg';
  const s = document.createElementNS(ns, 'svg');
  s.setAttribute('viewBox', '0 0 10 10');
  s.setAttribute('width', String(size));
  s.setAttribute('height', String(size));
  s.setAttribute('aria-hidden', 'true');
  s.setAttribute('focusable', 'false');
  const path = document.createElementNS(ns, 'path');
  path.setAttribute('d', d);
  path.setAttribute('fill', 'none');
  path.setAttribute('stroke', 'currentColor');
  path.setAttribute('stroke-width', '1.5');
  path.setAttribute('stroke-linecap', 'round');
  path.setAttribute('stroke-linejoin', 'round');
  s.appendChild(path);
  return s;
}

const CHEVRON_DOWN = 'M2 4l3 3 3-3';
const CHEVRON_UP = 'M2 7l3-3 3 3';
const CHEVRON_RIGHT = 'M4 2l3 3-3 3';

/* --------------------------------------------------------------------------
   Formatting
   -------------------------------------------------------------------------- */

const EM_DASH = '\u2014';

function toMs(value) {
  if (value == null || value === '') return null;
  if (typeof value === 'number') return value < 1e12 ? value * 1000 : value;
  const ms = Date.parse(value);
  return Number.isNaN(ms) ? null : ms;
}

function absoluteTime(ms) {
  return new Date(ms).toISOString().replace('T', ' ').replace('.000Z', ' UTC').replace('Z', ' UTC');
}

function relativeTime(value) {
  const ms = toMs(value);
  if (ms == null) return null;
  const delta = Math.round((Date.now() - ms) / 1000);
  const future = delta < 0;
  const n = Math.abs(delta);
  let out;
  if (n < 45) out = 'just now';
  else if (n < 3600) out = `${Math.round(n / 60)}m`;
  else if (n < 86400) out = `${Math.round(n / 3600)}h`;
  else if (n < 2592000) out = `${Math.round(n / 86400)}d`;
  else out = `${Math.round(n / 2592000)}mo`;
  if (out === 'just now') return future ? 'in a moment' : out;
  return future ? `in ${out}` : `${out} ago`;
}

function formatBytes(value) {
  const n = Number(value);
  if (!Number.isFinite(n)) return null;
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(n < 10240 ? 1 : 0)} KB`;
  if (n < 1024 * 1024 * 1024) return `${(n / (1024 * 1024)).toFixed(1)} MB`;
  return `${(n / (1024 * 1024 * 1024)).toFixed(1)} GB`;
}

function formatCount(value) {
  const n = Number(value);
  if (!Number.isFinite(n)) return null;
  return n.toLocaleString('en-US');
}

const FORMATTERS = {
  plain: (v) => (v == null ? null : String(v)),
  relative: relativeTime,
  datetime: (v) => {
    const ms = toMs(v);
    return ms == null ? null : absoluteTime(ms);
  },
  bytes: formatBytes,
  count: formatCount,
};

function getField(row, key) {
  if (!row || key == null) return undefined;
  if (!String(key).includes('.')) return row[key];
  return String(key).split('.').reduce((acc, part) => (acc == null ? undefined : acc[part]), row);
}

/* --------------------------------------------------------------------------
   Inline indicators: badge, toggle, spinner-free skeleton
   -------------------------------------------------------------------------- */

const TONES = new Set(['neutral', 'success', 'warning', 'danger']);

export function badge(text, { tone = 'neutral', title } = {}) {
  const t = TONES.has(tone) ? tone : 'neutral';
  return el('span', { class: `ui-badge ui-badge--${t}`, text: text == null ? EM_DASH : String(text), title });
}

export function toggle({ checked = false, disabled = false, label = 'Toggle', title, onChange } = {}) {
  const button = el('button', {
    class: 'ui-toggle',
    type: 'button',
    attrs: {
      role: 'switch',
      'aria-checked': checked ? 'true' : 'false',
      'aria-label': label,
    },
    title: title || undefined,
    disabled,
  }, el('span', { class: 'ui-toggle-knob', attrs: { 'aria-hidden': 'true' } }));
  if (disabled && !title) button.title = 'Unavailable';
  if (onChange) {
    button.addEventListener('click', () => {
      const next = button.getAttribute('aria-checked') !== 'true';
      button.setAttribute('aria-checked', next ? 'true' : 'false');
      onChange(next);
    });
  }
  return button;
}

/* --------------------------------------------------------------------------
   Buttons
   -------------------------------------------------------------------------- */

const VARIANTS = new Set(['primary', 'secondary', 'ghost', 'danger']);

export function button(label, {
  variant = 'secondary',
  onClick,
  disabled = false,
  title,
  icon = false,
  type = 'button',
  attrs = {},
} = {}) {
  const v = VARIANTS.has(variant) ? variant : 'secondary';
  const node = el('button', {
    class: `ui-btn ui-btn--${v}${icon ? ' ui-btn--icon' : ''}`,
    type,
    attrs,
    disabled,
    title: title || undefined,
  }, label);
  if (disabled && !title) node.title = 'Unavailable';
  if (onClick) node.addEventListener('click', onClick);
  return node;
}

/* --------------------------------------------------------------------------
   Inputs & fields
   -------------------------------------------------------------------------- */

export function input({
  type = 'text',
  value = '',
  name,
  id,
  placeholder,
  disabled = false,
  required = false,
  readOnly = false,
  mono = false,
  min,
  max,
  minLength,
  maxLength,
  step,
  autocomplete,
  ariaLabel,
  title,
  onInput,
  onChange,
  onKeydown,
} = {}) {
  const attrs = {};
  if (ariaLabel) attrs['aria-label'] = ariaLabel;
  if (autocomplete) attrs.autocomplete = autocomplete;
  if (type === 'textarea') {
    const area = el('textarea', {
      class: `ui-input ui-textarea${mono ? ' ui-input--mono' : ''}`,
      name, id, placeholder, disabled, required, readOnly, title,
      attrs,
      rows: 3,
    });
    area.value = value == null ? '' : String(value);
    if (minLength != null) area.minLength = minLength;
    if (maxLength != null) area.maxLength = maxLength;
    if (onInput) area.addEventListener('input', onInput);
    if (onChange) area.addEventListener('change', onChange);
    if (onKeydown) area.addEventListener('keydown', onKeydown);
    return area;
  }
  const node = el('input', {
    class: `ui-input${mono ? ' ui-input--mono' : ''}`,
    type,
    name, id, placeholder, disabled, required, readOnly, title,
    attrs,
    autocomplete: autocomplete || (type === 'password' ? 'current-password' : 'off'),
  });
  node.value = value == null ? '' : String(value);
  if (min != null) node.min = min;
  if (max != null) node.max = max;
  if (minLength != null) node.minLength = minLength;
  if (maxLength != null) node.maxLength = maxLength;
  if (step != null) node.step = step;
  if (onInput) node.addEventListener('input', onInput);
  if (onChange) node.addEventListener('change', onChange);
  if (onKeydown) node.addEventListener('keydown', onKeydown);
  return node;
}

export function select({
  options = [],
  value,
  name,
  id,
  disabled = false,
  ariaLabel,
  onChange,
  title,
} = {}) {
  const node = el('select', {
    class: 'ui-input ui-select',
    name, id, disabled, title,
    attrs: ariaLabel ? { 'aria-label': ariaLabel } : {},
  });
  for (const opt of options) {
    const valueKey = typeof opt === 'object' ? opt.value : opt;
    const label = typeof opt === 'object' ? opt.label : String(opt);
    node.appendChild(el('option', { value: valueKey, text: label }));
  }
  if (value != null) node.value = String(value);
  if (onChange) node.addEventListener('change', onChange);
  return node;
}

export function field({ label, input: control, hint, error, required = false, id } = {}) {
  const controlId = id || control?.id || nextId('ui-field');
  if (control && !control.id) control.id = controlId;
  const hintId = hint ? nextId('ui-hint') : null;
  const errorId = error ? nextId('ui-error') : null;
  const describedBy = [hintId, errorId].filter(Boolean).join(' ');

  if (control) {
    if (describedBy) control.setAttribute('aria-describedby', describedBy);
    if (error) control.setAttribute('aria-invalid', 'true');
    else control.removeAttribute('aria-invalid');
    if (error) control.classList.add('ui-input--invalid');
  }

  const wrap = el('div', { class: 'ui-field' },
    label ? el('label', { class: 'ui-field-label', attrs: { for: controlId } },
      label,
      required ? el('span', { class: 'ui-field-required', text: '*', attrs: { 'aria-hidden': 'true' } }) : null,
    ) : null,
    control || null,
    hint ? el('div', { class: 'ui-field-hint', id: hintId, text: hint }) : null,
    error ? el('div', { class: 'ui-field-error', id: errorId, attrs: { role: 'alert' }, text: String(error) }) : null,
  );

  wrap.setError = (message) => {
    const existing = wrap.querySelector('.ui-field-error');
    if (existing) existing.remove();
    if (!message) {
      if (control) {
        control.classList.remove('ui-input--invalid');
        control.removeAttribute('aria-invalid');
      }
      return;
    }
    const msgId = nextId('ui-error');
    const node = el('div', { class: 'ui-field-error', id: msgId, attrs: { role: 'alert' }, text: String(message) });
    wrap.appendChild(node);
    if (control) {
      control.classList.add('ui-input--invalid');
      control.setAttribute('aria-invalid', 'true');
      const ids = (control.getAttribute('aria-describedby') || '').split(/\s+/).filter(Boolean);
      ids.push(msgId);
      control.setAttribute('aria-describedby', ids.join(' '));
    }
  };
  wrap.control = control;
  return wrap;
}

/* --------------------------------------------------------------------------
   Skeleton / empty / error states
   -------------------------------------------------------------------------- */

export function skeleton({ rows = 3, block = false } = {}) {
  const wrap = el('div', { class: block ? 'ui-skeleton ui-skeleton--blocks' : 'ui-skeleton', attrs: { 'aria-hidden': 'true' } });
  for (let i = 0; i < rows; i += 1) {
    wrap.appendChild(el('div', { class: block ? 'ui-skeleton-block' : 'ui-skeleton-line' }));
  }
  return wrap;
}

export function emptyState({ title, hint, action } = {}) {
  return el('div', { class: 'ui-empty' },
    el('div', { class: 'ui-empty-title', text: title || 'Nothing here yet.' }),
    hint ? el('div', { class: 'ui-empty-hint', text: hint }) : null,
    action ? el('div', { class: 'ui-empty-action' },
      button(action.label, { variant: action.variant || 'secondary', onClick: action.onClick, disabled: action.disabled, title: action.title }),
    ) : null,
  );
}

export function errorState({ message, retry, retryLabel = 'Retry' } = {}) {
  return el('div', { class: 'ui-error-state' },
    el('div', { class: 'ui-error-message', attrs: { role: 'alert' }, text: message == null ? 'Something went wrong.' : String(message) }),
    retry ? el('div', { class: 'ui-error-action' }, button(retryLabel, { variant: 'secondary', onClick: retry })) : null,
  );
}

/* --------------------------------------------------------------------------
   Focus utilities
   -------------------------------------------------------------------------- */

const FOCUSABLE = [
  'a[href]',
  'button:not([disabled])',
  'input:not([disabled]):not([type="hidden"])',
  'select:not([disabled])',
  'textarea:not([disabled])',
  '[tabindex]:not([tabindex="-1"])',
].join(',');

function focusableIn(root) {
  return Array.from(root.querySelectorAll(FOCUSABLE)).filter((node) => {
    if (node.hidden || node.closest('[hidden]')) return false;
    return node.getClientRects().length > 0;
  });
}

export function focusTrap(root) {
  const onKeydown = (event) => {
    if (event.key !== 'Tab') return;
    const items = focusableIn(root);
    if (!items.length) {
      event.preventDefault();
      return;
    }
    const first = items[0];
    const last = items[items.length - 1];
    const active = document.activeElement;
    if (!root.contains(active)) {
      event.preventDefault();
      first.focus();
      return;
    }
    if (event.shiftKey && active === first) {
      event.preventDefault();
      last.focus();
    } else if (!event.shiftKey && active === last) {
      event.preventDefault();
      first.focus();
    }
  };
  root.addEventListener('keydown', onKeydown);
  return () => root.removeEventListener('keydown', onKeydown);
}

export function restoreFocus(target) {
  if (!target) return;
  const run = () => {
    const node = typeof target === 'function' ? target() : target;
    if (node && typeof node.focus === 'function') node.focus({ preventScroll: true });
  };
  if (typeof requestAnimationFrame === 'function') requestAnimationFrame(run);
  else run();
}

/* --------------------------------------------------------------------------
   View preservation: keep caret, focus and scroll across an unavoidable
   re-render. Identity is a structural path plus, when the node lives in a
   keyed row, its data-row-key + cell index (survives row reordering).
   -------------------------------------------------------------------------- */

function pathOf(node, root) {
  const path = [];
  let cursor = node;
  while (cursor && cursor !== root && cursor.parentNode) {
    const parent = cursor.parentNode;
    const tag = cursor.tagName || '#';
    let index = 0;
    for (const sibling of parent.children) {
      if (sibling === cursor) break;
      if ((sibling.tagName || '#') === tag) index += 1;
    }
    path.unshift({ tag, index });
    cursor = parent;
  }
  return path;
}

function nodeAtPath(root, path) {
  let cursor = root;
  for (const step of path) {
    if (!cursor) return null;
    let seen = 0;
    let found = null;
    for (const child of cursor.children) {
      if ((child.tagName || '#') === step.tag) {
        if (seen === step.index) { found = child; break; }
        seen += 1;
      }
    }
    cursor = found;
  }
  return cursor || null;
}

function isFieldNode(node) {
  return !!node && (node.tagName === 'INPUT' || node.tagName === 'TEXTAREA' || node.tagName === 'SELECT');
}

/**
 * Capture the focused element (and caret) inside `root`. Returns null when
 * focus is outside `root` so callers never steal focus from elsewhere.
 */
export function captureFocus(root = document) {
  const node = document.activeElement;
  if (!node || node === document.body || !root.contains(node)) return null;
  const row = node.closest('[data-row-key]');
  const td = node.closest('td');
  const field = isFieldNode(node);
  return {
    path: pathOf(node, root),
    rowKey: row ? row.getAttribute('data-row-key') : null,
    cellIndex: td ? td.cellIndex : -1,
    tag: node.tagName,
    field,
    selectionStart: field && typeof node.selectionStart === 'number' ? node.selectionStart : null,
    selectionEnd: field && typeof node.selectionEnd === 'number' ? node.selectionEnd : null,
    scrollTop: field ? node.scrollTop : 0,
  };
}

function applyCaret(node, saved) {
  if (!saved.field || saved.selectionStart == null) return;
  if (typeof node.setSelectionRange !== 'function') return;
  try {
    const max = node.value == null ? 0 : String(node.value).length;
    const start = Math.min(saved.selectionStart, max);
    const end = Math.min(saved.selectionEnd == null ? start : saved.selectionEnd, max);
    if (node.tagName === 'SELECT') return;
    node.setSelectionRange(start, end);
  } catch {
    /* input types without selection support */
  }
}

/** Restore a `captureFocus` snapshot. Safe to call when nothing moved. */
export function restoreFocusState(saved, root = document) {
  if (!saved) return;
  let node = nodeAtPath(root, saved.path);
  if (!node || !node.isConnected) {
    if (saved.rowKey != null) {
      const row = root.querySelector(`[data-row-key="${CSS.escape(saved.rowKey)}"]`);
      if (row && saved.cellIndex >= 0) {
        const td = row.children[saved.cellIndex];
        if (td) node = td.querySelector('input, textarea, button, a[href], select') || nodeAtPath(root, saved.path);
      }
    }
  }
  if (!node || !node.isConnected || typeof node.focus !== 'function') return;
  if (document.activeElement === node) {
    applyCaret(node, saved);
    return;
  }
  node.focus({ preventScroll: true });
  applyCaret(node, saved);
}

/**
 * Capture scroll offsets of `document.scrollingElement` and every scrolled
 * descendant of `root`, keyed by structural path.
 */
export function captureScroll(root = document.body) {
  const offsets = [];
  const doc = document.scrollingElement || document.documentElement;
  if (doc && doc.scrollTop) offsets.push({ path: null, top: doc.scrollTop, left: doc.scrollLeft });
  if (!root) return offsets;
  for (const node of root.querySelectorAll('*')) {
    if (node.scrollTop || node.scrollLeft) {
      offsets.push({ path: pathOf(node, root), top: node.scrollTop, left: node.scrollLeft });
    }
  }
  return offsets;
}

/** Restore a `captureScroll` snapshot, clamping to the new content height. */
export function restoreScrollState(saved, root = document.body) {
  if (!saved || !saved.length) return;
  const doc = document.scrollingElement || document.documentElement;
  for (const entry of saved) {
    if (entry.path == null) {
      if (doc) {
        doc.scrollTop = entry.top;
        doc.scrollLeft = entry.left;
      }
      continue;
    }
    const node = nodeAtPath(root, entry.path);
    if (!node) continue;
    node.scrollTop = entry.top;
    node.scrollLeft = entry.left;
  }
}

/**
 * Run `render` while preserving focus, caret, and scroll positions.
 * Use around a full subtree rebuild; keyed updates should not need it.
 */
export function preserveView(root, render) {
  const focus = captureFocus(root);
  const scroll = captureScroll(root);
  try {
    return render();
  } finally {
    restoreScrollState(scroll, root);
    restoreFocusState(focus, root);
  }
}

/**
 * Cheap change-detection signature for a tuple of consumed store fields.
 * Objects/arrays are JSON-encoded; primitives are stringified.
 */
export function signature(values) {
  const parts = [];
  for (const value of values) {
    if (value == null) parts.push('');
    else if (typeof value === 'object') {
      try { parts.push(JSON.stringify(value)); } catch { parts.push('[object]'); }
    } else parts.push(String(value));
  }
  return parts.join('\u0001');
}

let scrollLocks = 0;
function lockScroll(locked) {
  if (locked) scrollLocks += 1;
  else scrollLocks = Math.max(0, scrollLocks - 1);
  document.body.style.overflow = scrollLocks > 0 ? 'hidden' : '';
}

/* Mark every body child inert except the overlay stack (drawer under modal
   stays inert while the modal is on top). Original inert state is restored. */
const overlayStack = [];

function applyInert() {
  for (const child of Array.from(document.body.children)) {
    if (child.tagName === 'SCRIPT' || child.tagName === 'STYLE' || child.tagName === 'LINK') continue;
    if (child.classList && child.classList.contains('ui-toast-stack')) continue;
    if (!child.hasAttribute('data-ui-prev-inert')) {
      child.setAttribute('data-ui-prev-inert', child.inert ? '1' : '0');
    }
    const active = overlayStack.length > 0 && overlayStack[overlayStack.length - 1] === child;
    const shouldInert = overlayStack.length > 0 && !active;
    child.inert = shouldInert;
    if (shouldInert) child.setAttribute('aria-hidden', 'true');
    else child.removeAttribute('aria-hidden');
  }
}

function setBackgroundInert(overlay, inert) {
  const index = overlayStack.indexOf(overlay);
  if (inert && index === -1) overlayStack.push(overlay);
  else if (!inert && index !== -1) overlayStack.splice(index, 1);
  applyInert();
  if (!overlayStack.length) {
    for (const child of Array.from(document.body.children)) {
      if (!child.hasAttribute('data-ui-prev-inert')) continue;
      const was = child.getAttribute('data-ui-prev-inert') === '1';
      child.inert = was;
      child.removeAttribute('data-ui-prev-inert');
    }
  }
}

/* --------------------------------------------------------------------------
   Table
   -------------------------------------------------------------------------- */

function sortValue(value) {
  if (value == null) return '';
  if (typeof value === 'number') return value;
  if (typeof value === 'boolean') return value ? 1 : 0;
  const ms = Date.parse(value);
  if (typeof value === 'string' && !Number.isNaN(ms) && /^\d{4}-\d{2}-\d{2}/.test(value)) return ms;
  return String(value).toLowerCase();
}

function compareRows(a, b, key) {
  const av = sortValue(getField(a, key));
  const bv = sortValue(getField(b, key));
  if (av < bv) return -1;
  if (av > bv) return 1;
  return 0;
}

export function createTable({
  columns = [],
  rows = [],
  getRowKey,
  rowKey = 'id',
  selectable = false,
  selectedIds = [],
  onSelectionChange,
  sort = null,
  onSort,
  onSortChange,
  onRowClick,
  rowActions = [],
  bulkActions = [],
  emptyState: emptyConfig,
  loading = false,
  error = null,
  expandedRow = null,
  caption = 'Records',
  stickyHeader = true,
} = {}) {
  const keyOf = (row) => {
    const raw = typeof getRowKey === 'function' ? getRowKey(row) : getField(row, getRowKey || rowKey);
    return raw == null ? '' : String(raw);
  };

  const expansion = expandedRow
    ? (typeof expandedRow === 'function'
      ? { enabled: true, renderExpanded: expandedRow }
      : { enabled: !!expandedRow.enabled, renderExpanded: expandedRow.renderExpanded || expandedRow.render })
    : { enabled: false, renderExpanded: null };

  const state = {
    rows: Array.isArray(rows) ? rows.slice() : [],
    sort: sort ? { ...sort } : null,
    selected: new Set((selectedIds || []).map(String)),
    loading: loading === true ? 'first' : loading,
    error,
    emptyState: emptyConfig || { title: 'No records.', hint: 'Nothing to show.' },
    expandedKey: null,
    focusIndex: 0,
  };

  if (state.sort && state.sort.key) {
    const dir = state.sort.dir === 'desc' ? -1 : 1;
    state.rows.sort((a, b) => dir * compareRows(a, b, state.sort.key));
  }

  const hasActionsColumn = columns.some((col) => col.kind === 'actions');
  const allColumns = hasActionsColumn || !rowActions.length
    ? columns.slice()
    : columns.concat([{ key: '__actions', label: 'Actions', width: 96, align: 'right', kind: 'actions' }]);

  /* Columns with `hideBelow` drop entirely (not scrolled) once the viewport is
     narrower than the breakpoint. Their data stays reachable in the row Drawer.
     `effectiveColumns` is recomputed by a single resize listener. */
  let viewportWidth = typeof window !== 'undefined' ? window.innerWidth : Infinity;
  let effectiveColumns = filterColumns();

  function filterColumns() {
    return allColumns.filter((col) => !col.hideBelow || viewportWidth >= col.hideBelow);
  }

  const table = el('table', { class: 'ui-table' });
  const colgroup = el('colgroup');
  const thead = el('thead', { class: 'ui-thead' });
  const tbody = el('tbody', { class: 'ui-tbody' });
  table.appendChild(colgroup);
  table.appendChild(thead);
  table.appendChild(tbody);

  const scroll = el('div', { class: 'ui-table-scroll' }, table);
  const bulk = el('div', { class: 'ui-bulkbar', attrs: { role: 'status', 'aria-live': 'polite' } });
  const wrap = el('div', { class: 'ui-table-wrap' }, bulk, scroll);

  if (caption) {
    table.insertBefore(el('caption', { class: 'ui-sr-only', text: caption }), table.firstChild);
  }

  const headerCheckbox = selectable
    ? el('input', {
      type: 'checkbox',
      class: 'ui-check',
      attrs: { 'aria-label': 'Select all rows' },
      dataset: { role: 'select-all' },
    })
    : null;

  function columnWidth(col) {
    return Number(col.width) > 0 ? Number(col.width) : 120;
  }

  function totalWidth() {
    let total = 0;
    if (selectable) total += 36;
    if (expansion.enabled) total += 28;
    for (const col of effectiveColumns) total += columnWidth(col);
    return total;
  }

  function cellClasses(col) {
    const classes = ['ui-td'];
    if (col.align === 'right') classes.push('ui-td--right');
    if (col.kind === 'mono') classes.push('ui-td--mono');
    if (col.kind === 'actions') classes.push('ui-td--actions');
    if (col.kind === 'toggle') classes.push('ui-td--toggle');
    return classes.join(' ');
  }

  let lastHeaderSig = null;
  function headerSignature() {
    return `${(state.sort && state.sort.key) || ''}:${(state.sort && state.sort.dir) || ''}:${effectiveColumns.map((c) => c.key).join(',')}:${selectable ? 1 : 0}:${expansion.enabled ? 1 : 0}`;
  }

  function buildHeader(force = false) {
    const sig = headerSignature();
    if (!force && sig === lastHeaderSig) {
      const min = totalWidth();
      table.style.setProperty('--table-min-width', `${min}px`);
      return;
    }
    lastHeaderSig = sig;
    colgroup.replaceChildren();
    thead.replaceChildren();
    if (selectable) {
      colgroup.appendChild(el('col', { style: { width: '36px' } }));
    }
    if (expansion.enabled) {
      colgroup.appendChild(el('col', { style: { width: '28px' } }));
    }
    for (const col of effectiveColumns) {
      colgroup.appendChild(el('col', { style: { width: `${columnWidth(col)}px` } }));
    }

    const tr = el('tr');
    if (selectable) {
      tr.appendChild(el('th', { class: 'ui-th ui-th--check', attrs: { scope: 'col' } }, headerCheckbox));
    }
    if (expansion.enabled) {
      tr.appendChild(el('th', { class: 'ui-th ui-th--expand', attrs: { scope: 'col' } },
        el('span', { class: 'ui-sr-only', text: 'Expand' })));
    }
    for (const col of effectiveColumns) {
      const activeSort = state.sort && state.sort.key === col.key ? state.sort.dir : null;
      const th = el('th', {
        class: `ui-th${col.align === 'right' ? ' ui-th--right' : ''}`,
        attrs: {
          scope: 'col',
          'aria-sort': col.sortable ? (activeSort === 'asc' ? 'ascending' : activeSort === 'desc' ? 'descending' : 'none') : null,
        },
      });
      if (col.sortable) {
        const sortButton = el('button', {
          class: 'ui-sort-btn',
          type: 'button',
          dataset: { sortKey: col.key },
          attrs: { 'aria-label': `Sort by ${col.label || col.key}` },
        },
        el('span', { class: 'ui-th-label', text: col.label || '' }),
        activeSort ? el('span', { class: 'ui-sort-icon' }, svg(activeSort === 'asc' ? CHEVRON_UP : CHEVRON_DOWN)) : null,
        );
        th.appendChild(sortButton);
      } else {
        th.appendChild(el('span', { class: 'ui-th-label', text: col.label || '' }));
      }
      tr.appendChild(th);
    }
    thead.appendChild(tr);

    const min = totalWidth();
    table.style.setProperty('--table-min-width', `${min}px`);
    table.style.setProperty('--table-col-count', String(effectiveColumns.length + (selectable ? 1 : 0) + (expansion.enabled ? 1 : 0)));
  }

  function cellContent(col, row) {
    const value = getField(row, col.key);
    if (typeof col.render === 'function') return { node: col.render(value, row), value };
    if (col.kind === 'actions') {
      return { node: actionsView(row), plain: 'actions' };
    }
    if (col.kind === 'toggle') {
      const checked = typeof col.checked === 'function' ? !!col.checked(row) : !!value;
      const disabled = typeof col.disabled === 'function' ? col.disabled(row) : false;
      return {
        node: toggle({
          checked,
          disabled,
          label: `${col.label || 'Toggle'} for ${rowLabel(row)}`,
          title: typeof col.toggleTitle === 'function' ? col.toggleTitle(row) : undefined,
          onChange: (next) => {
            if (typeof col.onToggle === 'function') col.onToggle(next, row);
          },
        }),
        value,
        plain: checked ? 'on' : 'off',
      };
    }
    const formatter = FORMATTERS[col.format] || FORMATTERS.plain;
    const formatted = formatter(value);

    if (value == null || formatted == null) {
      return {
        node: el('span', { class: 'ui-muted', text: EM_DASH, title: col.emptyTitle || 'No value' }),
        value,
        plain: col.emptyTitle || 'No value',
      };
    }
    if (col.kind === 'mono') {
      return { node: el('span', { class: 'ui-mono-value', text: formatted }), value, plain: formatted };
    }
    if (col.kind === 'badge') {
      const tone = typeof col.tone === 'function' ? col.tone(value, row) : (col.tone || (value === true ? 'success' : 'neutral'));
      const label = typeof value === 'object' ? (value.text ?? value.label) : formatted;
      return { node: badge(label, { tone }), value, plain: String(label) };
    }
    if (col.kind === 'link') {
      const href = typeof col.href === 'function' ? col.href(row) : (value && typeof value === 'object' ? value.href : col.href);
      const label = value && typeof value === 'object' ? (value.text ?? value.label) : formatted;
      if (!href) return { node: el('span', { text: label }), value, plain: String(label) };
      return {
        node: el('a', { href, text: label, target: col.external ? '_blank' : undefined, rel: col.external ? 'noopener noreferrer' : undefined, download: col.download ? '' : undefined }),
        value,
        plain: String(label),
      };
    }
    return { node: el('span', { class: 'ui-text-value', text: formatted }), value, plain: formatted };
  }

  function actionsView(row) {
    const wrapEl = el('div', { class: 'ui-actions' });
    const applicable = rowActions.filter((action) => (typeof action.hidden === 'function' ? !action.hidden(row) : true));
    const direct = applicable.slice(0, 2);
    const overflow = applicable.slice(2);
    for (const action of direct) {
      const disabled = typeof action.disabled === 'function' ? action.disabled(row) : !!action.disabled;
      const btn = el('button', {
        class: `ui-rowbtn${action.danger ? ' ui-rowbtn--danger' : ''}`,
        type: 'button',
        text: action.label,
        disabled,
        title: disabled ? (typeof action.disabledReason === 'function' ? action.disabledReason(row) : action.title || 'Unavailable') : (action.title || undefined),
      });
      if (!disabled) {
        btn.addEventListener('click', (event) => {
          event.stopPropagation();
          action.onClick(row);
        });
      }
      wrapEl.appendChild(btn);
    }
    if (overflow.length) {
      const trigger = el('button', {
        class: 'ui-rowbtn ui-rowbtn--more',
        type: 'button',
        text: '\u22ef',
        attrs: { 'aria-haspopup': 'menu', 'aria-expanded': 'false', 'aria-label': `More actions for ${rowLabel(row)}` },
      });
      wrapEl.appendChild(trigger);
      trigger.addEventListener('click', (event) => {
        event.stopPropagation();
        openMenu(wrapEl, trigger, overflow, row);
      });
    }
    return wrapEl;
  }

  let openMenuEl = null;
  let openMenuTrigger = null;
  let closeMenuGlobal = null;

  function closeMenu() {
    if (openMenuEl) openMenuEl.remove();
    if (openMenuTrigger) openMenuTrigger.setAttribute('aria-expanded', 'false');
    openMenuEl = null;
    openMenuTrigger = null;
    if (closeMenuGlobal) {
      document.removeEventListener('click', closeMenuGlobal, true);
      document.removeEventListener('keydown', closeMenuGlobal, true);
      window.removeEventListener('scroll', closeMenuGlobal, true);
      closeMenuGlobal = null;
    }
  }

  function openMenu(host, trigger, actions, row) {
    closeMenu();
    const menu = el('div', { class: 'ui-popover ui-menu', attrs: { role: 'menu' } });
    for (const action of actions) {
      const disabled = typeof action.disabled === 'function' ? action.disabled(row) : !!action.disabled;
      const item = el('button', {
        class: `ui-menu-item${action.danger ? ' ui-menu-item--danger' : ''}`,
        type: 'button',
        text: action.label,
        disabled,
        attrs: { role: 'menuitem' },
        title: disabled ? (action.disabledReason || 'Unavailable') : undefined,
      });
      if (!disabled) {
        item.addEventListener('click', () => {
          closeMenu();
          action.onClick(row);
        });
      }
      menu.appendChild(item);
    }
    /* Portalled to <body> so table overflow containers cannot clip it. */
    document.body.appendChild(menu);
    const rect = trigger.getBoundingClientRect();
    menu.style.setProperty('position', 'fixed');
    menu.style.setProperty('right', `${Math.max(8, window.innerWidth - rect.right)}px`);
    menu.style.setProperty('top', `${Math.min(rect.bottom + 4, window.innerHeight - 8)}px`);
    menu.style.removeProperty('min-width');
    trigger.setAttribute('aria-expanded', 'true');
    openMenuEl = menu;
    openMenuTrigger = trigger;
    const onDoc = (event) => {
      if (event.type === 'keydown') {
        if (event.key === 'Escape') {
          event.stopPropagation();
          const restore = trigger;
          closeMenu();
          restore.focus();
        }
        return;
      }
      if (!menu.contains(event.target) && !trigger.contains(event.target)) closeMenu();
    };
    closeMenuGlobal = onDoc;
    setTimeout(() => {
      document.addEventListener('click', onDoc, true);
      document.addEventListener('keydown', onDoc, true);
      window.addEventListener('scroll', onDoc, true);
    }, 0);
    const first = menu.querySelector('button:not([disabled])');
    if (first) first.focus();
  }

  function rowLabel(row) {
    return String(row.name ?? row.email ?? row.label ?? getField(row, rowKey) ?? 'row');
  }

  function makeExpanded(row) {
    const key = keyOf(row);
    if (state.expandedKey !== key || !expansion.renderExpanded) return null;
    const expandedCell = el('td', {
      class: 'ui-expanded-cell',
      attrs: { colspan: String(effectiveColumns.length + (selectable ? 1 : 0) + (expansion.enabled ? 1 : 0)) },
    });
    const content = expansion.renderExpanded(row);
    if (content) expandedCell.appendChild(content instanceof Node ? content : document.createTextNode(String(content)));
    const tr = el('tr', { class: 'ui-expanded-row', dataset: { rowKey: key } }, expandedCell);
    expandedCell.id = `expanded-${key}`;
    return tr;
  }

  /* Keyed row cache: key -> { tr, rowSig, cellSigs, row } */
  const rowNodes = new Map();
  let lastPaintSig = null;
  let lastRowSig = null;

  function rowSignature(row) {
    try {
      return JSON.stringify(row);
    } catch {
      return String(keyOf(row));
    }
  }

  function cellSignature(col, row) {
    if (col.kind === 'actions') return rowSignature(row);
    const value = getField(row, col.key);
    if (col.kind === 'toggle') {
      const checked = typeof col.checked === 'function' ? !!col.checked(row) : !!value;
      const disabled = typeof col.disabled === 'function' ? !!col.disabled(row) : false;
      return JSON.stringify([value ?? null, checked, disabled]);
    }
    if (typeof col.render === 'function') {
      /* A custom renderer may depend on any row field. The full row signature
         is the only sound comparison; rows are small and this is still far
         cheaper than rebuilding the DOM. */
      return rowSignature(row);
    }
    return JSON.stringify(value ?? null);
  }

  function cellNodesFor(col, row) {
    const content = cellContent(col, row);
    const td = el('td', { class: cellClasses(col) });
    if (col.kind === 'actions') {
      if (content.node) td.appendChild(content.node);
    } else {
      const trunc = el('div', { class: 'ui-cell-trunc' });
      if (content.node) trunc.appendChild(content.node);
      if (content.plain != null) trunc.title = String(content.plain);
      td.appendChild(trunc);
    }
    return { td, content };
  }

  function makeRow(row, index) {
    const key = keyOf(row);
    const selected = state.selected.has(key);
    const expanded = state.expandedKey === key;
    const tr = el('tr', {
      class: `ui-tr${selected ? ' ui-tr--selected' : ''}${expanded ? ' ui-tr--expanded' : ''}`,
      dataset: { rowKey: key, index: String(index) },
      attrs: { tabindex: index === state.focusIndex ? '0' : '-1', 'aria-selected': selectable ? String(selected) : null },
    });

    if (selectable) {
      const cb = el('input', {
        type: 'checkbox',
        class: 'ui-check',
        checked: selected,
        attrs: { 'aria-label': `Select ${rowLabel(row)}` },
        dataset: { role: 'select-row' },
      });
      tr.appendChild(el('td', { class: 'ui-td ui-td--check' }, cb));
    }
    if (expansion.enabled) {
      const btn = el('button', {
        class: 'ui-expand-btn',
        type: 'button',
        attrs: {
          'aria-expanded': expanded ? 'true' : 'false',
          ...(expanded ? { 'aria-controls': `expanded-${key}` } : {}),
          'aria-label': `Expand ${rowLabel(row)}`,
        },
        dataset: { role: 'expand' },
      }, el('span', { class: 'ui-chevron' }, svg(expanded ? CHEVRON_DOWN : CHEVRON_RIGHT)));
      tr.appendChild(el('td', { class: 'ui-td ui-td--expand' }, btn));
    }

    const cellSigs = [];
    for (const col of effectiveColumns) {
      const { td } = cellNodesFor(col, row);
      cellSigs.push(cellSignature(col, row));
      tr.appendChild(td);
    }
    return { tr, cellSigs, rowSig: rowSignature(row), row, expandedTr: null };
  }

  function patchRow(entry, row, index) {
    const key = keyOf(row);
    const { tr } = entry;
    const selected = state.selected.has(key);
    const expanded = state.expandedKey === key;
    tr.dataset.index = String(index);
    tr.className = `ui-tr${selected ? ' ui-tr--selected' : ''}${expanded ? ' ui-tr--expanded' : ''}`;
    tr.setAttribute('tabindex', index === state.focusIndex ? '0' : '-1');
    if (selectable) tr.setAttribute('aria-selected', String(selected));

    const base = (selectable ? 1 : 0) + (expansion.enabled ? 1 : 0);
    const rowSig = rowSignature(row);
    effectiveColumns.forEach((col, colIndex) => {
      let sig;
      if (typeof col.render === 'function' && col.kind !== 'toggle') sig = rowSig;
      else sig = cellSignature(col, row);
      if (sig === entry.cellSigs[colIndex]) return;
      const target = tr.children[base + colIndex];
      if (target) {
        const { td } = cellNodesFor(col, row);
        target.replaceChildren(...td.childNodes);
        if (target.className !== td.className) target.className = td.className;
      }
      entry.cellSigs[colIndex] = sig;
    });

    if (selectable) {
      const cb = tr.querySelector('[data-role="select-row"]');
      if (cb && cb.checked !== selected) cb.checked = selected;
    }
    if (expansion.enabled) {
      const btn = tr.querySelector('[data-role="expand"]');
      if (btn) {
        btn.setAttribute('aria-expanded', expanded ? 'true' : 'false');
        if (expanded) btn.setAttribute('aria-controls', `expanded-${key}`);
        else btn.removeAttribute('aria-controls');
        const chevron = btn.querySelector('.ui-chevron');
        if (chevron) chevron.replaceChildren(svg(expanded ? CHEVRON_DOWN : CHEVRON_RIGHT));
      }
    }
    entry.rowSig = rowSig;
    entry.row = row;
  }

  function renderStateRows() {
    const hasState = !!state.error || state.loading === 'first' || !state.rows.length;
    if (!hasState) return false;
    rowNodes.clear();
    tbody.replaceChildren();
    tbody.classList.toggle('ui-tbody--refetch', state.loading === 'refetch' && !state.error);

    if (state.error) {
      tbody.appendChild(stateRow(errorState({
        message: state.error.message,
        retry: state.error.retry,
        retryLabel: state.error.retryLabel,
      })));
      return true;
    }

    if (state.loading === 'first') {
      const colCount = effectiveColumns.length + (selectable ? 1 : 0) + (expansion.enabled ? 1 : 0);
      const frag = document.createDocumentFragment();
      for (let i = 0; i < 8; i += 1) {
        const tr = el('tr', { class: 'ui-tr ui-tr--skeleton' });
        for (let c = 0; c < colCount; c += 1) {
          tr.appendChild(el('td', { class: 'ui-td' }, el('div', { class: 'ui-skeleton-line' })));
        }
        frag.appendChild(tr);
      }
      tbody.appendChild(frag);
      return true;
    }

    tbody.appendChild(stateRow(emptyState(state.emptyState)));
    return true;
  }

  function buildRows() {
    const keepTop = scroll.scrollTop;
    const keepLeft = scroll.scrollLeft;
    if (renderStateRows()) {
      scroll.scrollTop = keepTop;
      scroll.scrollLeft = keepLeft;
      return;
    }

    state.focusIndex = Math.max(0, Math.min(state.focusIndex, state.rows.length - 1));
    tbody.classList.toggle('ui-tbody--refetch', state.loading === 'refetch' && !state.error);

    /* Drop any skeleton/state placeholder rows left over from a previous paint.
       They live outside rowNodes (which is clear()ed by renderStateRows), so the
       keyed reconciliation below would otherwise leave them stranded under the
       real rows. */
    for (const stale of tbody.querySelectorAll('.ui-tr--skeleton, .ui-tr--state')) {
      stale.remove();
    }

    const desiredSet = new Set(state.rows.map(keyOf));

    /* Remove rows whose key vanished (and their expansion row). */
    for (const [key, entry] of rowNodes) {
      if (!desiredSet.has(key)) {
        entry.tr.remove();
        if (entry.expandedTr) entry.expandedTr.remove();
        rowNodes.delete(key);
      }
    }

    /* Reuse keyed nodes. Rows are only moved when their order actually
       changed, so an unchanged table produces zero mutation records. */
    const desiredNodes = [];
    state.rows.forEach((row, index) => {
      const key = keyOf(row);
      let entry = rowNodes.get(key);
      if (!entry) {
        entry = makeRow(row, index);
        rowNodes.set(key, entry);
      } else {
        patchRow(entry, row, index);
      }

      /* Expanded detail is owned by the keyed entry, not rebuilt per paint. */
      const wantsExpanded = expansion.enabled && state.expandedKey === key;
      if (wantsExpanded && !entry.expandedTr) {
        entry.expandedTr = makeExpanded(row);
      } else if (!wantsExpanded && entry.expandedTr) {
        entry.expandedTr.remove();
        entry.expandedTr = null;
      }

      desiredNodes.push(entry.tr);
      if (entry.expandedTr) desiredNodes.push(entry.expandedTr);
    });

    let cursor = tbody.firstChild;
    for (const node of desiredNodes) {
      if (node === cursor) {
        cursor = cursor.nextSibling;
      } else {
        tbody.insertBefore(node, cursor);
      }
    }
    scroll.scrollTop = keepTop;
    scroll.scrollLeft = keepLeft;
    syncHeaderCheckbox();
  }

  /* Selection changes patch existing rows; they never rebuild the table. */
  function syncSelectionVisuals() {
    for (const [key, entry] of rowNodes) {
      const selected = state.selected.has(key);
      entry.tr.classList.toggle('ui-tr--selected', selected);
      if (selectable) entry.tr.setAttribute('aria-selected', String(selected));
      const cb = entry.tr.querySelector('[data-role="select-row"]');
      if (cb && cb.checked !== selected) cb.checked = selected;
    }
  }

  function stateRow(content) {
    return el('tr', { class: 'ui-tr ui-tr--state' },
      el('td', {
        class: 'ui-td ui-td--state',
        attrs: { colspan: String(effectiveColumns.length + (selectable ? 1 : 0) + (expansion.enabled ? 1 : 0)) },
      }, content),
    );
  }

  function syncHeaderCheckbox() {
    if (!headerCheckbox) return;
    const keys = state.rows.map(keyOf);
    const selectedCount = keys.filter((key) => state.selected.has(key)).length;
    headerCheckbox.checked = keys.length > 0 && selectedCount === keys.length;
    headerCheckbox.indeterminate = selectedCount > 0 && selectedCount < keys.length;
    headerCheckbox.disabled = keys.length === 0;
    headerCheckbox.title = keys.length === 0 ? 'No rows to select' : headerCheckbox.checked ? 'Clear selection' : 'Select all rows';
  }

  function renderBulk() {
    bulk.replaceChildren();
    const keys = state.rows.map(keyOf).filter((key) => state.selected.has(key));
    const show = selectable && keys.length > 0;
    bulk.hidden = !show;
    if (!show) return;
    bulk.appendChild(el('span', { class: 'ui-bulk-count', text: `${keys.length} selected` }));
    for (const action of bulkActions) {
      const disabled = typeof action.disabled === 'function'
        ? action.disabled(keys)
        : !!action.disabled;
      bulk.appendChild(button(action.label, {
        variant: action.variant || 'secondary',
        disabled,
        title: disabled ? (action.disabledReason || 'Unavailable') : undefined,
        onClick: () => action.onClick(keys, state.rows.filter((row) => state.selected.has(keyOf(row)))),
      }));
    }
    bulk.appendChild(el('button', {
      class: 'ui-rowbtn',
      type: 'button',
      text: 'Clear',
      onClick: clearSelection,
    }));
  }

  function emitSelection() {
    const keys = state.rows.map(keyOf).filter((key) => state.selected.has(key));
    const selectedRows = state.rows.filter((row) => state.selected.has(keyOf(row)));
    if (typeof onSelectionChange === 'function') onSelectionChange(keys, selectedRows);
    syncHeaderCheckbox();
    renderBulk();
  }

  function clearSelection() {
    state.selected.clear();
    syncSelectionVisuals();
    emitSelection();
  }

  function toggleRow(key) {
    if (state.selected.has(key)) state.selected.delete(key);
    else state.selected.add(key);
    syncSelectionVisuals();
    emitSelection();
  }

  function selectAll() {
    const allSelected = state.rows.length > 0 && state.rows.every((row) => state.selected.has(keyOf(row)));
    if (allSelected) state.selected.clear();
    else for (const row of state.rows) state.selected.add(keyOf(row));
    syncSelectionVisuals();
    emitSelection();
  }

  function applySort(key) {
    const col = effectiveColumns.find((c) => c.key === key);
    if (!col || !col.sortable) return;
    let next;
    if (!state.sort || state.sort.key !== key) next = { key, dir: 'asc' };
    else if (state.sort.dir === 'asc') next = { key, dir: 'desc' };
    else next = null;
    state.sort = next;
    if (next) {
      state.rows.sort((a, b) => (next.dir === 'asc' ? compareRows(a, b, key) : compareRows(b, a, key)));
    }
    buildHeader();
    buildRows();
    if (typeof onSort === 'function') onSort(next);
    if (typeof onSortChange === 'function') onSortChange(next);
  }

  function moveFocus(nextIndex) {
    if (!state.rows.length) return;
    const clamped = Math.max(0, Math.min(state.rows.length - 1, nextIndex));
    state.focusIndex = clamped;
    const trs = Array.from(tbody.querySelectorAll('tr.ui-tr[data-row-key]'));
    trs.forEach((tr, i) => tr.setAttribute('tabindex', i === clamped ? '0' : '-1'));
    const target = trs[clamped];
    if (target) target.focus();
  }

  /* ---- delegated listeners: attached exactly once ---- */

  wrap.addEventListener('click', (event) => {
    const sortBtn = event.target.closest('[data-sort-key]');
    if (sortBtn) {
      applySort(sortBtn.dataset.sortKey);
      return;
    }
    const expandBtn = event.target.closest('[data-role="expand"]');
    if (expandBtn) {
      const tr = expandBtn.closest('tr');
      const key = tr?.dataset.rowKey;
      state.expandedKey = state.expandedKey === key ? null : key;
      buildRows();
      return;
    }
    if (event.target.closest('input, button, a, label')) return;
    const tr = event.target.closest('tr.ui-tr[data-row-key]');
    if (!tr) return;
    const row = state.rows.find((item) => keyOf(item) === tr.dataset.rowKey);
    if (row && typeof onRowClick === 'function') onRowClick(row, Number(tr.dataset.index));
  });

  wrap.addEventListener('change', (event) => {
    const target = event.target;
    if (target === headerCheckbox) {
      selectAll();
      return;
    }
    if (target.matches('[data-role="select-row"]')) {
      const tr = target.closest('tr.ui-tr[data-row-key]');
      if (!tr) return;
      const key = tr.dataset.rowKey;
      if (target.checked) state.selected.add(key);
      else state.selected.delete(key);
      tr.classList.toggle('ui-tr--selected', target.checked);
      const row = state.rows.find((item) => keyOf(item) === key);
      if (target.checked && row) tr.setAttribute('aria-selected', 'true');
      else if (row) tr.setAttribute('aria-selected', 'false');
      emitSelection();
    }
  });

  tbody.addEventListener('keydown', (event) => {
    const tr = event.target.closest('tr.ui-tr[data-row-key]');
    if (!tr) return;
    const index = Number(tr.dataset.index);
    switch (event.key) {
      case 'ArrowDown':
        event.preventDefault();
        moveFocus(index + 1);
        break;
      case 'ArrowUp':
        event.preventDefault();
        moveFocus(index - 1);
        break;
      case 'Home':
        event.preventDefault();
        moveFocus(0);
        break;
      case 'End':
        event.preventDefault();
        moveFocus(state.rows.length - 1);
        break;
      case 'PageDown':
        event.preventDefault();
        moveFocus(index + 10);
        break;
      case 'PageUp':
        event.preventDefault();
        moveFocus(index - 10);
        break;
      case 'Enter': {
        if (event.target.closest('input, button, a')) return;
        event.preventDefault();
        const row = state.rows[index];
        if (row && typeof onRowClick === 'function') onRowClick(row, index);
        break;
      }
      case ' ': {
        if (!selectable || event.target.closest('input, button, a')) return;
        event.preventDefault();
        const key = tr.dataset.rowKey;
        state.focusIndex = index;
        toggleRow(key);
        const restored = tbody.querySelector(`tr.ui-tr[data-row-key="${CSS.escape(key)}"]`);
        if (restored) restored.focus();
        break;
      }
      default:
        break;
    }
  });

  function renderAll() {
    buildHeader();
    buildRows();
    renderBulk();
  }

  let resizeFrame = 0;
  function onResize() {
    if (resizeFrame) return;
    resizeFrame = requestAnimationFrame(() => {
      resizeFrame = 0;
      const width = window.innerWidth;
      if (width === viewportWidth) return;
      viewportWidth = width;
      const next = filterColumns();
      const changed = next.length !== effectiveColumns.length
        || next.some((col, i) => col !== effectiveColumns[i]);
      if (!changed) return;
      effectiveColumns = next;
      if (state.sort && !effectiveColumns.some((c) => c.key === state.sort.key)) {
        state.sort = null;
      }
      renderAll();
    });
  }
  window.addEventListener('resize', onResize);

  const handle = {
    el: wrap,
    update(nextRows, options = {}) {
      if (Array.isArray(nextRows)) {
        state.rows = nextRows.slice();
        state.error = null;
        state.loading = false;
      } else if (nextRows && typeof nextRows === 'object') {
        Object.assign(options, nextRows);
        if (Array.isArray(options.rows)) state.rows = options.rows.slice();
      }
      if ('loading' in options) state.loading = options.loading;
      if ('error' in options) state.error = options.error;
      if ('emptyState' in options && options.emptyState) state.emptyState = options.emptyState;
      if ('sort' in options) state.sort = options.sort ? { ...options.sort } : null;
      if ('selectedIds' in options && Array.isArray(options.selectedIds)) {
        state.selected = new Set(options.selectedIds.map(String));
      }
      const valid = new Set(state.rows.map(keyOf));
      for (const key of Array.from(state.selected)) {
        if (!valid.has(key)) state.selected.delete(key);
      }

      /* Skip the DOM pass when nothing the table renders actually changed.
         This is what makes identical background polls free. */
      const paintSig = JSON.stringify({
        keys: state.rows.map(keyOf),
        loading: state.loading,
        error: state.error && state.error.message ? state.error.message : state.error ? 'e' : null,
        empty: state.emptyState && state.emptyState.title ? state.emptyState.title : null,
        sort: state.sort || null,
        selected: Array.from(state.selected).sort(),
      });
      const rowSig = state.rows.map(rowSignature).join('\u0001');
      if (paintSig === lastPaintSig && rowSig === lastRowSig) {
        return;
      }
      lastPaintSig = paintSig;
      lastRowSig = rowSig;
      buildHeader();
      buildRows();
      renderBulk();
    },
    setLoading(value) {
      state.loading = value;
      buildRows();
    },
    setError(value) {
      state.error = value;
      buildRows();
    },
    setSort(value) {
      state.sort = value ? { ...value } : null;
      buildHeader();
    },
    getSelected() {
      return state.rows.filter((row) => state.selected.has(keyOf(row)));
    },
    clearSelection,
    focusRow(index = 0) {
      moveFocus(index);
    },
    destroy() {
      closeMenu();
      window.removeEventListener('resize', onResize);
      if (resizeFrame) cancelAnimationFrame(resizeFrame);
    },
  };

  renderAll();
  return handle;
}

/* --------------------------------------------------------------------------
   Drawer
   -------------------------------------------------------------------------- */

export function createDrawer({
  title,
  subtitle,
  tabs = [],
  onClose,
  width,
  shouldClose,
  initialFocus,
  footer = null,
  dirty = false,
  busy = false,
  error = null,
  closeOnEsc = true,
} = {}) {
  const titleId = nextId('ui-drawer-title');
  const panel = el('div', {
    class: 'ui-drawer',
    attrs: {
      role: 'dialog',
      'aria-modal': 'true',
      'aria-labelledby': titleId,
    },
  });
  if (width) panel.style.setProperty('--drawer-w', `${width}px`);

  const closeButton = el('button', {
    class: 'ui-btn ui-btn--ghost ui-btn--icon ui-drawer-close',
    type: 'button',
    text: '\u00d7',
    attrs: { 'aria-label': 'Close drawer' },
  });

  const errorBanner = el('div', { class: 'ui-banner ui-banner--danger', attrs: { role: 'alert' } });

  const head = el('div', { class: 'ui-drawer-head' },
    el('div', { class: 'ui-drawer-heading' },
      el('div', { class: 'ui-drawer-title', id: titleId, text: title || '' }),
      subtitle ? el('div', { class: 'ui-drawer-subtitle', text: subtitle }) : null,
    ),
    closeButton,
  );

  const tablist = el('div', { class: 'ui-drawer-tabs', attrs: { role: 'tablist', 'aria-label': 'Drawer sections' } });
  const bodyEl = el('div', { class: 'ui-drawer-body' });
  const foot = el('div', { class: 'ui-drawer-foot' });
  const footerNote = footer?.note ? el('div', { class: 'ui-drawer-note', text: footer.note }) : null;

  panel.append(head);
  if (tabs.length > 1) panel.appendChild(tablist);
  panel.append(errorBanner, bodyEl, foot);

  const overlay = el('div', { class: 'ui-drawer-overlay' }, panel);

  const state = {
    open: false,
    active: tabs.length ? tabs[0].id : null,
    rendered: new Set(),
    dirty: !!dirty,
    busy: !!busy,
    releaseTrap: null,
    invoker: null,
    footerBuilt: false,
  };

  function setError(message) {
    errorBanner.textContent = message == null ? '' : String(message);
    errorBanner.hidden = !message;
  }
  setError(error);

  function renderTabs() {
    tablist.replaceChildren();
    if (tabs.length < 2) return;
    tabs.forEach((tab, index) => {
      const selected = tab.id === state.active;
      const tabButton = el('button', {
        class: `ui-drawer-tab${selected ? ' is-active' : ''}`,
        type: 'button',
        text: tab.label,
        dataset: { tabId: tab.id },
        attrs: {
          role: 'tab',
          id: `${titleId}-tab-${tab.id}`,
          'aria-selected': selected ? 'true' : 'false',
          'aria-controls': `${titleId}-panel-${tab.id}`,
          tabindex: selected ? '0' : '-1',
        },
      });
      tabButton.addEventListener('click', () => setTab(tab.id));
      tabButton.addEventListener('keydown', (event) => {
        if (event.key !== 'ArrowRight' && event.key !== 'ArrowLeft') return;
        event.preventDefault();
        const dir = event.key === 'ArrowRight' ? 1 : -1;
        const next = tabs[(index + dir + tabs.length) % tabs.length];
        setTab(next.id);
        const node = tablist.querySelector(`[data-tab-id="${CSS.escape(next.id)}"]`);
        if (node) node.focus();
      });
      tablist.appendChild(tabButton);
    });
  }

  function ensurePanel(tab) {
    if (!tab || state.rendered.has(tab.id)) return;
    const content = tab.render ? tab.render() : null;
    const panelEl = el('div', {
      class: 'ui-drawer-panel',
      dataset: { panelId: tab.id },
      attrs: tabs.length > 1 ? {
        role: 'tabpanel',
        id: `${titleId}-panel-${tab.id}`,
        'aria-labelledby': `${titleId}-tab-${tab.id}`,
        tabindex: '0',
      } : {},
    });
    if (content) panelEl.appendChild(content instanceof Node ? content : document.createTextNode(String(content)));
    bodyEl.appendChild(panelEl);
    state.rendered.add(tab.id);
  }

  function setTab(id) {
    if (!tabs.some((tab) => tab.id === id)) return;
    state.active = id;
    for (const node of tablist.querySelectorAll('[data-tab-id]')) {
      const selected = node.dataset.tabId === id;
      node.classList.toggle('is-active', selected);
      node.setAttribute('aria-selected', selected ? 'true' : 'false');
      node.setAttribute('tabindex', selected ? '0' : '-1');
    }
    for (const node of bodyEl.querySelectorAll('[data-panel-id]')) {
      node.hidden = node.dataset.panelId !== id;
    }
    ensurePanel(tabs.find((tab) => tab.id === id));
  }

  function buildFooter() {
    if (state.footerBuilt) return;
    state.footerBuilt = true;
    foot.replaceChildren();
    if (footerNote) foot.appendChild(footerNote);
    const actions = el('div', { class: 'ui-drawer-foot-actions' });
    for (const action of [footer?.secondary, footer?.primary].filter(Boolean)) {
      const btn = button(action.label, {
        variant: action.variant || (action === footer.primary ? 'primary' : 'secondary'),
        disabled: action.disabled,
        title: action.title,
        onClick: action.onClick,
      });
      actions.appendChild(btn);
      action._node = btn;
    }
    foot.appendChild(actions);
  }

  function resolveFocus() {
    if (initialFocus) {
      const node = typeof initialFocus === 'string' ? panel.querySelector(initialFocus) : initialFocus;
      if (node) {
        node.focus();
        return;
      }
    }
    const first = focusableIn(panel).find((node) => node !== closeButton);
    (first || closeButton).focus();
  }

  let closing = false;
  async function requestClose(reason = 'close') {
    if (state.busy || closing) return;
    if (typeof shouldClose === 'function') {
      const allowed = await shouldClose(reason);
      if (!allowed) return;
    }
    close();
  }

  function close() {
    if (!state.open || closing || state.busy) return;
    closing = true;
    state.open = false;
    overlay.classList.remove('is-open');
    document.removeEventListener('keydown', onKeydown, true);
    if (state.releaseTrap) state.releaseTrap();
    state.releaseTrap = null;
    lockScroll(false);
    setBackgroundInert(overlay, false);
    restoreFocus(state.invoker);
    if (typeof onClose === 'function') onClose();
    closing = false;
  }

  function onKeydown(event) {
    if (event.key !== 'Escape') return;
    if (state.busy || !closeOnEsc) return;
    event.stopPropagation();
    requestClose('esc');
  }

  function open(tabId) {
    if (state.open) {
      if (tabId) setTab(tabId);
      return;
    }
    state.invoker = document.activeElement;
    state.open = true;
    if (!overlay.isConnected) document.body.appendChild(overlay);
    if (tabId && tabs.some((tab) => tab.id === tabId)) state.active = tabId;
    renderTabs();
    ensurePanel(tabs.find((tab) => tab.id === state.active));
    for (const node of bodyEl.querySelectorAll('[data-panel-id]')) {
      node.hidden = node.dataset.panelId !== state.active;
    }
    buildFooter();
    overlay.classList.add('is-open');
    lockScroll(true);
    setBackgroundInert(overlay, true);
    document.addEventListener('keydown', onKeydown, true);
    state.releaseTrap = focusTrap(panel);
    resolveFocus();
  }

  closeButton.addEventListener('click', () => requestClose('button'));
  overlay.addEventListener('click', (event) => {
    if (event.target === overlay) requestClose('overlay');
  });

  function setBusy(value) {
    state.busy = !!value;
    panel.setAttribute('aria-busy', state.busy ? 'true' : 'false');
    const primary = footer?.primary?._node;
    if (primary) {
      primary.disabled = state.busy;
      primary.textContent = state.busy ? (footer.primary.busyLabel || 'Saving\u2026') : footer.primary.label;
    }
    closeButton.disabled = state.busy;
    if (state.busy) closeButton.title = 'Saving in progress';
    else closeButton.removeAttribute('title');
  }

  const handle = {
    el: overlay,
    panel,
    open,
    close: () => { close(); },
    setTab,
    setTitle(value) {
      const node = panel.querySelector('.ui-drawer-title');
      if (node) node.textContent = value == null ? '' : String(value);
    },
    setSubtitle(value) {
      let node = panel.querySelector('.ui-drawer-subtitle');
      if (!node) {
        node = el('div', { class: 'ui-drawer-subtitle' });
        panel.querySelector('.ui-drawer-heading')?.appendChild(node);
      }
      node.textContent = value == null ? '' : String(value);
    },
    setError,
    setDirty(value) { state.dirty = !!value; },
    isDirty: () => state.dirty,
    setBusy,
    get activeTab() { return state.active; },
  };

  errorBanner.hidden = true;
  renderTabs();
  if (tabs.length) ensurePanel(tabs[0]);
  for (const node of bodyEl.querySelectorAll('[data-panel-id]')) node.hidden = node.dataset.panelId !== state.active;
  buildFooter();
  overlay.hidden = false;
  return handle;
}

/* --------------------------------------------------------------------------
   Modal & confirm
   -------------------------------------------------------------------------- */

export function createModal({
  title,
  description,
  body,
  actions = [],
  onClose,
  variant = 'form',
  blocking = false,
  error = null,
  initialFocus = null,
  onCancel,
  confirmOnEnter = false,
} = {}) {
  const titleId = nextId('ui-modal-title');
  const descId = description ? nextId('ui-modal-desc') : null;
  const dialog = el('div', {
    class: `ui-modal ${variant === 'confirm' ? 'ui-modal--confirm' : 'ui-modal--form'}`,
    attrs: {
      role: 'dialog',
      'aria-modal': 'true',
      'aria-labelledby': titleId,
      'aria-describedby': descId,
      tabindex: '-1',
    },
  });

  const errorBlock = el('div', { class: 'ui-modal-error', attrs: { role: 'alert' } });
  errorBlock.hidden = !error;
  if (error) errorBlock.textContent = String(error);

  const bodyEl = el('div', { class: 'ui-modal-body' });
  if (body) {
    if (Array.isArray(body)) bodyEl.append(...body.filter(Boolean));
    else bodyEl.appendChild(body instanceof Node ? body : document.createTextNode(String(body)));
  }

  const foot = el('div', { class: 'ui-modal-foot' });
  const buttons = [];

  for (const action of actions) {
    if (action instanceof Node) {
      foot.appendChild(action);
      if (action.matches?.('button')) buttons.push(action);
      continue;
    }
    const btn = button(action.label, {
      variant: action.variant || 'secondary',
      disabled: action.disabled,
      title: action.title,
      onClick: action.onClick,
      attrs: action.attrs,
    });
    if (action.loadingLabel) btn.dataset.loadingLabel = action.loadingLabel;
    if (action.id) btn.id = action.id;
    foot.appendChild(btn);
    buttons.push(btn);
    action._node = btn;
  }

  dialog.append(
    el('div', { class: 'ui-modal-head' },
      el('div', { class: 'ui-modal-title', id: titleId, text: title || '' }),
      description ? el('div', { class: 'ui-modal-desc', id: descId, text: description }) : null,
    ),
    errorBlock,
    bodyEl,
    foot,
  );

  const overlay = el('div', { class: 'ui-modal-overlay' }, dialog);

  const state = { open: false, blocking: !!blocking, releaseTrap: null, invoker: null, closing: false };

  function close() {
    if (!state.open || state.closing) return;
    state.closing = true;
    state.open = false;
    overlay.classList.remove('is-open');
    document.removeEventListener('keydown', onKey, true);
    if (state.releaseTrap) state.releaseTrap();
    state.releaseTrap = null;
    lockScroll(false);
    setBackgroundInert(overlay, false);
    restoreFocus(state.invoker);
    if (typeof onClose === 'function') onClose();
    state.closing = false;
  }

  function cancel() {
    if (state.blocking) return;
    if (typeof onCancel === 'function') onCancel();
    close();
  }

  function onKey(event) {
    if (event.key === 'Escape' && !state.blocking) {
      event.stopPropagation();
      cancel();
      return;
    }
    if (event.key === 'Enter' && (event.ctrlKey || event.metaKey) && !state.blocking && confirmOnEnter) {
      const primary = buttons.find((b) => b.classList.contains('ui-btn--primary') && !b.disabled);
      if (primary) {
        event.preventDefault();
        primary.click();
      }
    }
  }

  function open() {
    if (state.open) return;
    state.invoker = document.activeElement;
    state.open = true;
    if (!overlay.isConnected) document.body.appendChild(overlay);
    overlay.classList.add('is-open');
    lockScroll(true);
    setBackgroundInert(overlay, true);
    document.addEventListener('keydown', onKey, true);
    state.releaseTrap = focusTrap(dialog);
    let candidate = null;
    if (typeof initialFocus === 'string') candidate = dialog.querySelector(initialFocus);
    else if (initialFocus instanceof Node) candidate = initialFocus;
    else candidate = dialog.querySelector('input, select, textarea') || buttons.find((b) => !b.disabled) || dialog;
    if (candidate && typeof candidate.focus === 'function') candidate.focus();
    else dialog.focus();
  }

  overlay.addEventListener('click', (event) => {
    if (event.target === overlay) cancel();
  });

  for (const btn of buttons) {
    if (btn.dataset.closeOnClick === 'true') btn.addEventListener('click', close);
  }

  const handle = {
    el: overlay,
    dialog,
    open,
    close,
    setError(message) {
      errorBlock.textContent = message == null ? '' : String(message);
      errorBlock.hidden = !message;
    },
    setBusy(value) {
      overlay.setAttribute('aria-busy', value ? 'true' : 'false');
      for (const btn of buttons) {
        if (!btn.dataset.loadingLabel) btn.disabled = !!value;
        else if (value) {
          btn.dataset.idleLabel = btn.textContent;
          btn.textContent = btn.dataset.loadingLabel;
          btn.disabled = true;
        } else if (btn.dataset.idleLabel) {
          btn.textContent = btn.dataset.idleLabel;
          btn.disabled = false;
        }
      }
    },
    setBlocking(value) {
      state.blocking = !!value;
      dialog.setAttribute('aria-busy', value ? 'true' : 'false');
    },
  };
  return handle;
}

export function confirmPhrase(target) {
  if (target == null) return '';
  return String(target).trim();
}

export function createConfirm({
  title,
  message,
  confirmLabel = 'Confirm',
  destructive = false,
  requirePhrase = null,
  onClose,
  cancelLabel = 'Cancel',
} = {}) {
  const phrase = requirePhrase == null ? null : confirmPhrase(requirePhrase);
  return new Promise((resolve) => {
    let settled = false;
    let modal;
    const phraseInput = phrase
      ? input({ type: 'text', placeholder: phrase, autocomplete: 'off', ariaLabel: 'Confirmation phrase' })
      : null;
    const phraseField = phrase
      ? field({
        label: 'Type the exact phrase to confirm',
        input: phraseInput,
        hint: phrase,
        required: true,
      })
      : null;

    const confirmButton = button(confirmLabel, {
      variant: destructive ? 'danger' : 'primary',
      disabled: !!phrase,
      title: phrase ? `Type ${phrase} to enable` : undefined,
    });
    const cancelButton = button(cancelLabel, { variant: 'secondary' });

    const body = el('div', { class: 'ui-confirm-body' },
      el('p', { class: 'ui-confirm-msg', text: message || '' }),
      phraseField,
    );

    function finish(value) {
      if (settled) return;
      settled = true;
      modal.close();
      if (typeof onClose === 'function') onClose(value);
      resolve(value);
    }

    confirmButton.addEventListener('click', () => finish(true));
    cancelButton.addEventListener('click', () => finish(false));

    if (phraseInput) {
      phraseInput.addEventListener('input', () => {
        const ok = phraseInput.value === phrase;
        confirmButton.disabled = !ok;
        confirmButton.title = ok ? '' : `Type ${phrase} to enable`;
      });
      phraseInput.addEventListener('keydown', (event) => {
        if (event.key === 'Enter' && !confirmButton.disabled) {
          event.preventDefault();
          confirmButton.click();
        }
      });
      queueMicrotask(() => phraseInput.focus());
    }

    modal = createModal({
      title,
      body,
      variant: 'confirm',
      actions: [cancelButton, confirmButton],
      initialFocus: phraseInput || cancelButton,
      onCancel: () => finish(false),
      onClose: () => {
        if (!settled) {
          settled = true;
          if (typeof onClose === 'function') onClose(false);
          resolve(false);
        }
      },
    });
    modal.open();
  });
}

/* --------------------------------------------------------------------------
   Filter bar
   -------------------------------------------------------------------------- */

function formatDay(iso) {
  if (!iso) return '';
  const date = new Date(`${iso}T00:00:00`);
  if (Number.isNaN(date.getTime())) return '';
  return date.toLocaleDateString('en-US', { month: 'short', day: 'numeric' });
}

export function createFilterBar({
  search = null,
  filters = [],
  actions = [],
  onChange,
  count = null,
  onReset,
  error = null,
} = {}) {
  const bar = el('div', { class: 'ui-filterbar', attrs: { role: 'search' } });
  const left = el('div', { class: 'ui-filter-left' });
  const right = el('div', { class: 'ui-filter-right' });
  const countEl = el('div', { class: 'ui-count', attrs: { 'aria-live': 'polite' } });
  const searchWrap = el('div', { class: 'ui-search' });
  const values = { search: '', filters: {} };

  const searchInput = search
    ? input({
      type: 'search',
      value: search.value || '',
      placeholder: search.placeholder || 'Search',
      ariaLabel: search.placeholder || 'Search',
      autocomplete: 'off',
      onInput: () => scheduleSearch(),
      onKeydown: (event) => {
        if (event.key === 'Escape' && searchInput.value) {
          event.preventDefault();
          searchInput.value = '';
          syncClear();
          emit();
          scheduleSearch(true);
        }
        if (event.key === 'Enter') {
          scheduleSearch(true);
        }
      },
    })
    : null;

  const clearSearch = el('button', {
    class: 'ui-search-clear',
    type: 'button',
    text: '\u00d7',
    attrs: { 'aria-label': 'Clear search', tabindex: '-1' },
  });
  clearSearch.hidden = true;

  function syncClear() {
    clearSearch.hidden = !searchInput || !searchInput.value;
  }

  if (searchInput) {
    searchWrap.append(searchInput, clearSearch);
    left.appendChild(searchWrap);
    if (search.label) {
      searchInput.setAttribute('aria-label', search.label);
    }
  }

  const searchError = search?.error || error;
  if (searchError) {
    const errEl = el('div', { class: 'ui-field-error ui-search-error', attrs: { role: 'alert' }, text: String(searchError) });
    searchWrap.appendChild(errEl);
    if (searchInput) searchInput.setAttribute('aria-invalid', 'true');
  }

  let debounceTimer = null;
  let debounceMs = 200;

  function scheduleSearch(immediate) {
    if (debounceTimer) clearTimeout(debounceTimer);
    if (immediate) {
      emit();
      return;
    }
    debounceTimer = setTimeout(() => {
      debounceTimer = null;
      emit();
    }, debounceMs);
  }

  function emit() {
    values.search = searchInput ? searchInput.value : '';
    if (typeof onChange === 'function') onChange({ search: values.search, filters: { ...values.filters } });
    if (typeof search?.onChange === 'function') search.onChange(values.search);
    syncReset();
  }

  clearSearch.addEventListener('click', () => {
    if (!searchInput) return;
    searchInput.value = '';
    syncClear();
    syncReset();
    emit();
    searchInput.focus();
  });
  if (searchInput) searchInput.addEventListener('input', syncClear);

  function addControlFilter(config) {
    if (config.type === 'select') {
      const control = select({
        options: config.options || [],
        value: config.value ?? '',
        ariaLabel: config.label,
        onChange: () => {
          values.filters[config.id] = control.value;
          if (typeof config.onChange === 'function') config.onChange(control.value);
          emit();
        },
      });
      values.filters[config.id] = control.value;
      const label = el('label', { class: 'ui-filter-field' },
        el('span', { class: 'ui-filter-label', text: config.label }),
        control,
      );
      left.appendChild(label);
      return;
    }

    if (config.type === 'checkbox' || config.type === 'toggle') {
      const box = el('input', { type: 'checkbox', class: 'ui-check ui-check--chip', checked: !!config.checked });
      const chip = el('label', { class: `ui-chip${config.checked ? ' is-active' : ''}`, title: config.title || undefined },
        box,
        el('span', { text: config.label }),
      );
      values.filters[config.id] = !!config.checked;
      box.addEventListener('change', () => {
        values.filters[config.id] = box.checked;
        chip.classList.toggle('is-active', box.checked);
        if (typeof config.onChange === 'function') config.onChange(box.checked);
        emit();
      });
      left.appendChild(chip);
      return;
    }

    if (config.type === 'daterange') {
      const trigger = el('button', {
        class: 'ui-btn ui-btn--secondary ui-daterange',
        type: 'button',
        attrs: { 'aria-haspopup': 'dialog', 'aria-expanded': 'false' },
        text: config.label,
      });
      const pop = el('div', { class: 'ui-popover ui-daterange-pop', attrs: { role: 'dialog', 'aria-label': config.label } });
      pop.hidden = true;
      const fromId = nextId('ui-from');
      const toId = nextId('ui-to');
      const from = input({ type: 'date', id: fromId, ariaLabel: 'From date', value: config.value?.from || '' });
      const to = input({ type: 'date', id: toId, ariaLabel: 'To date', value: config.value?.to || '' });
      const apply = button('Apply', { variant: 'primary' });
      const clear = button('Clear', { variant: 'ghost' });
      pop.append(
        el('div', { class: 'ui-daterange-fields' },
          field({ label: 'From', input: from, id: fromId }),
          field({ label: 'To', input: to, id: toId }),
        ),
        el('div', { class: 'ui-daterange-actions' }, clear, apply),
      );

      const holder = el('div', { class: 'ui-daterange-holder' }, trigger, pop);
      values.filters[config.id] = config.value || null;

      function labelFor(range) {
        if (!range || (!range.from && !range.to)) return config.label;
        if (range.from && range.to) return `${formatDay(range.from)} \u2013 ${formatDay(range.to)}`;
        if (range.from) return `${formatDay(range.from)} \u2013`;
        return `\u2013 ${formatDay(range.to)}`;
      }

      function closePop() {
        pop.hidden = true;
        trigger.setAttribute('aria-expanded', 'false');
      }

      trigger.addEventListener('click', () => {
        const opening = pop.hidden;
        pop.hidden = !opening;
        trigger.setAttribute('aria-expanded', opening ? 'true' : 'false');
        if (opening) from.focus();
      });
      apply.addEventListener('click', () => {
        const range = { from: from.value || null, to: to.value || null };
        values.filters[config.id] = range.from || range.to ? range : null;
        trigger.textContent = labelFor(values.filters[config.id]);
        trigger.classList.toggle('is-active', !!(range.from || range.to));
        if (typeof config.onChange === 'function') config.onChange(values.filters[config.id]);
        closePop();
        emit();
        trigger.focus();
      });
      clear.addEventListener('click', () => {
        from.value = '';
        to.value = '';
        values.filters[config.id] = null;
        trigger.textContent = config.label;
        trigger.classList.remove('is-active');
        if (typeof config.onChange === 'function') config.onChange(null);
        closePop();
        emit();
        trigger.focus();
      });
      pop.addEventListener('keydown', (event) => {
        if (event.key === 'Escape') {
          event.stopPropagation();
          closePop();
          trigger.focus();
        }
      });
      const onDoc = (event) => {
        if (!holder.contains(event.target)) closePop();
      };
      document.addEventListener('click', onDoc, true);
      pop.addEventListener('click', (event) => event.stopPropagation());
      left.appendChild(holder);
      return;
    }
  }

  for (const config of filters) addControlFilter(config);

  function isActive() {
    if (searchInput && searchInput.value) return true;
    if (Object.values(values.filters).some((value) => {
      if (value == null) return false;
      if (typeof value === 'object') return !!(value.from || value.to);
      return value !== '' && value !== false;
    })) return true;
    return false;
  }

  let resetButton = null;
  if (typeof onReset === 'function') {
    resetButton = el('button', {
      class: 'ui-btn ui-btn--ghost ui-reset',
      type: 'button',
      text: 'Clear filters',
    });
    resetButton.hidden = true;
    resetButton.addEventListener('click', () => {
      if (searchInput) {
        searchInput.value = '';
        syncClear();
      }
      for (const config of filters) {
        if (config.type === 'select') values.filters[config.id] = '';
        else if (config.type === 'checkbox' || config.type === 'toggle') values.filters[config.id] = false;
        else if (config.type === 'daterange') values.filters[config.id] = null;
      }
      left.querySelectorAll('.ui-chip').forEach((chip) => {
        chip.classList.remove('is-active');
        const box = chip.querySelector('input');
        if (box) box.checked = false;
      });
      left.querySelectorAll('.ui-daterange').forEach((node) => {
        const config = filters.find((f) => f.type === 'daterange');
        if (config) node.textContent = config.label;
        node.classList.remove('is-active');
      });
      left.querySelectorAll('select.ui-select').forEach((node) => {
        node.value = '';
      });
      onReset();
      emit();
    });
    left.appendChild(resetButton);
  }

  function syncReset() {
    if (resetButton) resetButton.hidden = !isActive();
  }

  if (count) setCount(count);
  function setCount(next) {
    if (!next) {
      countEl.textContent = '';
      countEl.hidden = true;
      return;
    }
    countEl.hidden = false;
    const label = next.label || `${next.shown} of ${next.total}`;
    countEl.textContent = label;
  }

  if (count) right.appendChild(countEl);
  for (const action of actions) {
    right.appendChild(button(action.label, {
      variant: action.variant || 'secondary',
      disabled: action.disabled,
      title: action.title,
      onClick: action.onClick,
      icon: action.icon,
    }));
  }

  bar.append(left, right);

  syncClear();
  syncReset();

  const handle = {
    el: bar,
    searchInput,
    getState() {
      return { search: searchInput ? searchInput.value : '', filters: { ...values.filters } };
    },
    setCount,
    setSearching(searching) {
      if (searching) {
        countEl.hidden = false;
        countEl.textContent = 'Searching\u2026';
        countEl.classList.add('ui-count--muted');
      } else {
        countEl.classList.remove('ui-count--muted');
        if (count) setCount(count);
      }
    },
    setValue(id, value) {
      values.filters[id] = value;
      emit();
    },
    focusSearch() {
      if (searchInput) searchInput.focus();
    },
  };
  return handle;
}

/* --------------------------------------------------------------------------
   Toast
   -------------------------------------------------------------------------- */

const TOAST_KINDS = new Set(['neutral', 'success', 'danger']);
let toastStack = null;
let toastEscBound = false;
const activeToasts = [];

function ensureStack() {
  if (toastStack) return toastStack;
  toastStack = el('div', { class: 'ui-toast-stack', attrs: { 'aria-label': 'Notifications' } });
  document.body.appendChild(toastStack);
  if (!toastEscBound) {
    toastEscBound = true;
    document.addEventListener('keydown', (event) => {
      if (event.key !== 'Escape') return;
      const last = activeToasts[activeToasts.length - 1];
      if (last) {
        event.stopPropagation();
        last.dismiss();
      }
    }, true);
  }
  return toastStack;
}

export function toast(message, { kind = 'neutral', undo = null, duration = null, description = null } = {}) {
  const tone = TOAST_KINDS.has(kind) ? kind : 'neutral';
  const stack = ensureStack();
  const isDanger = tone === 'danger';
  const node = el('div', {
    class: `ui-toast ui-toast--${tone}`,
    dataset: { toast: 'true' },
  });

  const undoButton = typeof undo === 'function'
    ? el('button', {
      class: 'ui-btn ui-btn--ghost ui-toast-undo',
      type: 'button',
      text: 'Undo',
    })
    : null;

  const closeButton = el('button', {
    class: 'ui-btn ui-btn--ghost ui-btn--icon ui-toast-close',
    type: 'button',
    text: '\u00d7',
    attrs: { 'aria-label': 'Dismiss notification' },
  });

  const textBlock = el('div', { class: 'ui-toast-text' },
    el('div', { class: 'ui-toast-msg', text: message == null ? '' : String(message) }),
    description ? el('div', { class: 'ui-toast-desc', text: String(description) }) : null,
  );

  node.append(
    tone === 'neutral' ? null : el('span', { class: `ui-toast-dot ui-toast-dot--${tone}`, attrs: { 'aria-hidden': 'true' } }),
    textBlock,
    el('div', { class: 'ui-toast-actions' }, undoButton, closeButton),
  );

  node.setAttribute('role', isDanger ? 'alert' : 'status');
  node.setAttribute('aria-live', isDanger ? 'assertive' : 'polite');

  let timer = null;
  let dismissed = false;
  const time = duration ?? (undoButton ? 8000 : 6000);

  function dismiss() {
    if (dismissed) return;
    dismissed = true;
    if (timer) clearTimeout(timer);
    node.classList.add('is-leaving');
    const index = activeToasts.indexOf(entry);
    if (index >= 0) activeToasts.splice(index, 1);
    const remove = () => node.remove();
    if (window.matchMedia?.('(prefers-reduced-motion: reduce)').matches) remove();
    else setTimeout(remove, 150);
  }

  function startTimer() {
    if (timer) clearTimeout(timer);
    timer = setTimeout(dismiss, time);
  }
  function pause() {
    if (timer) clearTimeout(timer);
    timer = null;
  }

  node.addEventListener('mouseenter', pause);
  node.addEventListener('mouseleave', startTimer);
  node.addEventListener('focusin', pause);
  node.addEventListener('focusout', (event) => {
    if (!node.contains(event.relatedTarget)) startTimer();
  });

  closeButton.addEventListener('click', dismiss);
  if (undoButton) {
    undoButton.addEventListener('click', () => {
      dismiss();
      undo();
    });
  }

  const entry = { el: node, dismiss };
  activeToasts.push(entry);
  while (activeToasts.length > 3) {
    activeToasts[0].dismiss();
  }
  stack.appendChild(node);
  startTimer();
  return entry;
}

/* --------------------------------------------------------------------------
   Exports summary (also used by kit.html)
   -------------------------------------------------------------------------- */

export default {
  el,
  badge,
  toggle,
  button,
  input,
  select,
  field,
  skeleton,
  emptyState,
  errorState,
  focusTrap,
  restoreFocus,
  createTable,
  createDrawer,
  createModal,
  createConfirm,
  confirmPhrase,
  createFilterBar,
  toast,
};
