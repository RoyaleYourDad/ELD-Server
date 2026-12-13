/* ==========================================================================
   Log page — Admin (audit) and Guard (Trucks Guard alerts) segments.

   Vanilla ES module. No framework, no build, no dependencies.
   Data comes from the frozen API client; view state persists through
   store.saveTableState('log', ...). SSE refreshes the current page only.
   ========================================================================== */

import {
  el,
  createTable,
  createConfirm,
  createFilterBar,
  button,
  badge,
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

/* No `audit` SSE event exists; these are the write-ish events that change the
   audit log, so an Admin view refetches on them. Guard uses `guard.alert`. */
const AUDIT_EVENTS = new Set([
  'config.changed',
  'admin.login',
  'admin.lockout',
  'registry.handoff',
  'registry.stale',
  'marks.pushed',
  'crawl.done',
]);

/* ------------------------------------------------------------------ time */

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

/* ------------------------------------------------------------------- CSV */

function csvCell(value) {
  const text = value == null ? '' : String(value);
  // Spreadsheet formula injection: a cell beginning with = + - @ (or a tab/CR)
  // is executed by Excel/Sheets. GuardAlert fields are attacker-controllable
  // through the unauthenticated alert endpoint, so prefix those with a quote.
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

/* ------------------------------------------------------------------ page */

export default {
  mount({ segment, navigate }) {
    const destroyed = { value: false };

    /* ---------------------------------------------------------- view state */
    let saved = null;
    try {
      saved = store.loadTableState(PAGE);
    } catch {
      saved = null;
    }
    const savedFilters = saved && saved.filters && typeof saved.filters === 'object'
      ? saved.filters
      : {};

    const hashParts = location.hash.replace(/^#\/?/, '').split('/').filter(Boolean);
    const explicitSegment = hashParts[1] === 'admin' || hashParts[1] === 'guard'
      ? hashParts[1]
      : null;

    let activeSegment = segment === 'guard' ? 'guard' : 'admin';
    if (!explicitSegment && saved && saved.segment === 'guard') {
      activeSegment = 'guard';
      try {
        history.replaceState(null, '', '#/log/guard');
      } catch {
        /* history may be unavailable; the page still renders Guard */
      }
    }

    const state = {
      segment: activeSegment,
      search: saved && typeof saved.search === 'string' ? saved.search : '',
      range: RANGE_MS[savedFilters.range] ? savedFilters.range : 'all',
      unacked: activeSegment === 'guard' && savedFilters.unacked === true,
      offset: 0,
      count: 0,
      total: 0,
      rows: [],
      loaded: false,
      loading: false,
      error: null,
      stats: null,
      pending: new Set(),
      ackErrors: new Map(),
      ackAllRunning: false,
      adminKeys: new WeakMap(),
      adminKeySeq: 0,
      seq: 0,
    };

    /* ------------------------------------------------------------ elements */
    const page = el('div', { class: 'ui-page', dataset: { page: 'log' } });

    const segmentBar = el('div', {
      class: 'ui-drawer-tabs',
      attrs: { role: 'tablist', 'aria-label': 'Log segments' },
      style: { 'margin-bottom': 'var(--sp-3)' },
    });

    const guardMeta = el('div', {
      class: 'ui-count',
      style: { 'margin-bottom': 'var(--sp-2)' },
      attrs: { 'aria-live': 'polite' },
    });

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

    page.append(segmentBar, guardMeta, filterHost, tableHost, pager);

    for (const [id, label] of [['admin', 'Admin'], ['guard', 'Guard']]) {
      const tab = el('button', {
        class: `ui-drawer-tab${id === state.segment ? ' is-active' : ''}`,
        type: 'button',
        text: label,
        dataset: { segment: id },
        attrs: {
          role: 'tab',
          'aria-selected': id === state.segment ? 'true' : 'false',
        },
      });
      tab.addEventListener('click', () => {
        if (id === state.segment) return;
        persist();
        navigate('log', id);
      });
      segmentBar.appendChild(tab);
    }

    let filterBar = null;
    let table = null;
    let liveTimer = null;

    /* ------------------------------------------------------------ helpers */

    function getRowKey(row) {
      if (state.segment === 'guard') return row && row.id != null ? String(row.id) : '';
      if (!state.adminKeys.has(row)) {
        state.adminKeySeq += 1;
        state.adminKeys.set(row, `audit-${state.adminKeySeq}`);
      }
      return state.adminKeys.get(row);
    }

    function persist() {
      try {
        store.saveTableState(PAGE, {
          segment: state.segment,
          search: state.search,
          filters: { range: state.range, unacked: state.unacked },
          sort: null,
        });
      } catch {
        /* storage may be unavailable; the page still works */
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
      if (state.segment === 'admin') {
        return [
          row.at,
          row.actor,
          row.action,
          row.target,
          row.revision,
          row.outcome,
        ].map((v) => (v == null ? '' : String(v))).join(' ').toLowerCase();
      }
      return [
        row.at,
        row.email,
        row.company,
        row.reason,
        row.acked ? 'acked' : 'new',
        row.ackedAt,
      ].map((v) => (v == null ? '' : String(v))).join(' ').toLowerCase();
    }

    function visibleRows() {
      const needle = state.search.trim().toLowerCase();
      return state.rows.filter((row) => {
        if (!matchesRange(row)) return false;
        if (state.segment === 'guard' && state.unacked && row.acked) return false;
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
      if (state.segment === 'admin') {
        state.offset = 0;
        loadCurrent();
      } else {
        renderRows();
      }
    }

    function currentEmptyState() {
      if (state.segment === 'admin') {
        return {
          title: 'No admin activity in this range.',
          hint: 'Widen the time range.',
          action: state.range === 'all'
            ? null
            : { label: 'All time', onClick: () => setRange('all') },
        };
      }
      if (state.unacked) {
        return {
          title: 'No unacked alerts.',
          hint: 'Clear the filter to see acknowledged alerts.',
        };
      }
      return {
        title: 'No guard alerts.',
        hint: 'Alerts appear when the Trucks Guard reports a problem.',
      };
    }

    function renderMeta() {
      guardMeta.hidden = state.segment !== 'guard';
      if (state.segment !== 'guard') {
        guardMeta.textContent = '';
        return;
      }
      if (state.stats && Number.isFinite(state.stats.total)) {
        const unacked = Number.isFinite(state.stats.unacked) ? state.stats.unacked : 0;
        guardMeta.textContent = `${state.stats.total.toLocaleString('en-US')} alerts \u00b7 ${unacked.toLocaleString('en-US')} unacked`;
      } else {
        guardMeta.textContent = '';
      }
    }

    function updateAckAll() {
      if (state.segment !== 'guard' || !filterHost) return;
      const btn = filterHost.querySelector('[data-log-action="ack-all"]');
      if (!btn) return;
      const unacked = visibleRows().filter((row) => !row.acked).length;
      const blocked = state.ackAllRunning || unacked === 0;
      btn.disabled = blocked;
      if (state.ackAllRunning) {
        btn.textContent = 'Acknowledging\u2026';
        btn.title = 'Acknowledging visible alerts';
      } else {
        btn.textContent = 'Ack all visible';
        btn.title = unacked === 0 ? 'No unacked alerts in view' : `Acknowledge ${unacked} visible alerts`;
      }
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
      updateAckAll();
    }

    /* -------------------------------------------------------------- loads */

    async function loadCurrent() {
      const seq = ++state.seq;
      state.loading = true;
      state.error = null;
      renderRows();
      try {
        if (state.segment === 'admin') {
          const params = { limit: LIMIT, offset: state.offset };
          const since = sinceMs();
          if (since != null) params.since = new Date(since).toISOString();
          const data = await api.audit.list(params);
          if (destroyed.value || seq !== state.seq) return;
          state.rows = Array.isArray(data.entries) ? data.entries : [];
          state.count = Number.isFinite(data.count) ? data.count : state.rows.length;
          state.total = Number.isFinite(data.total) ? data.total : state.count;
          state.offset = Number.isFinite(data.offset) ? data.offset : state.offset;
        } else {
          const data = await api.guard.listAlerts(LIMIT, state.offset);
          if (destroyed.value || seq !== state.seq) return;
          state.rows = Array.isArray(data.alerts) ? data.alerts : [];
          state.count = Number.isFinite(data.count) ? data.count : state.rows.length;
          state.total = Number.isFinite(data.total) ? data.total : state.count;
          state.offset = Number.isFinite(data.offset) ? data.offset : state.offset;
        }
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

    async function loadStats() {
      if (state.segment !== 'guard') return;
      try {
        const stats = await store.actions.alerts.loadStats();
        if (destroyed.value) return;
        state.stats = stats || null;
        renderMeta();
      } catch {
        /* the stats line simply stays empty; the table owns the error */
      }
    }

    function goPage(delta) {
      const next = state.offset + delta * LIMIT;
      if (next < 0) return;
      if (delta > 0 && state.offset + state.count >= state.total) return;
      state.offset = next;
      loadCurrent();
    }

    /* ---------------------------------------------------------------- ack */

    async function ackOne(row, { collect = false } = {}) {
      const id = row && row.id != null ? String(row.id) : '';
      if (!id) return 'Unknown alert id.';
      const current = state.rows.find((item) => String(item.id) === id);
      if (!current || current.acked) return null;
      const before = { ...current };
      state.pending.add(id);
      state.ackErrors.delete(id);
      state.rows = state.rows.map((item) => (String(item.id) === id
        ? { ...item, acked: true, ackedAt: new Date().toISOString() }
        : item));
      renderRows();
      try {
        const result = await store.actions.alerts.ack(id);
        if (!destroyed.value) {
          state.rows = state.rows.map((item) => (String(item.id) === id
            ? { ...item, acked: true, ackedAt: (result && result.ackedAt) || item.ackedAt }
            : item));
        }
        return null;
      } catch (err) {
        const message = err && err.message ? err.message : 'Ack failed.';
        if (!destroyed.value) {
          state.rows = state.rows.map((item) => (String(item.id) === id ? before : item));
          state.ackErrors.set(id, message);
        }
        if (!collect) toast(message, { kind: 'danger' });
        return message;
      } finally {
        state.pending.delete(id);
        if (!destroyed.value) renderRows();
      }
    }

    async function ackAllVisible() {
      if (state.segment !== 'guard' || state.ackAllRunning) return;
      const targets = visibleRows().filter((row) => !row.acked);
      if (!targets.length) {
        toast('No unacked alerts in view.', { kind: 'neutral' });
        return;
      }
      const newest = targets[0];
      const ok = await createConfirm({
        title: 'Acknowledge alerts',
        message: `Acknowledge ${targets.length} alert${targets.length === 1 ? '' : 's'}? Newest: ${newest.reason || 'No reason given.'}`,
        confirmLabel: 'Acknowledge',
      });
      if (!ok || destroyed.value) return;
      state.ackAllRunning = true;
      updateAckAll();
      const failures = [];
      let acked = 0;
      for (const target of targets) {
        const live = state.rows.find((row) => String(row.id) === String(target.id));
        if (!live || live.acked) continue;
        const failure = await ackOne(live, { collect: true });
        if (failure) failures.push(failure);
        else acked += 1;
      }
      state.ackAllRunning = false;
      updateAckAll();
      if (failures.length) toast(failures.join(' '), { kind: 'danger' });
      else toast(`Acknowledged ${acked} alert${acked === 1 ? '' : 's'}.`, { kind: 'success' });
      loadStats();
    }

    /* ------------------------------------------------------------- export */

    function exportCsv() {
      const rows = visibleRows();
      let header;
      let lines;
      if (state.segment === 'admin') {
        header = ['Time', 'Actor', 'Action', 'Target', 'Rev', 'Outcome'];
        lines = rows.map((row) => csvLine([
          absoluteTime(row.at),
          row.actor,
          row.action,
          row.target,
          row.revision,
          row.outcome,
        ]));
      } else {
        header = ['Time', 'Email', 'Company', 'Reason', 'Status', 'Ack'];
        lines = rows.map((row) => csvLine([
          absoluteTime(row.at),
          row.email,
          row.company,
          row.reason,
          row.acked ? 'acked' : 'new',
          row.ackedAt ? absoluteTime(row.ackedAt) : '',
        ]));
      }
      const csv = [csvLine(header), ...lines].join('\r\n');
      const blob = new Blob([csv], { type: 'text/csv;charset=utf-8' });
      const url = URL.createObjectURL(blob);
      const link = el('a', {
        href: url,
        download: `${state.segment}-${todayStamp()}.csv`,
        style: { display: 'none' },
      });
      document.body.appendChild(link);
      link.click();
      link.remove();
      setTimeout(() => URL.revokeObjectURL(url), 0);
      toast(`Exported ${rows.length} row${rows.length === 1 ? '' : 's'}.`, { kind: 'success' });
    }

    /* ---------------------------------------------------------- table spec */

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

    function guardColumns() {
      return [
        {
          key: 'at',
          label: 'Time',
          width: 160,
          kind: 'mono',
          render: (value) => timeCell(value),
        },
        { key: 'email', label: 'Email', width: 220, kind: 'text' },
        { key: 'company', label: 'Company', width: 140, kind: 'text' },
        { key: 'reason', label: 'Reason', width: 240, kind: 'text' },
        {
          key: 'acked',
          label: 'Status',
          width: 90,
          render: (value) => badge(value ? 'acked' : 'new', { tone: value ? 'neutral' : 'warning' }),
        },
        {
          key: 'ackedAt',
          label: 'Ack',
          width: 64,
          kind: 'actions',
          render: (value, row) => ackCell(value, row),
        },
      ];
    }

    function ackCell(value, row) {
      const id = row && row.id != null ? String(row.id) : '';
      const failure = state.ackErrors.get(id);
      if (row.acked) {
        return el('span', {
          class: 'ui-mono-value',
          text: relativeTime(value),
          title: absoluteTime(value) || undefined,
        });
      }
      const stack = el('div', { class: 'ui-stack', style: { gap: 'var(--sp-1)' } });
      const pending = state.pending.has(id);
      const btn = el('button', {
        class: 'ui-rowbtn',
        type: 'button',
        text: pending ? 'Acking\u2026' : 'Ack',
        disabled: pending,
        title: pending ? 'Acknowledging\u2026' : 'Acknowledge this alert',
        attrs: pending ? { 'aria-busy': 'true' } : {},
      });
      if (!pending) btn.addEventListener('click', (event) => {
        event.stopPropagation();
        ackOne(row);
      });
      stack.appendChild(btn);
      if (failure) {
        stack.appendChild(el('div', {
          class: 'ui-field-error',
          text: failure,
          title: failure,
        }));
      }
      return stack;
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

    function guardExpanded(row) {
      return el('div', { class: 'ui-stack' },
        detail('Route', row.route),
        detail('Host', row.host),
        detail('IP', row.ip),
        detail('Client time', row.clientTimestamp),
        detail('Alert ID', row.id),
      );
    }

    /* ---------------------------------------------------------- structure */

    function buildFilterBar() {
      const filters = [{
        id: 'range',
        type: 'select',
        label: 'Time range',
        value: state.range,
        options: RANGE_OPTIONS,
        onChange: (value) => setRange(value),
      }];
      if (state.segment === 'guard') {
        filters.push({
          id: 'unacked',
          type: 'checkbox',
          label: 'Unacked only',
          checked: state.unacked,
          onChange: (checked) => {
            state.unacked = checked === true;
            persist();
            renderRows();
          },
        });
      }

      const actions = [{
        label: 'Export',
        variant: 'secondary',
        title: 'Current page only',
        onClick: exportCsv,
      }];
      if (state.segment === 'guard') {
        actions.push({
          label: 'Ack all visible',
          variant: 'secondary',
          disabled: true,
          title: 'No unacked alerts in view',
          onClick: ackAllVisible,
        });
      }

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
        filters,
        actions,
        count: { label: countLabel(0, 0) },
      });

      const ackBtn = filterBar.el.querySelectorAll('button');
      for (const btn of ackBtn) {
        if (btn.textContent === 'Ack all visible') {
          btn.dataset.logAction = 'ack-all';
          break;
        }
      }
    }

    function buildTable() {
      if (table && typeof table.destroy === 'function') table.destroy();
      table = createTable({
        columns: state.segment === 'admin' ? adminColumns() : guardColumns(),
        rows: [],
        getRowKey,
        expandedRow: state.segment === 'admin' ? adminExpanded : guardExpanded,
        caption: state.segment === 'admin' ? 'Audit log' : 'Guard alerts',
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
      renderMeta();
      renderRows();
      loadCurrent();
      if (state.segment === 'guard') loadStats();
    }

    /* --------------------------------------------------------------- live */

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
      if (state.segment === 'guard' && type === 'guard.alert') {
        scheduleRefresh();
        return;
      }
      if (state.segment === 'admin' && AUDIT_EVENTS.has(type)) scheduleRefresh();
    }

    /* ------------------------------------------------------------- teardown */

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
