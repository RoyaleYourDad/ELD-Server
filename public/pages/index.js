/**
 * INDEX page — server-side driver-index status, token registry, build history.
 *
 * IA: docs/IA.md §2.3. One page, three stacked regions. No segments, no charts.
 * Data goes through the store actions; the only direct client call is the
 * 1500 ms progress poll, which is a live snapshot and not shared state.
 *
 * Page contract: export default { mount({ route, segment, navigate }) }
 */

import {
  el,
  badge,
  button,
  createTable,
  createConfirm,
  toast,
  errorState,
  skeleton,
  preserveView,
} from '../primitives.js';
import { api } from '../data/client.js';
import { store } from '../data/store.js';

/* ------------------------------------------------------------------ constants */

const POLL_MS = 1500;
const POLL_MAX_MS = 30 * 60 * 1000;
const START_GRACE_MS = 12000;
const HISTORY_OPEN_KEY = 'index.history.open';
const TOKENS_SORT_KEY = 'index.tokens.sort';

const STATE_TONE = {
  ok: 'success',
  running: 'warning',
  error: 'danger',
  idle: 'neutral',
};

/* ------------------------------------------------------------------ utilities */

const EM_DASH = '\u2014';
const STAR_ON = '\u2605';
const STAR_OFF = '\u2606';

function isNil(value) {
  return value === undefined || value === null || value === '';
}

function toMs(value) {
  if (isNil(value)) return null;
  if (typeof value === 'number') return value < 1e12 ? value * 1000 : value;
  const ms = Date.parse(value);
  return Number.isNaN(ms) ? null : ms;
}

function relative(value) {
  const ms = toMs(value);
  if (ms == null) return EM_DASH;
  const delta = Math.round((Date.now() - ms) / 1000);
  if (delta < 45) return 'just now';
  const n = Math.abs(delta);
  let out;
  if (n < 3600) out = `${Math.round(n / 60)}m`;
  else if (n < 86400) out = `${Math.round(n / 3600)}h`;
  else if (n < 2592000) out = `${Math.round(n / 86400)}d`;
  else out = `${Math.round(n / 2592000)}mo`;
  return delta < 0 ? `in ${out}` : `${out} ago`;
}

function absolute(value) {
  const ms = toMs(value);
  if (ms == null) return undefined;
  return new Date(ms).toISOString().replace('T', ' ').replace('.000Z', ' UTC');
}

function countLabel(value, visible = true) {
  if (!visible) return EM_DASH;
  const n = Number(value);
  return Number.isFinite(n) ? n.toLocaleString('en-US') : EM_DASH;
}

function ageLabel(minutes) {
  const n = Number(minutes);
  if (!Number.isFinite(n)) return EM_DASH;
  if (n < 60) return `${Math.max(0, Math.round(n))}m`;
  if (n < 1440) return `${Math.round(n / 60)}h`;
  return `${Math.round(n / 1440)}d`;
}

function durationLabel(ms) {
  const n = Number(ms);
  if (!Number.isFinite(n)) return EM_DASH;
  if (n < 1000) return `${n} ms`;
  if (n < 60000) return `${(n / 1000).toFixed(1)}s`;
  return `${Math.round(n / 1000)}s`;
}

function readFlag(key) {
  try {
    return globalThis.localStorage ? globalThis.localStorage.getItem(key) === 'true' : false;
  } catch {
    return false;
  }
}

function writeFlag(key, value) {
  try {
    if (globalThis.localStorage) globalThis.localStorage.setItem(key, value ? 'true' : 'false');
  } catch {
    /* storage may be unavailable */
  }
}

function readSort() {
  try {
    const raw = globalThis.localStorage && globalThis.localStorage.getItem(TOKENS_SORT_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed.key === 'string' ? parsed : null;
  } catch {
    return null;
  }
}

function writeSort(sort) {
  try {
    if (!globalThis.localStorage) return;
    if (sort) globalThis.localStorage.setItem(TOKENS_SORT_KEY, JSON.stringify(sort));
    else globalThis.localStorage.removeItem(TOKENS_SORT_KEY);
  } catch {
    /* ignore */
  }
}

function errorText(err, heading) {
  const detail = err && err.message ? err.message : '';
  return detail ? `${heading} ${detail}` : heading;
}

/* -------------------------------------------------------------- page styles */

function ensureStyles() {
  if (document.getElementById('ix-page-style')) return;
  const style = document.createElement('style');
  style.id = 'ix-page-style';
  style.textContent = `
    .ix-panel {
      border: var(--bw) solid var(--c-border);
      border-radius: var(--r-panel);
      background: var(--c-surface);
      min-width: 0;
    }
    .ix-dl {
      display: grid;
      grid-template-columns: max-content 1fr;
      column-gap: var(--sp-6);
      row-gap: var(--sp-2);
      padding: var(--sp-4);
    }
    .ix-dt {
      color: var(--c-text-2);
      font-size: var(--fs-2);
    }
    .ix-dd {
      color: var(--c-text-1);
      font-size: var(--fs-2);
      min-width: 0;
      overflow-wrap: anywhere;
    }
    .ix-dd.is-mono { font-family: var(--font-mono); }
    .ix-actions-row {
      display: flex;
      align-items: center;
      justify-content: flex-end;
      gap: var(--sp-2);
      padding: 0 var(--sp-4) var(--sp-4);
      flex-wrap: wrap;
    }
    .ix-progress {
      display: flex;
      flex-direction: column;
      gap: var(--sp-2);
      padding: 0 var(--sp-4) var(--sp-4);
    }
    .ix-progress-track {
      height: var(--sp-1);
      border-radius: var(--r-pill);
      background: var(--c-border);
      overflow: hidden;
    }
    .ix-progress-fill {
      height: 100%;
      background: var(--c-primary);
    }
    .ix-progress-meta {
      display: flex;
      justify-content: space-between;
      gap: var(--sp-3);
      font-size: var(--fs-1);
      color: var(--c-text-2);
      flex-wrap: wrap;
    }
    .ix-trunc {
      color: var(--c-warning);
      font-family: var(--font-mono);
      font-size: var(--fs-1);
      overflow-wrap: anywhere;
    }
    .ix-warning-line {
      color: var(--c-warning);
      font-size: var(--fs-1);
    }
    .ix-danger-line {
      color: var(--c-danger);
      font-size: var(--fs-2);
      overflow-wrap: anywhere;
    }
    .ix-star {
      color: var(--c-warning);
      font-size: var(--fs-3);
      line-height: 1;
      padding: var(--sp-1);
      border-radius: var(--r-control);
    }
    .ix-star.is-off { color: var(--c-text-3); }
    .ix-star:hover:not(:disabled) { background: var(--c-hover); }
    .ix-star:disabled { color: var(--c-text-3); }
    .ix-history {
      display: flex;
      flex-direction: column;
      gap: var(--sp-3);
    }
    .ix-summary {
      cursor: pointer;
      font-size: var(--fs-2);
      font-weight: var(--fw-medium);
      color: var(--c-text-1);
      padding: var(--sp-3) var(--sp-4);
      border: var(--bw) solid var(--c-border);
      border-radius: var(--r-panel);
      background: var(--c-surface);
      list-style-position: inside;
    }
    .ix-summary:hover { background: var(--c-hover); }
    .ix-summary:focus-visible { box-shadow: var(--ring); outline: none; }
    .ix-history-body {
      display: flex;
      flex-direction: column;
      gap: var(--sp-4);
      padding-top: var(--sp-3);
    }
    .ix-pre-label {
      font-size: var(--fs-2);
      color: var(--c-text-2);
      margin-bottom: var(--sp-2);
    }
    .ix-pre {
      border: var(--bw) solid var(--c-border);
      border-radius: var(--r-control);
      background: var(--c-canvas);
      padding: var(--sp-3);
      font-size: var(--fs-1);
      font-family: var(--font-mono);
      white-space: pre-wrap;
      word-break: break-word;
    }
    .ix-probe-text { font-size: var(--fs-1); }
    .ix-expansion {
      display: flex;
      flex-direction: column;
      gap: var(--sp-1);
      font-size: var(--fs-2);
    }
    .ix-expansion-line { font-family: var(--font-mono); font-size: var(--fs-1); overflow-wrap: anywhere; }
    .ix-expansion-error { color: var(--c-danger); overflow-wrap: anywhere; }
    .ix-note {
      padding: 0 var(--sp-4) var(--sp-4);
      color: var(--c-text-2);
      font-size: var(--fs-2);
    }
    .ix-inline-error {
      display: flex;
      align-items: center;
      gap: var(--sp-2);
      padding: 0 var(--sp-4) var(--sp-4);
      color: var(--c-danger);
      font-size: var(--fs-1);
      flex-wrap: wrap;
    }
    .ix-loading-pad { padding: var(--sp-4); }
  `;
  document.head.appendChild(style);
}

/* ------------------------------------------------------------------- mount */

export default {
  mount() {
    ensureStyles();

    const page = el('div', { class: 'ui-page' });
    const stack = el('div', { class: 'ui-stack' });
    page.appendChild(stack);

    /* --------------------------------------------------------- status block */

    const statusPanel = el('section', {
      class: 'ix-panel',
      attrs: { 'aria-label': 'Index status' },
    });
    const statusHost = el('div');
    statusPanel.appendChild(statusHost);
    stack.appendChild(statusPanel);

    let status = null;
    let liveProgress = null;
    let statusError = null;
    let lastStatusSig = null;

    let pollTimer = null;
    let pollStartedAt = 0;
    let pollHalted = false;
    let sawRunning = false;
    let pollTicks = 0;

    /* ----------------------------------------------------------- tokens */

    const probes = new Map(); // email -> { kind, ... }
    const testing = new Set();
    const marking = new Set();
    let preferredOverride;
    let preferPending = false;
    let tokensTable = null;
    let currentSort = readSort();

    function preferredEmail() {
      if (preferredOverride !== undefined) return preferredOverride;
      return store.state.registry.preferredEmail;
    }

    function tokenRows() {
      const tokens = Array.isArray(store.state.registry.tokens) ? store.state.registry.tokens : [];
      const rows = tokens.map((row) => ({
        ...row,
        _probe: probes.get(row.email) || null,
        _preferred: preferredEmail() === row.email,
      }));
      // createTable only sorts at construction; a refetch would otherwise drop
      // the user's chosen order until the next header click.
      if (currentSort && currentSort.key) {
        const dir = currentSort.dir === 'desc' ? -1 : 1;
        const key = currentSort.key;
        rows.sort((a, b) => {
          const av = a[key];
          const bv = b[key];
          if (av == null) return 1;
          if (bv == null) return -1;
          if (typeof av === 'number' && typeof bv === 'number') return dir * (av - bv);
          return dir * String(av).localeCompare(String(bv));
        });
      }
      return rows;
    }

    function starCell(row) {
      const on = row._preferred;
      const btn = el('button', {
        class: `ix-star${on ? '' : ' is-off'}`,
        type: 'button',
        text: on ? STAR_ON : STAR_OFF,
        attrs: {
          'aria-label': on ? `Clear preferred token for ${row.email}` : `Prefer token for ${row.email}`,
          'aria-pressed': on ? 'true' : 'false',
          title: on ? 'Preferred token (click to return to auto)' : 'Make this the preferred token',
        },
      });
      btn.addEventListener('click', (event) => {
        event.stopPropagation();
        togglePreferred(row.email, on);
      });
      return btn;
    }

    function probeCell(row) {
      const probe = row._probe;
      if (!probe) {
        return el('span', { class: 'ui-muted', text: EM_DASH, title: 'Not tested in this session' });
      }
      if (probe.kind === 'unauthorized') {
        const wrap = el('div', { class: 'ui-row' },
          badge('401 unauthorized', { tone: 'danger' }),
          probe.staleMarked ? badge('stale', { tone: 'warning', title: 'Marked stale after the 401' }) : null,
        );
        return wrap;
      }
      if (probe.kind === 'ok') {
        return badge(`200 \u00b7 ${probe.companies} companies`, { tone: 'success' });
      }
      const text = probe.message || 'Probe failed';
      const label = probe.status != null ? `${text} \u00b7 ${probe.status}` : text;
      return el('span', {
        class: 'ix-probe-text',
        text: label,
        title: probe.status != null ? `Rtelogs HTTP status ${probe.status}` : text,
        attrs: { role: 'status' },
      });
    }

    function actionsCell(row) {
      const wrap = el('div', { class: 'ui-actions' });
      const testBusy = testing.has(row.email);
      const testBtn = el('button', {
        class: 'ui-rowbtn',
        type: 'button',
        text: testBusy ? 'Testing\u2026' : 'Test',
        disabled: testBusy,
        attrs: { 'aria-busy': testBusy ? 'true' : 'false' },
        title: testBusy ? 'Probe in progress' : 'Probe this token against Rtelogs',
      });
      if (!testBusy) testBtn.addEventListener('click', (e) => { e.stopPropagation(); runProbe(row.email); });
      wrap.appendChild(testBtn);

      const probe = row._probe;
      if (probe && probe.kind === 'unauthorized' && !probe.staleMarked) {
        const staleBusy = marking.has(row.email);
        const staleBtn = el('button', {
          class: 'ui-rowbtn',
          type: 'button',
          text: staleBusy ? 'Marking\u2026' : 'Mark stale',
          disabled: staleBusy,
          attrs: { 'aria-busy': staleBusy ? 'true' : 'false' },
          title: 'Mark this token stale so builds skip it',
        });
        if (!staleBusy) staleBtn.addEventListener('click', (e) => { e.stopPropagation(); markStale(row.email); });
        wrap.appendChild(staleBtn);
      }

      const delBtn = el('button', {
        class: 'ui-rowbtn ui-rowbtn--danger',
        type: 'button',
        text: 'Delete',
      });
      delBtn.addEventListener('click', (e) => { e.stopPropagation(); deleteToken(row.email); });
      wrap.appendChild(delBtn);
      return wrap;
    }

    function buildTokensTable() {
      const handle = createTable({
        columns: [
          {
            key: '_preferred',
            label: '\u2605',
            width: 40,
            align: 'center',
            render: (_v, row) => starCell(row),
          },
          { key: 'email', label: 'Email', width: 240, kind: 'text', sortable: true },
          { key: 'tokenMasked', label: 'Token', width: 160, kind: 'mono' },
          { key: 'host', label: 'Host', width: 160, kind: 'mono', sortable: true },
          {
            key: 'ageMinutes',
            label: 'Age',
            width: 100,
            align: 'right',
            kind: 'mono',
            sortable: true,
            render: (value) => el('span', { class: 'mono tabular', text: ageLabel(value) }),
          },
          {
            key: 'stale',
            label: 'Status',
            width: 100,
            kind: 'text',
            sortable: true,
            render: (value) => (value
              ? badge('stale', { tone: 'warning', title: 'Excluded from builds until a fresh handoff' })
              : badge('ok', { tone: 'neutral' })),
          },
          {
            key: '_probe',
            label: 'Probe',
            width: 160,
            kind: 'text',
            render: (_v, row) => probeCell(row),
          },
          {
            key: '_actions',
            label: 'Actions',
            width: 120,
            align: 'right',
            kind: 'actions',
            render: (_v, row) => actionsCell(row),
          },
        ],
        rows: tokenRows(),
        getRowKey: (row) => row.email,
        caption: 'Registry tokens',
        sort: currentSort,
        onSortChange: (sort) => { currentSort = sort; writeSort(sort); },
        loading: !isLoaded('registry') && !errorFor('registry') ? 'first' : false,
        error: tokenError(),
        emptyState: {
          title: 'No tokens registered yet.',
          hint: 'The extension registers one on its first handoff.',
        },
      });
      handle.el.dataset.table = 'registry-tokens';
      return handle;
    }

    function tokenError() {
      const err = errorFor('registry');
      if (!err) return null;
      // Never blank rows that are already on screen; a refetch failure shows
      // the verbatim line above the table instead.
      const haveRows = Array.isArray(store.state.registry.tokens) && store.state.registry.tokens.length > 0;
      if (haveRows && isLoaded('registry')) return null;
      return {
        message: errorText(err, "Couldn't load tokens."),
        retry: () => loadTokens(),
      };
    }

    function refreshTokens() {
      if (!tokensTable) return;
      tokensTable.update(tokenRows(), {
        loading: !isLoaded('registry') && !errorFor('registry') ? 'first' : false,
        error: tokenError(),
      });
      const err = errorFor('registry');
      const haveRows = Array.isArray(store.state.registry.tokens) && store.state.registry.tokens.length > 0;
      if (err && haveRows && isLoaded('registry')) {
        tokensErrorLine.textContent = errorText(err, "Couldn't refresh tokens.");
        tokensErrorLine.hidden = false;
      } else {
        tokensErrorLine.hidden = true;
      }
    }

    const tokensSection = el('section', { class: 'ui-stack', attrs: { 'aria-label': 'Registry tokens' } });
    const tokensHeader = el('div', { class: 'ui-page-header' },
      el('h2', { class: 'ui-page-title', text: 'Tokens' }),
    );
    const refreshBtn = button('Refresh list', {
      variant: 'ghost',
      onClick: () => loadTokens(),
    });
    tokensHeader.appendChild(el('div', { class: 'ui-toolbar' }, refreshBtn));
    const tokensErrorLine = el('div', { class: 'ix-inline-error', attrs: { role: 'alert' }, hidden: true });
    tokensSection.append(tokensHeader, tokensErrorLine);
    stack.appendChild(tokensSection);

    /* ------------------------------------------------------- history block */

    let historyTable = null;
    let historyRequested = false;

    const historyDetails = el('details', { class: 'ix-history' });
    const historySummary = el('summary', { class: 'ix-summary' });
    const historyBody = el('div', { class: 'ix-history-body' });
    historyDetails.append(historySummary, historyBody);

    const historySection = el('section', { class: 'ui-stack', attrs: { 'aria-label': 'Build history' } });
    historySection.appendChild(historyDetails);
    stack.appendChild(historySection);

    function historyError() {
      const err = errorFor('crawlerHistory');
      if (!err) return null;
      const haveRows = Array.isArray(store.state.crawler.history) && store.state.crawler.history.length > 0;
      if (haveRows && isLoaded('crawlerHistory')) return null;
      return {
        message: errorText(err, "Couldn't load build history."),
        retry: () => loadHistory(),
      };
    }

    function buildHistoryTable() {
      const handle = createTable({
        columns: [
          {
            key: 'at',
            label: 'Time',
            width: 160,
            kind: 'mono',
            render: (value) => el('span', {
              class: 'mono tabular',
              text: relative(value),
              title: absolute(value) || '',
            }),
          },
          {
            key: 'durationMs',
            label: 'Duration',
            width: 100,
            align: 'right',
            kind: 'mono',
            render: (value) => el('span', { class: 'mono tabular', text: durationLabel(value) }),
          },
          {
            key: 'ok',
            label: 'Result',
            width: 90,
            kind: 'text',
            render: (value) => (value ? badge('ok', { tone: 'success' }) : badge('failed', { tone: 'danger' })),
          },
          {
            key: 'companyCount',
            label: 'Companies',
            width: 90,
            align: 'right',
            kind: 'text',
            render: (value) => el('span', { class: 'tabular', text: countLabel(value) }),
          },
          {
            key: 'driverCount',
            label: 'Drivers',
            width: 90,
            align: 'right',
            kind: 'text',
            render: (value) => el('span', { class: 'tabular', text: countLabel(value) }),
          },
          {
            key: 'tokenEmail',
            label: 'Token',
            width: 200,
            kind: 'mono',
            render: (value) => (isNil(value)
              ? el('span', { class: 'ui-muted', text: EM_DASH, title: 'No token' })
              : el('span', { class: 'mono', text: value, title: value })),
          },
          {
            key: 'revision',
            label: 'Revision',
            width: 90,
            align: 'right',
            kind: 'mono',
          },
          {
            key: 'changed',
            label: 'Changed',
            width: 80,
            kind: 'text',
            render: (value) => (value
              ? badge('changed', { tone: 'warning' })
              : badge('same', { tone: 'neutral' })),
          },
        ],
        rows: historyRows(),
        getRowKey: (row) => row._key,
        rowKey: '_key',
        caption: 'Crawl build history',
        expandedRow: (row) => {
          const box = el('div', { class: 'ix-expansion' });
          if (!isNil(row.error)) {
            box.appendChild(el('div', { class: 'ix-expansion-error', text: String(row.error), attrs: { role: 'alert' } }));
          } else {
            box.appendChild(el('div', { class: 'ui-muted', text: 'No error for this build.' }));
          }
          const incomplete = Number(row.incompleteCount);
          box.appendChild(el('div', {
            class: 'ix-expansion-line',
            text: `incomplete companies: ${Number.isFinite(incomplete) ? incomplete : EM_DASH}`,
          }));
          return box;
        },
        loading: historyRequested && isLoading('crawlerHistory') ? 'first' : false,
        error: historyError(),
        emptyState: {
          title: 'No builds recorded yet.',
          hint: 'Rebuild the index to record the first build.',
        },
      });
      handle.el.dataset.table = 'crawl-history';
      return handle;
    }

    function historyRows() {
      const entries = Array.isArray(store.state.crawler.history) ? store.state.crawler.history : [];
      return entries.map((row, index) => ({
        ...row,
        _index: index,
        _key: `${row.at || 'row'}:${index}`,
      }));
    }

    function refreshHistory() {
      if (!historyTable) return;
      const entries = historyRows();
      historyTable.update(entries, {
        loading: historyRequested && isLoading('crawlerHistory') ? 'first' : false,
        error: historyError(),
      });
    }

    function updateHistorySummary() {
      const entries = Array.isArray(store.state.crawler.history) ? store.state.crawler.history : [];
      const loaded = isLoaded('crawlerHistory');
      const next = loaded ? `Build history (${entries.length})` : 'Build history';
      if (historySummary.textContent !== next) historySummary.textContent = next;
    }

    function loadHistory() {
      historyRequested = true;
      store.actions.crawler.loadHistory().catch(() => {});
      updateHistorySummary();
    }

    function mountHistoryBody() {
      if (!historyTable) {
        historyTable = buildHistoryTable();
        historyBody.appendChild(historyTable.el);
      }
      const preLabel = el('div', { class: 'ix-pre-label', text: 'Extension handoff' });
      const pre = el('pre', {
        class: 'ix-pre',
        text: [
          'POST /api/registry/handoff',
          '{ "email": "<email>", "token": "<token>", "host": "<host>" }',
          '',
          'Rate-limited to 30/min per IP.',
        ].join('\n'),
      });
      const snippet = el('div', {}, preLabel, pre);
      if (!historyBody.querySelector('.ix-pre')) historyBody.appendChild(snippet);
    }

    historyDetails.open = readFlag(HISTORY_OPEN_KEY);
    historyDetails.addEventListener('toggle', () => {
      writeFlag(HISTORY_OPEN_KEY, historyDetails.open);
      if (!historyDetails.open) return;
      mountHistoryBody();
      if (!historyRequested || errorFor('crawlerHistory')) loadHistory();
    });

    /* ---------------------------------------------------- status rendering */

    const progressWrap = el('div', { class: 'ix-progress', hidden: true });
    const progressTrack = el('div', {
      class: 'ix-progress-track',
      attrs: {
        role: 'progressbar',
        'aria-label': 'Index build progress',
        'aria-valuemin': '0',
        'aria-valuemax': '100',
        'aria-valuenow': '0',
      },
    });
    const progressFill = el('div', { class: 'ix-progress-fill' });
    progressTrack.appendChild(progressFill);
    const progressPhase = el('span');
    const progressCounts = el('span');
    const progressMeta = el('div', { class: 'ix-progress-meta' }, progressPhase, progressCounts);
    progressWrap.append(progressTrack, progressMeta);

    const progressHalted = el('div', { class: 'ix-progress', hidden: true });
    const haltedText = el('span', { class: 'ix-warning-line', text: 'Still running \u2014 refresh' });
    const haltedRefresh = button('Refresh', {
      variant: 'secondary',
      onClick: () => { pollHalted = false; startPolling(); refreshStatus(); },
    });
    progressHalted.append(el('div', { class: 'ui-row' }, haltedText, haltedRefresh));

    function statusActions() {
      const running = isRunning();
      const btn = button(running ? 'Rebuilding\u2026' : 'Rebuild', {
        variant: 'primary',
        disabled: running,
        title: running ? 'A build is already in progress' : 'Rebuild the driver index',
        onClick: () => rebuild(),
      });
      return el('div', { class: 'ix-actions-row' }, btn);
    }

    function renderStatus() {
      const sig = JSON.stringify([
        status, statusError ? errorText(statusError, 'e') : null,
        isLoaded('crawlerStatus') ? 1 : 0, isRunning() ? 1 : 0,
        liveProgress ? 1 : 0, pollHalted ? 1 : 0,
      ]);
      if (sig === lastStatusSig) return;
      lastStatusSig = sig;
      preserveView(statusHost, () => renderStatusNow());
    }

    function renderStatusNow() {
      const wasFocused = document.activeElement && document.activeElement.closest('.ix-actions-row');
      statusHost.replaceChildren();

      if (!status && statusError) {
        statusHost.appendChild(el('div', { class: 'ix-loading-pad' }, errorState({
          message: errorText(statusError, "Couldn't load index status."),
          retry: () => { statusError = null; refreshStatus(); },
        })));
        return;
      }

      if (!status && !isLoaded('crawlerStatus')) {
        statusHost.appendChild(el('div', { class: 'ix-loading-pad' }, skeleton({ rows: 3, block: true })));
        return;
      }

      if (!status) {
        statusHost.appendChild(el('div', { class: 'ix-loading-pad' }, errorState({
          message: "Couldn't load index status.",
          retry: () => refreshStatus(),
        })));
        return;
      }

      const lastBuild = status.lastBuild || {};
      const indexed = status.indexed === true;
      const runningNow = isRunning();
      const stateName = runningNow ? 'running' : (status.state || 'idle');
      const neverBuilt = !indexed && (stateName === 'idle' || stateName === 'error');
      const showCounts = indexed || stateName === 'ok' || stateName === 'running';

      const dl = el('dl', { class: 'ix-dl' });
      const add = (label, valueNode, mono = false) => {
        dl.append(
          el('dt', { class: 'ix-dt', text: label }),
          el('dd', { class: `ix-dd${mono ? ' is-mono' : ''}` }, valueNode),
        );
      };

      add('State', badge(stateName, { tone: STATE_TONE[stateName] || 'neutral' }));

      const at = lastBuild.at;
      add('Last build', el('span', {
        class: 'tabular',
        text: relative(at),
        title: absolute(at) || 'No build attempted',
      }));

      add('Last success', el('span', {
        class: 'tabular',
        text: relative(lastBuild.lastSuccessAt),
        title: absolute(lastBuild.lastSuccessAt) || 'No successful build',
      }));

      add('Companies', countLabel(status.companyCount, showCounts), true);
      add('Drivers', countLabel(status.driverCount, showCounts), true);
      add('Revision', isNil(lastBuild.revision) ? EM_DASH : String(lastBuild.revision), true);

      if (isNil(status.tokenUsedEmail)) {
        add('Token used', el('span', { class: 'ui-muted', text: EM_DASH, title: 'No token was used' }));
      } else if (/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(status.tokenUsedEmail)) {
        add('Token used', el('a', {
          href: `mailto:${status.tokenUsedEmail}`,
          class: 'mono',
          text: status.tokenUsedEmail,
        }));
      } else {
        add('Token used', el('span', { class: 'mono', text: status.tokenUsedEmail }), true);
      }

      add('Masked account', el('span', {
        class: 'mono',
        text: isNil(status.tokenUsedEmailMasked) ? EM_DASH : status.tokenUsedEmailMasked,
        title: 'Masked display form of the account',
      }));

      const truncated = Array.isArray(status.truncated) ? status.truncated : [];
      if (truncated.length) {
        const list = el('span', { class: 'ix-trunc' });
        truncated.forEach((uid, index) => {
          if (index) list.appendChild(document.createTextNode(', '));
          list.appendChild(document.createTextNode(String(uid)));
        });
        const count = Number(status.truncatedCount);
        add('Truncated companies', el('span', {},
          el('span', { class: 'ix-trunc', text: `${Number.isFinite(count) ? count : truncated.length} truncated: ` }),
          list,
        ));
      }

      add('Built at', el('span', {
        class: 'tabular',
        text: relative(status.builtAt),
        title: absolute(status.builtAt) || 'Never built',
      }));

      if (!isNil(lastBuild.lastError)) {
        add('Last error', el('span', {
          class: 'ix-danger-line',
          text: String(lastBuild.lastError),
          attrs: { role: 'alert' },
        }));
      }

      statusHost.appendChild(dl);

      if (neverBuilt) {
        statusHost.appendChild(el('div', {
          class: 'ix-note',
          attrs: { role: 'status' },
          text: 'No index has been built. Rebuild to create it.',
        }));
      }

      if (statusError) {
        statusHost.appendChild(el('div', { class: 'ix-inline-error' },
          el('span', { text: errorText(statusError, "Couldn't refresh index status.") }),
          button('Retry', { variant: 'ghost', onClick: () => { statusError = null; refreshStatus(); } }),
        ));
      }

      statusHost.appendChild(statusActions());
      statusHost.appendChild(progressWrap);
      statusHost.appendChild(progressHalted);

      if (wasFocused) {
        const next = statusHost.querySelector('.ix-actions-row .ui-btn');
        if (next) next.focus();
      }

      renderProgress();
    }

    function renderProgress() {
      const running = isRunning();
      const progress = liveProgress || (status && status.progress) || null;
      if (pollHalted) {
        progressHalted.hidden = false;
        progressWrap.hidden = !running;
      } else {
        progressHalted.hidden = true;
        progressWrap.hidden = !running;
      }
      if (!running) {
        if (progressHalted.hidden) progressWrap.hidden = true;
        return;
      }
      const done = Number(progress && progress.done);
      const total = Number(progress && progress.total);
      const pct = Number.isFinite(done) && Number.isFinite(total) && total > 0
        ? Math.max(0, Math.min(100, Math.round((done / total) * 100)))
        : 0;
      progressFill.style.width = `${pct}%`;
      progressTrack.setAttribute('aria-valuenow', String(pct));
      const phase = progress && progress.phase ? progress.phase : 'starting';
      progressPhase.textContent = `phase ${phase}`;
      const counts = [];
      if (Number.isFinite(total) && total > 0) counts.push(`${Number.isFinite(done) ? done : 0}/${total} companies`);
      if (progress && Number.isFinite(Number(progress.drivers))) counts.push(`${Number(progress.drivers)} drivers`);
      progressCounts.textContent = counts.join(' \u00b7 ');
    }

    function isRunning() {
      if (liveProgress && typeof liveProgress.running === 'boolean') return liveProgress.running;
      if (status) return status.state === 'running' || (status.progress && status.progress.running === true);
      return false;
    }

    /* --------------------------------------------------------- polling */

    async function pollOnce() {
      if (document.hidden) return;
      let progress;
      try {
        progress = await api.crawler.progress();
      } catch {
        return;
      }
      liveProgress = progress;
      renderProgress();
      renderStatusButtonOnly();
      if (!progress || progress.running !== true) {
        // The rebuild POST resolves before the crawler flips its progress
        // snapshot. Give it a short grace window so the first poll cannot
        // mistake "not started yet" for "finished".
        if (!sawRunning && Date.now() - pollStartedAt < START_GRACE_MS) {
          liveProgress = { running: true, phase: 'starting', done: 0, total: 0, drivers: 0 };
          renderProgress();
          return;
        }
        stopPolling();
        pollHalted = false;
        liveProgress = progress || null;
        await refreshStatus(true);
        if (historyDetails.open) loadHistory();
        renderProgress();
        return;
      }
      sawRunning = true;
      pollTicks += 1;
      // Keep the definition-list counts/revision from going stale during a long
      // build; the progress snapshot itself is the only thing polled per tick.
      if (pollTicks % 3 === 0) store.actions.crawler.loadStatus().catch(() => {});
      if (pollStartedAt && Date.now() - pollStartedAt > POLL_MAX_MS) {
        stopPolling();
        pollHalted = true;
        renderProgress();
      }
    }

    function renderStatusButtonOnly() {
      const row = statusHost.querySelector('.ix-actions-row');
      if (!row) return;
      const existing = row.querySelector('.ui-btn');
      if (!existing) return;
      const running = isRunning();
      existing.disabled = running;
      existing.textContent = running ? 'Rebuilding\u2026' : 'Rebuild';
      existing.title = running ? 'A build is already in progress' : 'Rebuild the driver index';
    }

    function startPolling() {
      if (pollTimer) return;
      if (document.hidden) return;
      pollHalted = false;
      sawRunning = false;
      pollTicks = 0;
      pollStartedAt = Date.now();
      pollOnce();
      pollTimer = setInterval(pollOnce, POLL_MS);
    }

    function stopPolling() {
      if (pollTimer) {
        clearInterval(pollTimer);
        pollTimer = null;
      }
      pollStartedAt = 0;
    }

    function onVisibility() {
      if (document.hidden) {
        stopPolling();
        return;
      }
      if (isRunning() && !pollTimer && !pollHalted) startPolling();
    }
    document.addEventListener('visibilitychange', onVisibility);

    /* --------------------------------------------------------- actions */

    async function rebuild() {
      try {
        await store.actions.crawler.rebuild();
        pollHalted = false;
        liveProgress = { running: true, phase: 'starting', done: 0, total: 0, drivers: 0 };
        renderStatus();
        startPolling();
      } catch (err) {
        toast(err && err.message ? err.message : 'Rebuild failed.', { kind: 'danger', duration: 8000 });
      }
    }

    async function refreshStatus(silent = false) {
      try {
        await store.actions.crawler.loadStatus();
        statusError = null;
      } catch (err) {
        statusError = err;
        if (!silent) toast(err && err.message ? err.message : "Couldn't load index status.", { kind: 'danger', duration: 8000 });
      }
      status = store.state.crawler.status;
      const p = status && status.progress;
      if (p && p.running) liveProgress = { ...p };
      else if (!pollTimer) liveProgress = null;
      renderStatus();
      if (isRunning() && !pollTimer && !pollHalted) startPolling();
    }

    function loadTokens() {
      store.actions.registry.load().catch(() => {});
    }

    async function togglePreferred(email, wasPreferred) {
      const next = wasPreferred ? null : email;
      preferredOverride = next;
      preferPending = true;
      refreshTokens();
      try {
        const res = await store.actions.registry.prefer(next);
        preferredOverride = res && 'preferredEmail' in res ? res.preferredEmail : next;
        if (preferredOverride !== null && preferredOverride !== undefined) {
          // Picking a specific account kicks a build server-side.
          liveProgress = { running: true, phase: 'starting', done: 0, total: 0, drivers: 0 };
          renderStatus();
          startPolling();
        }
        loadTokens();
      } catch (err) {
        preferredOverride = undefined;
        refreshTokens();
        toast(err && err.message ? err.message : 'Could not change the preferred token.', { kind: 'danger', duration: 8000 });
      } finally {
        preferPending = false;
        refreshTokens();
      }
    }

    async function runProbe(email) {
      testing.add(email);
      refreshTokens();
      try {
        const res = await store.actions.registry.test(email);
        probes.set(email, {
          kind: 'ok',
          companies: Number(res && res.companies) || 0,
          status: res && res.status,
        });
      } catch (err) {
        const body = err && err.body ? err.body : null;
        const status = err && Number.isFinite(err.status) ? err.status : 0;
        if (body && body.unauthorized === true) {
          probes.set(email, {
            kind: 'unauthorized',
            status: body.status != null ? body.status : 401,
            staleMarked: body.staleMarked === true,
          });
        } else if (status === 502 || status === 504 || status === 404) {
          // Verbatim transport strings from the contract.
          probes.set(email, {
            kind: 'failed',
            message: err.message,
            status: null,
          });
        } else {
          probes.set(email, {
            kind: 'failed',
            message: 'Probe failed',
            status: body && body.status != null ? body.status : null,
          });
        }
      }
      testing.delete(email);
      refreshTokens();
    }

    async function markStale(email) {
      marking.add(email);
      refreshTokens();
      try {
        let staleMarked = false;
        try {
          const res = await store.actions.registry.test(email, { markStale: true });
          staleMarked = res && res.staleMarked === true;
        } catch (err) {
          const body = err && err.body ? err.body : null;
          if (body && body.unauthorized === true) staleMarked = body.staleMarked === true;
          else throw err;
        }
        if (staleMarked) {
          const prev = probes.get(email);
          probes.set(email, { ...(prev || { kind: 'unauthorized' }), kind: 'unauthorized', staleMarked: true });
          loadTokens();
          toast(`Token for ${email} marked stale.`, { kind: 'neutral' });
        } else {
          toast('Token was already stale.', { kind: 'neutral' });
        }
      } catch (err) {
        toast(err && err.message ? err.message : 'Could not mark the token stale.', { kind: 'danger', duration: 8000 });
      }
      marking.delete(email);
      refreshTokens();
    }

    async function deleteToken(email) {
      const ok = await createConfirm({
        title: `Delete token for ${email}?`,
        message: 'This removes the stored token. The extension must hand off again to register it. Deletion is final.',
        confirmLabel: 'Delete token',
        destructive: true,
        requirePhrase: email,
      });
      if (!ok) return;
      try {
        await store.actions.registry.remove(email);
        probes.delete(email);
        loadTokens();
        toast(
          `Token for ${email} deleted. This is final \u2014 only a new extension handoff can register it again.`,
          { kind: 'neutral' },
        );
        refreshTokens();
      } catch (err) {
        toast(err && err.message ? err.message : 'Could not delete the token.', { kind: 'danger', duration: 8000 });
      }
    }

    /* ------------------------------------------------------- store wiring */

    function isLoaded(key) {
      return !!(store.state.ui && store.state.ui.loaded && store.state.ui.loaded[key]);
    }

    function isLoading(key) {
      return !!(store.state.ui && store.state.ui.loading && store.state.ui.loading[key]);
    }

    function errorFor(key) {
      return store.state.ui && store.state.ui.errors ? store.state.ui.errors[key] : null;
    }

    function syncFromStore() {
      status = store.state.crawler.status;
      // Once the server's preferred value is authoritative again, drop the
      // optimistic override so another session's change shows through.
      if (!preferPending && preferredOverride !== undefined
        && store.state.registry.preferredEmail === preferredOverride) {
        preferredOverride = undefined;
      }
      const storedError = errorFor('crawlerStatus');
      if (status && status.progress && status.progress.running && !pollTimer && !pollHalted) {
        liveProgress = { ...status.progress };
      }
      statusError = storedError || null;
      renderStatus();
      refreshTokens();
      updateHistorySummary();
      if (historyDetails.open) {
        mountHistoryBody();
        if (!historyRequested && !isLoaded('crawlerHistory')) loadHistory();
        refreshHistory();
      }
      if (isRunning() && !pollTimer && !pollHalted) startPolling();
    }

    const unsubscribe = store.subscribe(syncFromStore);

    function onEvent(evt) {
      const type = evt && evt.type;
      if (type === 'crawl.done') {
        stopPolling();
        liveProgress = null;
        refreshStatus();
      } else if (type === 'registry.handoff' || type === 'registry.stale') {
        loadTokens();
      }
    }

    /* ------------------------------------------------------------- initial */

    tokensTable = buildTokensTable();
    tokensSection.appendChild(tokensTable.el);

    // Status + tokens first. History stays lazy until the disclosure opens.
    store.actions.crawler.loadStatus().then(() => {
      status = store.state.crawler.status;
      const p = status && status.progress;
      if (p && p.running) {
        liveProgress = { ...p };
        startPolling();
      }
      renderStatus();
    }).catch(() => {});

    loadTokens();

    status = store.state.crawler.status;
    renderStatus();
    refreshTokens();
    updateHistorySummary();

    if (historyDetails.open) {
      mountHistoryBody();
      loadHistory();
      refreshHistory();
    }

    return {
      el: page,
      onEvent,
      unmount() {
        stopPolling();
        document.removeEventListener('visibilitychange', onVisibility);
        if (typeof unsubscribe === 'function') unsubscribe();
        if (tokensTable) tokensTable.destroy();
        if (historyTable) historyTable.destroy();
      },
    };
  },
};
