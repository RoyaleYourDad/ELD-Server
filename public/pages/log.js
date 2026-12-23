
import {
  el,
  createTable,
  createFilterBar,
  button,
  toast,
} from '../primitives.js';
import { api } from '../data/client.js';
import { store } from '../data/store.js';

const PAGE = 'log';
const LIMIT = 200;
const EM_DASH = '\u2014';

const RANGE_MS = {
  '24h': 24 * 60 * 60 * 1000,
  '7d': 7 * 24 * 60 * 60 * 1000,
  '30d': 30 * 24 * 60 * 60 * 1000,
};

const RANGE_OPTIONS = [
  { value: 'all', label: 'All time' },
  { value: '24h', label: 'Last 24 hours' },
  { value: '7d', label: 'Last 7 days' },
  { value: '30d', label: 'Last 30 days' },
];

const AUDIT_EVENTS = new Set([
  'config.changed',
  'admin.login',
  'admin.lockout',
  'registry.handoff',
  'registry.stale',
  'marks.pushed',
  'crawl.done',
]);


function toMs(value) {
  if (value == null || value === '') return null;
  if (typeof value === 'number') return value < 1e12 ? value * 1000 : value;
  const ms = Date.parse(value);
  return Number.isNaN(ms) ? null : ms;
}

function absoluteTime(value) {
  const ms = toMs(value);
  if (ms == null) return '';
  return new Date(ms).toISOString().replace('.000Z', 'Z');
}

function relativeTime(value) {
  const ms = toMs(value);
  if (ms == null) return EM_DASH;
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

function timeCell(value) {
  return el('span', {
    class: 'ui-mono-value',
    text: relativeTime(value),
    title: absoluteTime(value) || undefined,
  });
}

function mono(value, title) {
  const text = value == null || value === '' ? EM_DASH : String(value);
  return el('span', { class: 'ui-mono-value', text, title: title || (value == null ? undefined : text) });
}

function detail(label, value) {
  return el('div', { class: 'ui-row', style: { 'align-items': 'baseline' } },
    el('span', { class: 'ui-count', style: { 'min-width': 'var(--sp-16)' }, text: label }),
    mono(value),
  );
}


function csvCell(value) {
  const text = value == null ? '' : String(value);
  const safe = /^[=+\-@\t\r]/.test(text) ? `'${text}` : text;
  if (/[",\r\n]/.test(safe)) return `"${safe.replace(/"/g, '""')}"`;
  return safe;
}

function csvLine(values) {
  return values.map(csvCell).join(',');
}

function todayStamp() {
  return new Date().toISOString().slice(0, 10);
}


export default {
  mount() {
    const destroyed = { value: false };

    let saved = null;
    try {
      saved = store.loadTableState(PAGE);
    } catch {
      saved = null;
    }
    const savedFilters = saved && saved.filters && typeof saved.filters === 'object'
      ? saved.filters
      : {};

    const state = {
      search: saved && typeof saved.search === 'string' ? saved.search : '',
      range: RANGE_MS[savedFilters.range] ? savedFilters.range : 'all',
      offset: 0,
      count: 0,
      total: 0,
      rows: [],
      loaded: false,
      loading: false,
      error: null,
      seq: 0,
    };

    const page = el('div', { class: 'ui-page', dataset: { page: 'log' } });

    const filterHost = el('div');
    const tableHost = el('div');
    const pager = el('div', {
      class: 'ui-toolbar',
      style: { 'margin-top': 'var(--sp-2)' },
    });
    const pagerPrev = button('Previous', {
      variant: 'secondary',
      onClick: () => goPage(-1),
    });
    const pagerNext = button('Next', {
      variant: 'secondary',
      onClick: () => goPage(1),
    });
    const pagerCount = el('div', { class: 'ui-count', dataset: { log: 'pager' }, attrs: { 'aria-live': 'polite' } });
    pager.append(pagerPrev, pagerNext, pagerCount);

    page.append(filterHost, tableHost, pager);

    let filterBar = null;
    let table = null;
    let liveTimer = null;


    // Stable key from the row content, so an SSE live refresh does not collapse an expanded row.
    function getRowKey(row) {
      const r = row || {};
      const sig = [r.at, r.action, r.target, r.revision, r.outcome, r.actor, r.email].join('|');
      let h = 5381;
      for (let i = 0; i < sig.length; i += 1) h = ((h * 33) ^ sig.charCodeAt(i)) >>> 0;
      return `audit-${h.toString(36)}`;
    }

    function persist() {
      try {
        store.saveTableState(PAGE, {
          segment: 'admin',
          search: state.search,
          filters: { range: state.range },
          sort: null,
        });
      } catch {
      }
    }

    function sinceMs() {
      if (state.range === 'all' || !RANGE_MS[state.range]) return null;
      return Date.now() - RANGE_MS[state.range];
    }

    function matchesRange(row) {
      const since = sinceMs();
      if (since == null) return true;
      const ms = toMs(row.at);
      return ms != null && ms >= since;
    }

    function searchText(row) {
      return [
        row.at,
        row.actor,
        row.action,
        row.target,
        row.revision,
        row.outcome,
      ].map((v) => (v == null ? '' : String(v))).join(' ').toLowerCase();
    }

    function visibleRows() {
      const needle = state.search.trim().toLowerCase();
      return state.rows.filter((row) => {
        if (!matchesRange(row)) return false;
        if (needle && !searchText(row).includes(needle)) return false;
        return true;
      });
    }

    function countLabel(shown, loaded) {
      return `${shown} of ${loaded} on this page`;
    }

    function setRange(value) {
      state.range = RANGE_MS[value] ? value : 'all';
      const sel = filterHost.querySelector('select');
      if (sel) sel.value = state.range;
      persist();
      state.offset = 0;
      loadCurrent();
    }

    function currentEmptyState() {
      return {
        title: 'No admin activity in this range.',
        hint: 'Widen the time range.',
        action: state.range === 'all'
          ? null
          : { label: 'All time', onClick: () => setRange('all') },
      };
    }

    function renderPager() {
      const total = Number.isFinite(state.total) ? state.total : 0;
      const start = total === 0 ? 0 : state.offset + 1;
      const end = total === 0 ? 0 : state.offset + state.count;
      pagerCount.textContent = `${start}\u2013${end} of ${total.toLocaleString('en-US')} \u00b7 Current page only`;
      pagerPrev.disabled = state.offset <= 0;
      pagerNext.disabled = state.offset + state.count >= total;
    }

    function renderRows() {
      if (!table) return;
      const rows = visibleRows();
      const shown = rows.length;
      const loaded = state.rows.length;
      const error = state.error
        ? { message: state.error, retry: () => loadCurrent() }
        : null;
      const loading = state.loading ? (state.loaded ? 'refetch' : 'first') : false;
      table.update(rows, {
        loading,
        error,
        emptyState: currentEmptyState(),
      });
      if (filterBar) filterBar.setCount({ label: countLabel(shown, loaded) });
      renderPager();
    }


    async function loadCurrent() {
      const seq = ++state.seq;
      state.loading = true;
      state.error = null;
      renderRows();
      try {
        const params = { limit: LIMIT, offset: state.offset };
        const since = sinceMs();
        if (since != null) params.since = new Date(since).toISOString();
        const data = await api.audit.list(params);
        if (destroyed.value || seq !== state.seq) return;
        state.rows = Array.isArray(data.entries) ? data.entries : [];
        state.count = Number.isFinite(data.count) ? data.count : state.rows.length;
        state.total = Number.isFinite(data.total) ? data.total : state.count;
        state.offset = Number.isFinite(data.offset) ? data.offset : state.offset;
        state.loaded = true;
        state.loading = false;
        renderRows();
      } catch (err) {
        if (destroyed.value || seq !== state.seq) return;
        state.loading = false;
        const message = err && err.message ? err.message : 'Request failed.';
        const retryAfter = err && Number.isFinite(err.retryAfter) ? err.retryAfter : null;
        state.error = retryAfter == null ? message : `${message} Retry after ${retryAfter}s.`;
        renderRows();
      }
    }

    function goPage(delta) {
      const next = state.offset + delta * LIMIT;
      if (next < 0) return;
      if (delta > 0 && state.offset + state.count >= state.total) return;
      state.offset = next;
      loadCurrent();
    }


    function exportCsv() {
      const rows = visibleRows();
      const header = ['Time', 'Actor', 'Action', 'Target', 'Rev', 'Outcome'];
      const lines = rows.map((row) => csvLine([
        absoluteTime(row.at),
        row.actor,
        row.action,
        row.target,
        row.revision,
        row.outcome,
      ]));
      const csv = [csvLine(header), ...lines].join('\r\n');
      const blob = new Blob([csv], { type: 'text/csv;charset=utf-8' });
      const url = URL.createObjectURL(blob);
      const link = el('a', {
        href: url,
        download: `admin-${todayStamp()}.csv`,
        style: { display: 'none' },
      });
      document.body.appendChild(link);
      link.click();
      link.remove();
      setTimeout(() => URL.revokeObjectURL(url), 0);
      toast(`Exported ${rows.length} row${rows.length === 1 ? '' : 's'}.`, { kind: 'success' });
    }


    function adminColumns() {
      return [
        {
          key: 'at',
          label: 'Time',
          width: 160,
          kind: 'mono',
          render: (value) => timeCell(value),
        },
        { key: 'actor', label: 'Actor', width: 150, kind: 'mono' },
        { key: 'action', label: 'Action', width: 180, kind: 'mono' },
        { key: 'target', label: 'Target', width: 240, kind: 'text' },
        { key: 'revision', label: 'Rev', width: 64, kind: 'mono', align: 'right', format: 'count' },
        {
          key: 'outcome',
          label: 'Outcome',
          width: 80,
          kind: 'badge',
          tone: (value) => (value === 'ok' ? 'success' : 'danger'),
        },
      ];
    }

    function adminExpanded(row) {
      const wrap = el('div', { class: 'ui-stack' });
      const summary = row.summary;
      if (summary == null) {
        wrap.appendChild(el('div', { class: 'ui-count', text: 'No summary.' }));
      } else if (typeof summary === 'string') {
        wrap.appendChild(el('pre', {
          class: 'ui-mono-value',
          text: summary,
          style: { 'white-space': 'pre-wrap', 'overflow-wrap': 'anywhere', margin: '0' },
        }));
      } else {
        wrap.appendChild(el('pre', {
          class: 'ui-mono-value',
          text: JSON.stringify(summary, null, 2),
          style: { 'white-space': 'pre-wrap', 'overflow-wrap': 'anywhere', margin: '0' },
        }));
      }
      wrap.append(
        detail('IP', row.ip),
        detail('User agent', row.ua),
      );
      return wrap;
    }


    function buildFilterBar() {
      filterBar = createFilterBar({
        search: {
          value: state.search,
          placeholder: 'Filter loaded rows',
          onChange: (value) => {
            if (value === state.search) return;
            state.search = value;
            persist();
            renderRows();
          },
        },
        filters: [{
          id: 'range',
          type: 'select',
          label: 'Time range',
          value: state.range,
          options: RANGE_OPTIONS,
          onChange: (value) => setRange(value),
        }],
        actions: [{
          label: 'Export',
          variant: 'secondary',
          title: 'Current page only',
          onClick: exportCsv,
        }],
        count: { label: countLabel(0, 0) },
      });
    }

    function buildTable() {
      if (table && typeof table.destroy === 'function') table.destroy();
      table = createTable({
        columns: adminColumns(),
        rows: [],
        getRowKey,
        expandedRow: adminExpanded,
        caption: 'Audit log',
        onRowClick: (row) => {
          const key = getRowKey(row);
          const tr = table.el.querySelector(`tr.ui-tr[data-row-key="${CSS.escape(key)}"]`);
          const expand = tr && tr.querySelector('[data-role="expand"]');
          if (expand) expand.click();
        },
        emptyState: currentEmptyState(),
      });
      tableHost.replaceChildren(table.el);
    }

    function build() {
      buildFilterBar();
      filterHost.replaceChildren(filterBar.el);
      buildTable();
      renderRows();
      loadCurrent();
    }


    function scheduleRefresh() {
      if (liveTimer) clearTimeout(liveTimer);
      liveTimer = setTimeout(() => {
        liveTimer = null;
        if (!destroyed.value) loadCurrent();
      }, 300);
    }

    function onEvent(event) {
      const type = event && event.type;
      if (!type) return;
      if (AUDIT_EVENTS.has(type)) scheduleRefresh();
    }


    function unmount() {
      destroyed.value = true;
      if (liveTimer) {
        clearTimeout(liveTimer);
        liveTimer = null;
      }
      if (table && typeof table.destroy === 'function') table.destroy();
    }

    build();
    persist();
    return { el: page, unmount, onEvent };
  },
};
