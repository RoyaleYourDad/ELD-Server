/**
 * People — Directory / Managers / Marks, plus the shared person drawer.
 *
 * Spec: docs/IA.md §2.1 (binding), docs/DESIGN.md, docs/CONTRACT.md.
 * Data comes from the store only; mutations go through store actions and every
 * write is followed by a health load so the status-strip revision is current.
 */
import {
  el,
  createTable,
  createDrawer,
  createModal,
  createConfirm,
  createFilterBar,
  toast,
  badge,
  field,
  input,
  select,
  emptyState,
  errorState,
  skeleton,
  preserveView,
} from '../primitives.js';
import { api } from '../data/client.js';
import { store } from '../data/store.js';

const SEGMENTS = [
  { id: 'directory', label: 'Directory' },
  { id: 'managers', label: 'Managers' },
  { id: 'marks', label: 'Marks' },
];

const SEGMENT_IDS = new Set(SEGMENTS.map((s) => s.id));
const ALARMS_LIMIT = 1000;
const ORPHAN_TTL = 30000;
const EM_DASH = '\u2014';
const ALARMS_VIEW = `marksAlarms:${JSON.stringify({ limit: ALARMS_LIMIT })}`;
/* Mirrors the contract's employee email rule (server/validate.js). */
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;
const EMAIL_MAX = 254;

const PAGE_CSS = `
.people-segs{display:flex;gap:var(--sp-4);height:var(--h-segment);border-bottom:var(--bw) solid var(--c-border)}
.people-seg{height:100%;padding:0;border:0;border-bottom:var(--bw) solid transparent;background:none;font-size:var(--fs-2);color:var(--c-text-2);cursor:pointer;white-space:nowrap}
.people-seg:hover{color:var(--c-text-1)}
.people-seg.is-active{color:var(--c-text-1);font-weight:var(--fw-medium);border-bottom-color:var(--c-text-1)}
.people-seg:focus-visible{outline:none;box-shadow:var(--ring)}
.people-muted{font-size:var(--fs-1);color:var(--c-text-2)}
.people-copy{background:none;border:0;padding:0;font-family:var(--font-mono);font-size:var(--fs-2);color:var(--c-text-1);cursor:pointer;text-align:left}
.people-copy:hover{text-decoration:underline}
.people-copy:focus-visible{outline:none;box-shadow:var(--ring);border-radius:var(--r-control)}
.people-kv{display:grid;grid-template-columns:calc(var(--sp-16) + var(--sp-6)) 1fr;gap:var(--sp-1) var(--sp-3);font-size:var(--fs-2);margin:0}
.people-kv dt{font-size:var(--fs-1);color:var(--c-text-2)}
.people-kv dd{margin:0;color:var(--c-text-1);overflow-wrap:anywhere;font-variant-numeric:var(--numeric)}
.people-h{font-size:var(--fs-1);font-weight:var(--fw-medium);color:var(--c-text-2);margin-top:var(--sp-4)}
.people-section{display:flex;flex-direction:column;gap:var(--sp-2)}
.people-pre{margin:0;padding:var(--sp-3);background:var(--c-canvas);border:var(--bw) solid var(--c-border);border-radius:var(--r-control);font-family:var(--font-mono);font-size:var(--fs-1);color:var(--c-text-1);max-height:calc(var(--sp-16) * 7);overflow:auto;white-space:pre-wrap;overflow-wrap:anywhere}
.people-summary{cursor:pointer;font-size:var(--fs-2);color:var(--c-text-2)}
.people-line{display:flex;flex-wrap:wrap;align-items:center;gap:var(--sp-2);font-size:var(--fs-1);color:var(--c-text-2)}
.people-diff{display:flex;flex-direction:column;gap:var(--sp-2);font-size:var(--fs-1);color:var(--c-text-2)}
.people-diff-pre{margin:0;padding:var(--sp-2);border:var(--bw) solid var(--c-border);border-radius:var(--r-control);background:var(--c-canvas);font-family:var(--font-mono);font-size:var(--fs-1);max-height:calc(var(--sp-16) * 5);overflow:auto;white-space:pre-wrap}
.people-err{color:var(--c-danger);font-size:var(--fs-1);overflow-wrap:anywhere;white-space:pre-wrap}
.people-actions{display:flex;flex-wrap:wrap;gap:var(--sp-2)}
.people-modal-rows{display:flex;flex-direction:column;gap:var(--sp-2);max-height:calc(var(--sp-16) * 6);overflow:auto}
.people-modal-row{display:grid;grid-template-columns:calc(var(--sp-16) * 2) 1fr;gap:var(--sp-2);align-items:center}
.people-mono{font-family:var(--font-mono);font-size:var(--fs-1);color:var(--c-text-2)}
.people-mono-strong{font-family:var(--font-mono);font-size:var(--fs-2);color:var(--c-text-1)}
`;

/* ------------------------------------------------------------------ format */

function toMs(value) {
  if (value == null || value === '') return null;
  if (typeof value === 'number') return value < 1e12 ? value * 1000 : value;
  const ms = Date.parse(value);
  return Number.isNaN(ms) ? null : ms;
}

function relative(value) {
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

function absolute(value) {
  const ms = toMs(value);
  if (ms == null) return '';
  return new Date(ms).toISOString().replace('T', ' ').replace(/\.\d{3}Z$/, ' UTC');
}

function count(value) {
  const n = Number(value);
  return Number.isFinite(n) ? n.toLocaleString('en-US') : null;
}

function bytes(value) {
  const n = Number(value);
  if (!Number.isFinite(n)) return null;
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(n < 10240 ? 1 : 0)} KB`;
  return `${(n / (1024 * 1024)).toFixed(1)} MB`;
}

function timeCell(value) {
  const rel = relative(value);
  if (rel == null) return el('span', { class: 'ui-muted', text: EM_DASH, title: 'No value' });
  return el('span', { class: 'ui-mono-value', text: rel, title: absolute(value) });
}

/* Clipboard write that also works in non-secure contexts (LAN http://),
   where navigator.clipboard is unavailable. Resolves true on success. */
async function writeClipboard(value) {
  const text = value == null ? '' : String(value);
  if (navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
    try {
      await navigator.clipboard.writeText(text);
      return true;
    } catch {
      /* fall through to the legacy path */
    }
  }
  let area = null;
  try {
    area = document.createElement('textarea');
    area.value = text;
    area.setAttribute('readonly', '');
    area.style.position = 'fixed';
    area.style.top = '-1000px';
    area.style.left = '-1000px';
    area.style.opacity = '0';
    document.body.appendChild(area);
    const selection = document.getSelection();
    const previous = selection && selection.rangeCount > 0 ? selection.getRangeAt(0) : null;
    area.select();
    area.setSelectionRange(0, area.value.length);
    const copied = document.execCommand('copy');
    if (selection) {
      selection.removeAllRanges();
      if (previous) selection.addRange(previous);
    }
    return !!copied;
  } catch {
    return false;
  } finally {
    if (area && area.parentNode) area.parentNode.removeChild(area);
  }
}

function copyable(text, title) {
  const value = text == null ? '' : String(text);
  return el('button', {
    class: 'people-copy',
    type: 'button',
    text: value,
    title: title || `Click to copy ${value}`,
    on: {
      click: async (event) => {
        event.stopPropagation();
        const ok = await writeClipboard(value);
        if (ok) toast(`Copied ${value}.`, { kind: 'neutral' });
        else toast('Could not copy to the clipboard.', { kind: 'danger' });
      },
    },
  });
}

function errMessage(err) {
  return err && err.message ? err.message : 'Request failed.';
}

function retryText(err) {
  return Number.isFinite(err && err.retryAfter)
    ? `${errMessage(err)} Retry in ${err.retryAfter}s.`
    : errMessage(err);
}

function parseRowIndex(message) {
  const m = /^rows\[(\d+)\]/.exec(String(message || ''));
  return m ? Number(m[1]) : -1;
}

/* Contract rule: trim, lowercase, max 254, then EMAIL_RE. Returns
   { ok: true, email } or { ok: false, error }. Empty is not allowed here. */
function normalizeEmail(raw) {
  const email = String(raw == null ? '' : raw).trim().toLowerCase();
  if (!email) return { ok: false, error: 'Enter an email address.' };
  if (email.length > EMAIL_MAX) {
    return { ok: false, error: `Email must be ${EMAIL_MAX} characters or fewer.` };
  }
  if (!EMAIL_RE.test(email)) {
    return { ok: false, error: `email looks invalid: ${email}` };
  }
  return { ok: true, email };
}

function showModalError(modal, err) {
  const base = errMessage(err);
  const extra = Array.isArray(err && err.errors) ? err.errors : [];
  if (!Number.isFinite(err && err.retryAfter)) {
    modal.setError([base, ...extra].join('\n'));
    return;
  }
  let left = err.retryAfter;
  const paint = () => modal.setError([`${base} Retry in ${left}s.`, ...extra].join('\n'));
  paint();
  const timer = setInterval(() => {
    left -= 1;
    if (left <= 0) {
      clearInterval(timer);
      modal.setError([base, ...extra].join('\n'));
    } else paint();
  }, 1000);
}

async function downloadMarks(email) {
  try {
    const data = await api.marks.file(email);
    const blob = new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `location-marks-${email}.json`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  } catch (err) {
    toast(errMessage(err), { kind: 'danger' });
  }
}

function jsonPre(value) {
  return el('pre', { class: 'people-pre', text: JSON.stringify(value, null, 2) });
}

/* -------------------------------------------------------------------- page */

export default {
  mount({ segment }) {
    const root = el('div', { class: 'ui-stack', dataset: { page: 'people' } });
    root.appendChild(el('style', { text: PAGE_CSS }));

    const persisted = store.loadTableState('people') || {};
    const storedFilters = persisted.filters && typeof persisted.filters === 'object' ? persisted.filters : {};

    function initialSegState(id) {
      const saved = storedFilters[id] && typeof storedFilters[id] === 'object' ? storedFilters[id] : {};
      return {
        search: typeof saved.search === 'string' ? saved.search : '',
        filters: saved.filters && typeof saved.filters === 'object' ? saved.filters : {},
        sort: saved.sort && typeof saved.sort === 'object' ? saved.sort : null,
      };
    }

    const mem = {
      directory: initialSegState('directory'),
      managers: initialSegState('managers'),
      marks: initialSegState('marks'),
    };

    const explicitSeg = (() => {
      const parts = String(location.hash || '').replace(/^#\/?/, '').split('/').filter(Boolean);
      return parts.length > 1 && SEGMENT_IDS.has(parts[1]) ? parts[1] : null;
    })();
    let active = explicitSeg
      || (SEGMENT_IDS.has(persisted.segment) ? persisted.segment : null)
      || (SEGMENT_IDS.has(segment) ? segment : 'directory');
    const selection = { directory: new Set() };
    const orphanCache = new Map();
    let orphanError = null;
    let orphanBusy = null;
    let disposed = false;

    const alarmsView = () => store.state.views[ALARMS_VIEW] || null;
    const joinView = () => store.state.views.marksJoinReport || null;

    function saveState() {
      store.saveTableState('people', {
        segment: active,
        filters: {
          directory: mem.directory,
          managers: mem.managers,
          marks: mem.marks,
        },
      });
    }

    async function refreshRevision() {
      try { await store.load('health'); } catch { /* strip keeps its last value */ }
    }

    /* -------------------------------------------------- orphan derivation */

    async function orphanSetFor(bucketRows) {
      const now = Date.now();
      const set = new Set();
      let anyFailed = false;
      for (const row of bucketRows) {
        const email = row && row.email;
        if (!email) continue;
        let cached = orphanCache.get(email);
        if (!cached || now - cached.at > ORPHAN_TTL) {
          try {
            const detail = await store.actions.marks.loadDetail(email);
            const orphan = Array.isArray(detail.rows) && detail.rows.some((r) => r.orphan === true);
            cached = { at: Date.now(), orphan };
            orphanCache.set(email, cached);
          } catch {
            anyFailed = true;
            cached = cached || { at: Date.now(), orphan: false };
          }
        }
        if (cached.orphan) set.add(email);
      }
      if (anyFailed) throw new Error("Couldn't evaluate orphans.");
      return set;
    }

    async function ensureOrphans() {
      if (orphanBusy) return orphanBusy;
      const rows = store.state.marks.rows || [];
      orphanBusy = orphanSetFor(rows)
        .then((set) => { orphanError = null; return set; })
        .catch((err) => { orphanError = errMessage(err); return null; })
        .finally(() => { orphanBusy = null; });
      return orphanBusy;
    }

    /* --------------------------------------------------------- segment bar */

    function segBar() {
      const bar = el('div', { class: 'people-segs', attrs: { role: 'tablist', 'aria-label': 'People segments' } });
      for (const seg of SEGMENTS) {
        const isActive = seg.id === active;
        bar.appendChild(el('button', {
          class: `people-seg${isActive ? ' is-active' : ''}`,
          type: 'button',
          text: seg.label,
          attrs: { role: 'tab', 'aria-selected': isActive ? 'true' : 'false' },
          on: {
            click: () => {
              if (active === seg.id) return;
              active = seg.id;
              saveState();
              try { history.replaceState(null, '', `#/people/${seg.id}`); } catch { /* ignore */ }
              render();
            },
          },
        }));
      }
      return bar;
    }

    /* ------------------------------------------------------------ helpers */

    function joinLine(onOrphans) {
      const view = joinView();
      if (!view) return null;
      const wrap = el('div', { class: 'people-line' });
      const keys = Number(view.totalKeys) || 0;
      const orphans = Array.isArray(view.orphans) ? view.orphans.length : 0;
      wrap.appendChild(el('button', {
        class: 'ui-rowbtn',
        type: 'button',
        text: `${count(keys)} keys \u00b7 ${count(orphans)} orphan`,
        title: 'Show orphan drivers',
        on: { click: onOrphans },
      }));
      const alarms = alarmsView();
      if (alarms && Number(alarms.count) === (alarms.rows || []).length && (alarms.rows || []).length >= ALARMS_LIMIT) {
        wrap.appendChild(el('span', { class: 'people-muted', text: `Showing first ${ALARMS_LIMIT} alarms` }));
      }
      return wrap;
    }

    function alarmEmailSet() {
      const view = alarmsView();
      if (!view) return null;
      return new Set((view.rows || []).map((r) => r.email));
    }

    /**
     * Marks status keyed by EMPLOYEE email, with the two products folded
     * together. Status rows are per BUCKET ("<email>" or "zms:<email>"), so a
     * person with both products appears twice in the raw list - the Directory
     * only wants one number per person.
     */
    function marksMap() {
      const map = new Map();
      for (const row of store.state.marks.rows || []) {
        if (!row) continue;
        // Group by the EMPLOYEE, not the bucket key: the Rtelogs and ZMS logins
        // of one person are usually different addresses, so an email key would
        // count them as two people. operatorId is the stable join.
        const ids = [];
        if (row.operatorId != null && String(row.operatorId).trim()) {
          ids.push('op:' + String(row.operatorId).trim());
        }
        if (row.employeeEmail) ids.push('em:' + String(row.employeeEmail).toLowerCase());
        if (row.email) ids.push('em:' + String(row.email).toLowerCase());
        if (!ids.length) continue;
        for (const id of ids) {
          const prev = map.get(id) || { markCount: 0, driverCount: 0, sources: [] };
          prev.markCount += Number.isFinite(row.markCount) ? row.markCount : 0;
          prev.driverCount += Number.isFinite(row.driverCount) ? row.driverCount : 0;
          if (row.source && !prev.sources.includes(row.source)) prev.sources.push(row.source);
          map.set(id, prev);
        }
      }
      return map;
    }

    function searchMatch(search, values) {
      const q = String(search || '').trim().toLowerCase();
      if (!q) return true;
      return values.some((v) => v != null && String(v).toLowerCase().includes(q));
    }

    /* --------------------------------------------------------- Directory */

    function renderDirectory() {
      const cache = mem.directory;
      let dirBar = null;

      const rowsFor = () => {
        const s = store.state;
        const employees = s.config.employees || [];
        const byMarks = marksMap();
        const alarms = alarmEmailSet();
        const state = dirBar ? dirBar.getState() : { search: cache.search, filters: cache.filters };
        const filters = state.filters || {};
        const search = state.search || '';
        return employees
          .filter((emp) => searchMatch(search, [emp.name, emp.operatorId, emp.internalId, emp.email, emp.zmsEmail]))
          .filter((emp) => !filters.alarmsOnly || (emp.email && alarms && alarms.has(emp.email)))
          .filter((emp) => !filters.orphansOnly || (emp.email && orphanCache.get(emp.email) && orphanCache.get(emp.email).orphan))
          .map((emp) => {
            // Marks can arrive under the Rtelogs email or the ZMS one.
            const opKey = emp.operatorId != null && String(emp.operatorId).trim()
              ? 'op:' + String(emp.operatorId).trim()
              : null;
            const statusRt = emp.email ? byMarks.get('em:' + String(emp.email).toLowerCase()) : null;
            const statusZms = emp.zmsEmail ? byMarks.get('em:' + String(emp.zmsEmail).toLowerCase()) : null;
            const statusOp = opKey ? byMarks.get(opKey) : null;
            const status = statusOp || statusRt || statusZms;
            const markTotal = statusOp
              ? statusOp.markCount
              : (statusRt && Number.isFinite(statusRt.markCount) ? statusRt.markCount : 0) +
                (statusZms && Number.isFinite(statusZms.markCount) ? statusZms.markCount : 0);
            const sources = (status && status.sources) || [];
            return {
              ...emp,
              displayName: emp.name || emp.email || emp.operatorId || '',
              marks: status ? markTotal : null,
              markSources: sources,
            };
          });
      };

      const filtersActive = () => {
        const st = dirBar ? dirBar.getState() : { search: cache.search, filters: cache.filters };
        return Boolean(String(st.search || '').trim())
          || Boolean(st.filters && (st.filters.alarmsOnly || st.filters.orphansOnly));
      };

      const emptyFor = () => {
        const employees = store.state.config.employees || [];
        return employees.length === 0
          ? {
            title: 'No employees yet.',
            hint: 'Add an employee or import an export from the extension.',
            action: { label: 'Import', onClick: openImport },
          }
          : {
            title: 'No employees match these filters.',
            hint: `Clear the filters to see all ${employees.length} employees.`,
            action: {
              label: 'Clear filters',
              onClick: () => { if (dirBar) dirBar.el.querySelector('.ui-reset')?.click(); },
            },
          };
      };

      const columns = [
        {
          key: 'displayName', label: 'Name', width: 220, kind: 'text', sortable: true, minWidth: 140,
          render: (value, row) => el('span', {
            class: 'ui-text-value',
            text: row.name || row.email || row.operatorId || EM_DASH,
            title: row.name || row.email || row.operatorId || 'No name set',
          }),
        },
        {
          key: 'operatorId', label: 'Op ID', width: 120, kind: 'mono', sortable: true, minWidth: 96,
          render: (value) => (value ? copyable(value) : el('span', { class: 'ui-muted', text: EM_DASH })),
        },
        {
          key: 'internalId', label: 'Internal ID', width: 120, kind: 'mono', sortable: true, minWidth: 96,
          render: (value) => (value ? copyable(value) : el('span', { class: 'ui-muted', text: EM_DASH })),
        },
        {
          key: 'email', label: 'Email', width: 240, kind: 'link', sortable: true, minWidth: 180,
          render: (value) => (value
            ? el('a', { href: `mailto:${value}`, text: value, title: value })
            : el('span', { class: 'ui-muted', text: 'Not linked', title: 'Use Link email in the \u22ef menu.' })),
        },
        {
          key: 'zmsEmail', label: 'ZMS email', width: 240, kind: 'link', sortable: true, minWidth: 180,
          render: (value) => (value
            ? el('a', { href: `mailto:${value}`, text: value, title: value })
            : el('span', { class: 'ui-muted', text: EM_DASH, title: 'ZMS sign-in email used by Copy Info on beta.zmseld.com.' })),
        },
        {
          key: 'marks', label: 'Marks', width: 96, align: 'right', kind: 'text', format: 'count', sortable: true, minWidth: 80,
        },
        { key: '__actions', label: '\u22ef', width: 152, align: 'right', kind: 'actions' },
      ];

      /* Open renders as a direct row button, whose title comes from
         `disabledReason(row)` when it is a function. Copy email lives in the
         ⋯ menu, which reads `disabledReason` as a plain string. Matching each
         surface avoids a stale tooltip on enabled buttons. */
      const rowActions = [
        {
          label: 'Open',
          disabled: (row) => !row.email,
          disabledReason: () => 'Link an email to open this person.',
          onClick: (row) => openPerson(row.email, row, 'overview'),
        },
        {
          label: 'Edit',
          disabled: () => false,
          onClick: (row) => openPerson(row.email, row, 'overview', true),
        },
        {
          label: 'Link email',
          hidden: (row) => Boolean(row.email),
          onClick: (row) => openLinkEmail(row),
        },
        {
          label: 'Copy email',
          disabled: (row) => !row.email,
          disabledReason: 'Link an email to copy it.',
          onClick: (row) => copyText(row.email),
        },
        { label: 'Delete', danger: true, onClick: (row) => deleteEmployees([row], row.operatorId) },
      ];

      const view = el('div', { class: 'ui-stack' });
      const join = joinLine(() => {
        active = 'marks';
        mem.marks.filters = { ...(mem.marks.filters || {}), orphansOnly: true, alarmsOnly: false };
        saveState();
        ensureOrphans().then(() => render());
      });
      if (join) view.appendChild(join);
      const s0 = store.state;
      if (s0.ui.errors.marks && s0.ui.loaded.employees) {
        view.appendChild(el('div', { class: 'people-muted', text: 'Marks counts unavailable.' }));
      }
      if (s0.ui.errors.employees) {
        view.appendChild(el('div', {
          class: 'ui-banner ui-banner--danger',
          attrs: { role: 'alert' },
          text: errMessage(s0.ui.errors.employees),
        }));
      }

      const bar = createFilterBar({
        search: { value: cache.search, placeholder: 'Search employees', onChange: () => onFilterChange() },
        filters: [
          {
            id: 'alarmsOnly',
            type: 'toggle',
            label: 'Alarms only',
            checked: !!cache.filters.alarmsOnly,
            title: alarmEmailSet() ? undefined : 'Alarm counts unavailable.',
          },
          {
            id: 'orphansOnly',
            type: 'toggle',
            label: 'Orphans only',
            checked: !!cache.filters.orphansOnly,
            title: orphanError ? "Couldn't evaluate orphans." : undefined,
          },
        ],
        actions: [
          { label: 'Import', variant: 'secondary', onClick: openImport },
          { label: 'New employee', variant: 'primary', onClick: openNewEmployee },
        ],
        count: { label: '' },
        onChange: () => onFilterChange(),
        onReset: () => onFilterChange(),
      });
      dirBar = bar;

      const table = createTable({
        columns,
        rows: [],
        getRowKey: 'operatorId',
        rowKey: 'operatorId',
        selectable: true,
        selectedIds: Array.from(selection.directory),
        caption: 'Employees directory',
        sort: cache.sort,
        rowActions,
        onRowClick: (row) => { if (row.email) openPerson(row.email, row, 'overview'); },
        onSelectionChange: (ids) => {
          selection.directory = new Set(ids);
          bar.el.hidden = ids.length > 0;
        },
        onSortChange: (sort) => { cache.sort = sort; saveState(); },
        loading: 'first',
        emptyState: emptyFor(),
        bulkActions: [
          { label: 'Link emails', onClick: (ids, rows) => openBulkLink(rows) },
          { label: 'Delete', variant: 'danger', onClick: (ids, rows) => deleteEmployees(rows) },
        ],
      });
      table.el.querySelector('.ui-table')?.classList.add('people-table--directory');

      bar.el.hidden = selection.directory.size > 0;
      view.append(bar.el, table.el);
      if (orphanError) view.appendChild(el('div', { class: 'people-muted', text: orphanError }));

      function paintCount() {
        const employees = store.state.config.employees || [];
        if (!bar.setCount) return;
        bar.setCount(filtersActive()
          ? { label: `${rowsFor().length} of ${employees.length} employees` }
          : null);
      }

      function apply() {
        const s = store.state;
        const employeesError = s.ui.errors.employees;
        const loadedEmployees = !!s.ui.loaded.employees;
        table.update({
          rows: employeesError ? [] : rowsFor(),
          selectedIds: Array.from(selection.directory),
          emptyState: emptyFor(),
          loading: !loadedEmployees && !employeesError ? 'first' : false,
          error: employeesError ? { message: errMessage(employeesError), retry: retryEmployees } : null,
        });
        paintCount();
      }

      function onFilterChange() {
        const st = bar.getState();
        cache.search = st.search;
        cache.filters = { ...st.filters };
        saveState();
        const paint = () => apply();
        if (cache.filters.orphansOnly && orphanError == null) {
          ensureOrphans().then(() => {
            if (orphanError) {
              view.appendChild(el('div', { class: 'people-err', text: orphanError }));
            }
            paint();
          });
        } else paint();
      }

      apply();
      function signature() {
        /* Reference identity, not counts: a rename with the same row count
           must still repaint. `apply()` then defers to the table's own
           keyed/cell signature gate, which emits zero mutations when data is
           byte-identical. */
        const s = store.state;
        const st = dirBar ? dirBar.getState() : { search: cache.search, filters: cache.filters };
        return [
          active, s.config.employees, s.marks.rows, alarmsView(),
          s.ui.loaded.employees ? 1 : 0,
          s.ui.errors.employees ? 'e' : '', s.ui.errors.marks ? 'k' : '',
          orphanError ? 'o' : '',
          /* filters/search are tiny — a value string is cheap and stable
             (getState() returns a fresh copy each call). */
          `${st.search || ''}\u0001${JSON.stringify(st.filters || {})}`,
        ];
      }
      function refresh() { apply(); }
      return { el: view, refresh, signature };
    }

    async function retryEmployees() {
      try { await Promise.all([store.load('employees'), store.load('marks')]); } catch { /* shown inline */ }
    }

    /* ---------------------------------------------------------- Managers */

    function renderManagers() {
      const cache = mem.managers;
      let mgrBar = null;

      const rowsFor = () => {
        const managers = store.state.config.managers || [];
        const st = mgrBar ? mgrBar.getState() : { search: cache.search };
        return managers
          .filter((m) => searchMatch(st.search || '', [m.email, m.name, m.note]))
          .map((m) => ({ ...m, displayName: m.name || '', note: m.note || null }));
      };

      const columns = [
        {
          key: 'email', label: 'Email', width: 260, kind: 'link', sortable: true, minWidth: 200,
          render: (value) => el('a', { href: `mailto:${value}`, text: value, title: value }),
        },
        { key: 'displayName', label: 'Name', width: 220, kind: 'text', sortable: true, minWidth: 140 },
        { key: 'note', label: 'Note', width: 320, kind: 'text', sortable: true, minWidth: 180 },
        { key: '__actions', label: '\u22ef', width: 152, align: 'right', kind: 'actions' },
      ];

      const rowActions = [
        { label: 'Edit', onClick: (row) => openManagerDrawer(row) },
        { label: 'Copy email', onClick: (row) => copyText(row.email) },
        { label: 'Delete', danger: true, onClick: (row) => deleteManager(row) },
      ];

      const view = el('div', { class: 'ui-stack' });
      const s0 = store.state;
      if (s0.ui.errors.managers) {
        view.appendChild(el('div', {
          class: 'ui-banner ui-banner--danger',
          attrs: { role: 'alert' },
          text: errMessage(s0.ui.errors.managers),
        }));
      }

      const bar = createFilterBar({
        search: { value: cache.search, placeholder: 'Search managers', onChange: () => onFilter() },
        actions: [{ label: 'Add manager', variant: 'primary', onClick: openNewManager }],
        onChange: () => onFilter(),
        onReset: () => onFilter(),
      });
      mgrBar = bar;

      const table = createTable({
        columns,
        rows: [],
        getRowKey: 'email',
        rowKey: 'email',
        caption: 'Managers',
        sort: cache.sort,
        rowActions,
        onRowClick: (row) => openManagerDrawer(row),
        onSortChange: (sort) => { cache.sort = sort; saveState(); },
        loading: 'first',
        emptyState: {
          title: 'No managers yet.',
          hint: 'Add a manager email to include managers in config exports.',
          action: { label: 'Add manager', onClick: openNewManager },
        },
      });

      table.el.querySelector('.ui-table')?.classList.add('people-table--managers');

      function apply() {
        const s = store.state;
        const managersError = s.ui.errors.managers;
        const loaded = !!s.ui.loaded.managers;
        table.update({
          rows: managersError ? [] : rowsFor(),
          loading: !loaded && !managersError ? 'first' : false,
          error: managersError ? { message: errMessage(managersError), retry: retryManagers } : null,
        });
      }

      function onFilter() {
        const st = bar.getState();
        cache.search = st.search;
        saveState();
        apply();
      }

      view.append(bar.el, table.el);
      apply();
      function signature() {
        const s = store.state;
        return [active, s.config.managers, s.ui.loaded.managers ? 1 : 0,
          s.ui.errors.managers ? 'e' : '', cache.search || ''];
      }
      return { el: view, refresh: apply, signature };
    }

    async function retryManagers() {
      try { await store.load('managers'); } catch { /* shown inline */ }
    }

    /* ------------------------------------------------------------- Marks */

    function renderMarks() {
      const cache = mem.marks;
      let marksBar = null;

      const rowsFor = () => {
        const source = store.state.marks.rows || [];
        const alarms = alarmEmailSet();
        const st = marksBar ? marksBar.getState() : { search: '', filters: cache.filters };
        const filters = st.filters || {};
        const alarmView = alarmsView();
        return source
          .filter((row) => !filters.alarmsOnly || (alarms && alarms.has(row.email)))
          .filter((row) => !filters.orphansOnly || (orphanCache.get(row.email) && orphanCache.get(row.email).orphan))
          .map((row) => ({
            ...row,
            // One row per BUCKET. Rtelogs and ZMS are separate mark sets for the
            // same person, so both the product and the employee are shown.
            source: row.source === 'zms' ? 'zms' : 'rtelogs',
            sourceLabel: row.source === 'zms' ? 'ZMS' : 'Rtelogs',
            employeeLabel: row.name || row.employeeEmail || row.email,
            label: row.name ? `${row.name} · ${row.source === 'zms' ? 'ZMS' : 'Rtelogs'}` : row.email,
            alarms: alarmView ? (alarmView.rows || []).filter((a) => a.email === row.email).length : 0,
          }));
      };

      const columns = [
        {
          key: 'employeeLabel', label: 'Employee', width: 240, kind: 'link', sortable: true, minWidth: 180,
          render: (value, row) => {
            const addr = row.employeeEmail || row.email;
            return el('a', {
              href: `mailto:${addr}`,
              text: row.name || row.employeeEmail || row.email,
              title: `${addr}${row.source === 'zms' ? ' (ZMS marks)' : ''}`,
              on: {
                // Open the employee drawer (a ZMS bucket has no person page of
                // its own - the person is the same employee either way).
                click: (event) => {
                  event.preventDefault();
                  openPerson(row.employeeEmail || row.email, null, 'marks');
                },
              },
            });
          },
        },
        {
          // Which product this mark set belongs to. Rtelogs keys are opaque
          // driver ids; ZMS keys are ZMS driver ids, so the two sets never merge.
          key: 'sourceLabel', label: 'Source', width: 96, kind: 'text', sortable: true, minWidth: 80,
          render: (value, row) => el('span', {
            class: 'people-source-chip',
            text: value,
            title: row.source === 'zms'
              ? 'Marks verified on beta.zmseld.com'
              : 'Marks verified on Rtelogs',
          }),
        },
        { key: 'driverCount', label: 'Drivers', width: 88, align: 'right', kind: 'text', format: 'count', sortable: true, minWidth: 64 },
        { key: 'markCount', label: 'Marks', width: 88, align: 'right', kind: 'text', format: 'count', sortable: true, minWidth: 64 },
        { key: 'alarms', label: 'Alarms', width: 88, align: 'right', kind: 'text', format: 'count', sortable: true, minWidth: 64 },
        { key: 'staleDrivers', label: 'Stale', width: 88, align: 'right', kind: 'text', format: 'count', sortable: true, minWidth: 64 },
        {
          key: 'updatedAt', label: 'Updated', width: 140, kind: 'mono', sortable: true, minWidth: 100,
          render: (value) => timeCell(value),
        },
        { key: '__actions', label: '\u22ef', width: 152, align: 'right', kind: 'actions' },
      ];

      const rowActions = [
        { label: 'Open', onClick: (row) => openPerson(row.email, null, 'marks') },
        { label: 'Raw JSON', onClick: (row) => downloadMarks(row.email) },
        { label: 'Prune drivers\u2026', onClick: (row) => openPrune(row.email) },
        { label: 'Delete marks', danger: true, onClick: (row) => deleteMarks(row) },
      ];

      const view = el('div', { class: 'ui-stack' });
      const join = joinLine(() => {
        mem.marks.filters = { ...(mem.marks.filters || {}), orphansOnly: true, alarmsOnly: false };
        saveState();
        ensureOrphans().then(() => render());
      });
      if (join) view.appendChild(join);
      if (store.state.ui.errors.marks) {
        view.appendChild(el('div', {
          class: 'ui-banner ui-banner--danger',
          attrs: { role: 'alert' },
          text: errMessage(store.state.ui.errors.marks),
        }));
      }

      const bar = createFilterBar({
        filters: [
          { id: 'alarmsOnly', type: 'toggle', label: 'Alarms only', checked: !!cache.filters.alarmsOnly },
          {
            id: 'orphansOnly',
            type: 'toggle',
            label: 'Orphans only',
            checked: !!cache.filters.orphansOnly,
            title: orphanError ? "Couldn't evaluate orphans." : undefined,
          },
        ],
        actions: [
          { label: 'Prune\u2026', variant: 'secondary', onClick: () => openPrune() },
          { label: 'Migrate ZMS', variant: 'secondary', onClick: () => migrateZmsMarks() },
        ],
        onChange: () => onFilter(),
        onReset: () => onFilter(),
      });
      marksBar = bar;

      const table = createTable({
        columns,
        rows: [],
        getRowKey: 'email',
        rowKey: 'email',
        caption: 'Marks status (one row per product)',
        sort: cache.sort,
        rowActions,
        onRowClick: (row) => openPerson(row.email, null, 'marks'),
        onSortChange: (sort) => { cache.sort = sort; saveState(); },
        loading: 'first',
        emptyState: {
          title: 'No marks pushed yet.',
          hint: 'Marks appear after an extension pushes location-review data for a linked employee.',
        },
      });

      table.el.querySelector('.ui-table')?.classList.add('people-table--marks');

      function apply() {
        const s = store.state;
        const marksError = s.ui.errors.marks;
        const loaded = !!s.ui.loaded.marks;
        table.update({
          rows: marksError ? [] : rowsFor(),
          loading: !loaded && !marksError ? 'first' : false,
          error: marksError ? { message: errMessage(marksError), retry: retryMarks } : null,
        });
      }

      function onFilter() {
        const st = bar.getState();
        cache.filters = { ...st.filters };
        saveState();
        const paint = () => apply();
        if (cache.filters.orphansOnly && !orphanError) {
          ensureOrphans().then(() => {
            if (orphanError) view.appendChild(el('div', { class: 'people-err', text: orphanError }));
            paint();
          });
        } else paint();
      }

      view.append(bar.el, table.el);
      apply();

      const totalsLine = el('div', { class: 'people-muted' });
      view.appendChild(totalsLine);
      function paintTotals() {
        const s = store.state;
        const totals = s.marks.totals;
        if (!totals) {
          totalsLine.hidden = true;
          return;
        }
        totalsLine.hidden = false;
        const bits = [];
        bits.push(`${count(totals.employeesWithMarks) || 0} employees with marks`);
        const size = bytes(totals.bytes);
        if (size) bits.push(size);
        if (s.marks.lastPrune && s.marks.lastPrune.at) {
          bits.push(`last prune ${relative(s.marks.lastPrune.at) || EM_DASH}`);
        }
        totalsLine.textContent = bits.join(' \u00b7 ');
      }
      paintTotals();

      function signature() {
        const s = store.state;
        const st = marksBar ? marksBar.getState() : { filters: cache.filters };
        return [active, s.marks.rows, alarmsView(), s.marks.totals,
          s.ui.loaded.marks ? 1 : 0, s.ui.errors.marks ? 'k' : '',
          orphanError ? 'o' : '', JSON.stringify(st.filters || {})];
      }
      function refresh() {
        apply();
        paintTotals();
      }
      return { el: view, refresh, signature };
    }

    /**
     * One-shot housekeeping: move legacy "zms:" driver keys out of Rtelogs
     * buckets into the employees' ZMS buckets. Safe to run repeatedly.
     */
    async function migrateZmsMarks() {
      const ok = await createConfirm({
        title: 'Move legacy ZMS marks?',
        message:
          'ZMS marks used to be stored inside the Rtelogs bucket. This moves them into the ' +
          'employee\'s separate ZMS bucket. Nothing is deleted, and running it again is harmless.',
        confirmLabel: 'Migrate',
      });
      if (!ok) return;
      try {
        const r = await store.actions.marks.migrateZms(false);
        await Promise.all([store.load('marks').catch(() => {}), refreshRevision()]);
        if (r && r.totalMoved) {
          const names = (r.migrated || []).map((m) => m.name || m.employee).slice(0, 3).join(', ');
          toast(
            `Moved ${r.totalMoved} ZMS key(s) for ${r.migrated.length} employee(s)${names ? ': ' + names : ''}.`,
            { kind: 'neutral' }
          );
        } else {
          toast('Nothing to migrate - no legacy ZMS marks found.', { kind: 'neutral' });
        }
        if (r && r.skipped && r.skipped.length) {
          toast(`${r.skipped.length} employee(s) skipped: no ZMS email linked.`, { kind: 'warning' });
        }
        refresh();
      } catch (err) {
        toast(errMessage(err), { kind: 'danger' });
      }
    }

    async function retryMarks() {
      try {
        await Promise.all([
          store.load('marks'),
          store.load('marksAlarms', { limit: ALARMS_LIMIT }),
        ]);
      } catch { /* shown inline */ }
    }

    /* ------------------------------------------------------------ render */

    let mounted = null;   // { el, refresh, signature, seg }
    let offlineBanner = null;

    function ensureOfflineBanner() {
      const show = store.state.ui.connection === 'offline'
        && !(store.state.config.employees || []).length;
      if (show && !offlineBanner) {
        offlineBanner = el('div', {
          class: 'ui-banner ui-banner--danger',
          attrs: { role: 'alert' },
          text: 'Cannot reach the server.',
        });
        root.appendChild(offlineBanner);
      } else if (!show && offlineBanner) {
        offlineBanner.remove();
        offlineBanner = null;
      }
    }

    /**
     * Switch segments — the only path that tears down a subtree. Copy the
     * segment bar in place so keyboard focus on it survives.
     */
    function render() {
      if (disposed) return;
      preserveView(root, () => {
        root.replaceChildren(el('style', { text: PAGE_CSS }), segBar());
        offlineBanner = null;
        const built = active === 'directory'
          ? renderDirectory()
          : active === 'managers' ? renderManagers() : renderMarks();
        mounted = { ...built, seg: active };
        root.appendChild(built.el);
        mounted.sig = built.signature();
        ensureOfflineBanner();
      });
    }

    /** Shallow tuple compare: identity for objects, value for primitives. */
    function sigsEqual(a, b) {
      if (a === b) return true;
      if (!Array.isArray(a) || !Array.isArray(b) || a.length !== b.length) return false;
      for (let i = 0; i < a.length; i += 1) {
        if (a[i] !== b[i]) return false;
      }
      return true;
    }

    /** Patch the current segment in place. No DOM teardown. */
    function refreshCurrent() {
      if (disposed) return;
      if (!mounted || mounted.seg !== active) { render(); return; }
      const next = mounted.signature();
      if (sigsEqual(next, mounted.sig)) return;
      mounted.sig = next;
      mounted.refresh();
      ensureOfflineBanner();
    }

    /* Post-mutation repaint: patch the mounted segment instead of rebuilding
       the page. Used everywhere the data changed but the segment did not. */
    const refresh = () => refreshCurrent();

    /* --------------------------------------------------------- mutations */

    function copyText(text) {
      if (!text) return;
      writeClipboard(text).then((ok) => {
        if (ok) toast(`Copied ${text}.`);
        else toast('Could not copy to the clipboard.', { kind: 'danger' });
      });
    }

    async function deleteEmployees(rows, phrase = 'delete') {
      const targets = (rows || []).filter(Boolean);
      if (!targets.length) return;
      const ids = targets.map((r) => r.operatorId).filter(Boolean);
      const names = targets.map((r) => r.name || r.email || r.operatorId).join(', ');
      const ok = await createConfirm({
        title: `Delete ${ids.length} employee${ids.length === 1 ? '' : 's'}?`,
        message: `${names}. This can be undone from the notification.`,
        confirmLabel: 'Delete',
        destructive: true,
        requirePhrase: phrase,
      });
      if (!ok) return;

      const removed = [];
      const failures = [];
      for (const row of targets) {
        try {
          await store.actions.employees.remove(row.operatorId);
          removed.push(row);
          selection.directory.delete(row.operatorId);
        } catch (err) {
          failures.push(`${row.operatorId}: ${errMessage(err)}`);
        }
      }
      await Promise.all([store.load('employees').catch(() => {}), refreshRevision()]);
      if (failures.length) toast(failures.join(' \u00b7 '), { kind: 'danger' });
      if (removed.length) {
        const undo = store.registerUndo({
          id: `employees.delete:${removed.map((r) => r.operatorId).join(',')}`,
          label: 'Delete employees',
          restore: async () => {
            for (const row of removed) {
              try {
                await store.actions.employees.create({
                  operatorId: row.operatorId,
                  name: row.name ?? null,
                  internalId: row.internalId ?? null,
                  email: row.email ?? null,
                  zmsEmail: row.zmsEmail ?? null,
                });
              } catch (err) {
                toast(errMessage(err), { kind: 'danger' });
              }
            }
            await Promise.all([store.load('employees').catch(() => {}), refreshRevision()]);
            refresh();
          },
        });
        toast(`${removed.length} employee${removed.length === 1 ? '' : 's'} deleted.`, {
          kind: 'neutral',
          undo: () => { undo.run().catch((err) => toast(errMessage(err), { kind: 'danger' })); },
        });
      }
      refresh();
    }

    function openNewEmployee() {
      const operatorId = input({ value: '', maxLength: 64, ariaLabel: 'Operator ID' });
      const name = input({ value: '', maxLength: 200, ariaLabel: 'Name' });
      const internalId = input({ value: '', maxLength: 64, ariaLabel: 'Internal ID' });
      const email = input({ type: 'email', value: '', maxLength: 254, ariaLabel: 'Email', mono: true });
      const zmsEmail = input({ type: 'email', value: '', maxLength: 254, ariaLabel: 'ZMS email', mono: true });
      const fId = field({ label: 'Operator ID', input: operatorId, required: true });
      const fName = field({ label: 'Name', input: name, hint: 'Max 200 characters' });
      const fInternal = field({ label: 'Internal ID', input: internalId });
      const fEmail = field({ label: 'Email', input: email, hint: 'Optional. Rtelogs sign-in email. Must be unique.' });
      const fZmsEmail = field({
        label: 'ZMS email',
        input: zmsEmail,
        hint: 'Optional. ZMS (beta.zmseld.com) sign-in email. Must be unique.',
      });

      let modal;
      const save = {
        label: 'Create employee',
        variant: 'primary',
        loadingLabel: 'Creating\u2026',
        onClick: async () => {
          [fId, fName, fInternal, fEmail, fZmsEmail].forEach((f) => f.setError(null));
          modal.setError(null);
          modal.setBusy(true);
          try {
            const created = await store.actions.employees.create({
              operatorId: operatorId.value.trim(),
              name: name.value.trim() || null,
              internalId: internalId.value.trim() || null,
              email: email.value.trim() || null,
              zmsEmail: zmsEmail.value.trim() || null,
            });
            await Promise.all([store.load('employees').catch(() => {}), refreshRevision()]);
            const label = created.employee?.name || created.employee?.operatorId || operatorId.value;
            toast(`Employee ${label} created.`, { kind: 'neutral' });
            modal.close();
            refresh();
          } catch (err) {
            const message = errMessage(err);
            if (/zmsEmail/i.test(message)) fZmsEmail.setError(message);
            else if (/operatorId/i.test(message)) fId.setError(message);
            else if (/email/i.test(message)) fEmail.setError(message);
            else if (/internalId/i.test(message)) fInternal.setError(message);
            else modal.setError(retryText(err));
            modal.setBusy(false);
          }
        },
      };

      modal = createModal({
        title: 'New employee',
        description: 'Add one employee to the directory.',
        body: [fId, fName, fInternal, fEmail, fZmsEmail],
        actions: [
          { label: 'Cancel', variant: 'secondary', onClick: () => modal.close() },
          save,
        ],
        initialFocus: operatorId,
        onCancel: () => modal.close(),
      });
      modal.open();
    }

    function openManagerDrawer(manager) {
      const originalEmail = manager.email;
      const email = input({ type: 'email', value: manager.email || '', maxLength: 254, mono: true, ariaLabel: 'Email' });
      const name = input({ value: manager.name || '', maxLength: 200, ariaLabel: 'Name' });
      const note = input({ type: 'textarea', value: manager.note || '', maxLength: 500, ariaLabel: 'Note' });
      const fEmail = field({ label: 'Email', input: email, required: true });
      const fName = field({ label: 'Name', input: name });
      const fNote = field({ label: 'Note', input: note, hint: 'Max 500 characters' });

      const drawer = createDrawer({
        title: 'Edit manager',
        subtitle: originalEmail,
        width: 480,
        footer: {
          note: 'Updates this manager only.',
          secondary: { label: 'Cancel', variant: 'ghost', onClick: () => drawer.close() },
          primary: {
            label: 'Save',
            variant: 'primary',
            onClick: async () => {
              [fEmail, fName, fNote].forEach((f) => f.setError(null));
              drawer.setError(null);
              drawer.setBusy(true);
              try {
                await store.actions.managers.update(originalEmail, {
                  email: email.value.trim(),
                  name: name.value.trim() || null,
                  note: note.value.trim() || null,
                });
                await Promise.all([store.load('managers').catch(() => {}), refreshRevision()]);
                toast('Manager updated.', { kind: 'neutral' });
                drawer.setBusy(false);
                drawer.close();
                refresh();
              } catch (err) {
                const message = errMessage(err);
                if (/email|already exists/i.test(message)) fEmail.setError(message);
                drawer.setError(message);
                drawer.setBusy(false);
              }
            },
          },
        },
        onClose: () => { drawer.el.remove(); },
      });

      drawer.panel.querySelector('.ui-drawer-body').append(
        el('div', { class: 'people-section' }, fEmail, fName, fNote),
      );
      drawer.open();
      setTimeout(() => email.focus(), 0);
    }

    async function deleteManager(manager) {
      const ok = await createConfirm({
        title: `Delete manager ${manager.email}?`,
        message: 'Removes this manager from config exports. This cannot be undone.',
        confirmLabel: 'Delete',
        destructive: true,
        requirePhrase: manager.email,
      });
      if (!ok) return;
      try {
        await store.actions.managers.remove(manager.email);
        await Promise.all([store.load('managers').catch(() => {}), refreshRevision()]);
        toast(`Manager ${manager.email} deleted.`, { kind: 'neutral' });
        refresh();
      } catch (err) {
        toast(retryText(err), { kind: 'danger' });
      }
    }

    function openNewManager() {
      const email = input({ type: 'email', value: '', maxLength: 254, mono: true, ariaLabel: 'Email' });
      const name = input({ value: '', maxLength: 200, ariaLabel: 'Name' });
      const note = input({ type: 'textarea', value: '', maxLength: 500, ariaLabel: 'Note' });
      const fEmail = field({ label: 'Email', input: email, required: true });
      const fName = field({ label: 'Name', input: name });
      const fNote = field({ label: 'Note', input: note });

      let modal;
      const save = {
        label: 'Add manager',
        variant: 'primary',
        loadingLabel: 'Adding\u2026',
        onClick: async () => {
          fEmail.setError(null);
          modal.setError(null);
          modal.setBusy(true);
          try {
            await store.actions.managers.create({
              email: email.value.trim(),
              name: name.value.trim() || null,
              note: note.value.trim() || null,
            });
            await Promise.all([store.load('managers').catch(() => {}), refreshRevision()]);
            toast(`Manager ${email.value.trim()} added.`, { kind: 'neutral' });
            modal.close();
            refresh();
          } catch (err) {
            const message = errMessage(err);
            if (/email|already exists/i.test(message)) fEmail.setError(message);
            modal.setError(retryText(err));
            modal.setBusy(false);
          }
        },
      };
      modal = createModal({
        title: 'Add manager',
        description: 'Managers are included in config exports.',
        body: [fEmail, fName, fNote],
        actions: [
          { label: 'Cancel', variant: 'secondary', onClick: () => modal.close() },
          save,
        ],
        initialFocus: email,
        onCancel: () => modal.close(),
      });
      modal.open();
    }

    async function deleteMarks(row) {
      const ok = await createConfirm({
        title: `Delete marks for ${row.email}?`,
        message: 'Empties the stored marks for this employee. The bucket and its history are kept. This cannot be undone.',
        confirmLabel: 'Delete marks',
        destructive: true,
        requirePhrase: row.email,
      });
      if (!ok) return;
      try {
        await store.actions.marks.wipe(row.email);
        await Promise.all([store.load('marks').catch(() => {}), refreshRevision()]);
        toast(`Marks for ${row.email} deleted.`, { kind: 'neutral' });
        if (currentEmail === row.email) fillPanels(currentEmail);
        refresh();
      } catch (err) {
        toast(retryText(err), { kind: 'danger' });
      }
    }

    /* -------------------------------------------------------- single link */

    function openLinkEmail(row) {
      if (!row || !row.operatorId || row.email) return;
      const email = input({
        type: 'email',
        value: '',
        maxLength: EMAIL_MAX,
        mono: true,
        ariaLabel: 'Email',
        placeholder: 'name@example.com',
        onKeydown: (event) => {
          if (event.key === 'Enter') {
            event.preventDefault();
            if (save && save._node && !save._node.disabled) save._node.click();
          }
        },
      });
      const fEmail = field({
        label: 'Email',
        input: email,
        required: true,
        hint: 'Must be unique across employees.',
      });

      let modal;
      const save = {
        label: 'Link email',
        variant: 'primary',
        loadingLabel: 'Saving\u2026',
        onClick: async () => {
          fEmail.setError(null);
          modal.setError(null);
          const validated = normalizeEmail(email.value);
          if (!validated.ok) {
            fEmail.setError(validated.error);
            email.focus();
            return;
          }
          modal.setBusy(true);
          try {
            await store.actions.employees.update(row.operatorId, {
              operatorId: row.operatorId,
              name: row.name ?? null,
              internalId: row.internalId ?? null,
              email: validated.email,
              zmsEmail: row.zmsEmail ?? null,
            });
            await Promise.all([store.load('employees').catch(() => {}), refreshRevision()]);
            toast(`Linked ${validated.email}.`, { kind: 'neutral' });
            modal.close();
            refresh();
          } catch (err) {
            const message = errMessage(err);
            if (/email/i.test(message)) fEmail.setError(message);
            else modal.setError(retryText(err));
            modal.setBusy(false);
          }
        },
      };

      modal = createModal({
        title: 'Link email',
        description: `Add an email to ${row.name || row.operatorId}.`,
        body: [fEmail],
        actions: [
          { label: 'Cancel', variant: 'secondary', onClick: () => modal.close() },
          save,
        ],
        initialFocus: email,
        onCancel: () => modal.close(),
        confirmOnEnter: true,
      });
      modal.open();
    }

    /* -------------------------------------------------------- bulk link */

    function openBulkLink(rows) {
      const targets = (rows || []).filter((r) => r && r.operatorId);
      if (!targets.length) return;
      const inputs = [];
      const list = el('div', { class: 'people-modal-rows' });
      for (const row of targets) {
        const email = input({
          type: 'email',
          value: row.email || '',
          maxLength: 254,
          mono: true,
          ariaLabel: `Email for ${row.operatorId}`,
        });
        const f = field({ label: row.operatorId, input: email });
        inputs.push({ row, email, field: f });
        list.appendChild(el('div', { class: 'people-modal-row' },
          el('span', { class: 'people-mono-strong', text: row.operatorId }),
          f,
        ));
      }

      let modal;
      const apply = {
        label: `Link ${targets.length} employee${targets.length === 1 ? '' : 's'}`,
        variant: 'primary',
        loadingLabel: 'Linking\u2026',
        onClick: async () => {
          inputs.forEach((i) => i.field.setError(null));
          modal.setError(null);
          modal.setBusy(true);
          try {
            const payload = inputs.map((i) => ({
              operatorId: i.row.operatorId,
              email: i.email.value.trim(),
            }));
            const res = await store.actions.employees.bulkLink(payload);
            await Promise.all([store.load('employees').catch(() => {}), refreshRevision()]);
            selection.directory = new Set();
            const linked = Number.isFinite(res.linkedCount) ? res.linkedCount : payload.length;
            toast(`Linked ${linked} employee${linked === 1 ? '' : 's'}.`, { kind: 'neutral' });
            modal.close();
            refresh();
          } catch (err) {
            const strings = Array.isArray(err && err.errors) ? err.errors : [];
            const unrouted = [];
            for (const message of strings) {
              const index = parseRowIndex(message);
              if (index >= 0 && inputs[index]) inputs[index].field.setError(message);
              else unrouted.push(message);
            }
            modal.setError([errMessage(err), ...unrouted].join('\n'));
            modal.setBusy(false);
          }
        },
      };
      modal = createModal({
        title: 'Link emails',
        description: 'Every selected employee gets one email. Duplicate emails are rejected per row.',
        body: list,
        actions: [
          { label: 'Cancel', variant: 'secondary', onClick: () => modal.close() },
          apply,
        ],
        initialFocus: inputs[0] ? inputs[0].email : null,
        onCancel: () => modal.close(),
      });
      modal.open();
    }

    /* ----------------------------------------------------------- import */

    function openImport() {
      const textarea = input({
        type: 'textarea',
        mono: true,
        ariaLabel: 'Import JSON',
        placeholder: 'Paste the extension export or a { "employees": [...] } object',
      });
      const file = el('input', {
        type: 'file',
        class: 'ui-input',
        attrs: { accept: 'application/json,.json' },
        on: {
          change: async (event) => {
            const f = event.target.files && event.target.files[0];
            if (!f) return;
            try { textarea.value = await f.text(); } catch { /* ignore */ }
          },
        },
      });
      const mode = select({
        options: [
          { value: 'merge', label: 'Merge' },
          { value: 'replace', label: 'Replace' },
        ],
        value: 'merge',
        ariaLabel: 'Import mode',
      });
      const modeField = field({
        label: 'Mode',
        input: mode,
        hint: 'Merge updates and adds; Replace rewrites the employee list.',
      });
      const diffHost = el('div', { class: 'people-diff' });
      const applyAction = {
        label: 'Apply import',
        variant: 'primary',
        disabled: true,
        loadingLabel: 'Applying\u2026',
        onClick: () => applyImport(),
      };
      let dry = null;
      let modal;
      let previousEmployees = null;

      function extractEmployees() {
        const raw = textarea.value.trim();
        if (!raw) throw new Error('Paste an export or choose a file first.');
        let parsed;
        try { parsed = JSON.parse(raw); } catch { throw new Error('That is not valid JSON.'); }
        if (parsed && Array.isArray(parsed.employees)) return parsed.employees;
        throw new Error('No employees array found in that JSON.');
      }

      function renderDiff(payload) {
        diffHost.replaceChildren();
        if (Array.isArray(payload.errors) && payload.errors.length) {
          diffHost.appendChild(el('div', { class: 'people-err', text: payload.errors.join('\n') }));
        }
        const diff = payload.diff;
        if (!diff) {
          diffHost.appendChild(el('div', { class: 'people-muted', text: 'No employee diff was returned.' }));
          return;
        }
        const added = Array.isArray(diff.added) ? diff.added : [];
        const changed = Array.isArray(diff.changed) ? diff.changed : [];
        const removed = Array.isArray(diff.removed) ? diff.removed : [];
        diffHost.appendChild(el('div', {
          class: 'people-muted',
          text: `${added.length} added \u00b7 ${changed.length} changed \u00b7 ${removed.length} removed \u00b7 ${(diff.unchanged || []).length} unchanged`,
        }));
        if (added.length) {
          diffHost.appendChild(el('div', { class: 'people-muted', text: `Added: ${added.map((e) => e.operatorId).join(', ')}` }));
        }
        if (changed.length) {
          const lines = [];
          for (const entry of changed) {
            for (const change of entry.fields || []) {
              lines.push(`${entry.operatorId} \u00b7 ${change.name}: ${change.from == null ? EM_DASH : change.from} \u2192 ${change.to == null ? EM_DASH : change.to}`);
            }
          }
          diffHost.appendChild(el('pre', { class: 'people-diff-pre', text: lines.join('\n') }));
        }
        if (removed.length) {
          diffHost.appendChild(el('div', {
            class: 'people-muted',
            text: `Removed (not applied in Merge): ${removed.map((e) => e.operatorId).join(', ')}`,
          }));
        }
      }

      async function runDry() {
        modal.setError(null);
        modal.setBusy(true);
        try {
          const employees = extractEmployees();
          dry = await store.actions.employees.dryRun({ mode: mode.value, employees });
          renderDiff(dry);
          previousEmployees = (store.state.config.employees || []).map((e) => ({ ...e }));
        } catch (err) {
          dry = null;
          const body = err && err.body && typeof err.body === 'object' ? err.body : null;
          if (body && body.diff) renderDiff(body);
          showModalError(modal, err);
        } finally {
          modal.setBusy(false);
          if (applyAction._node) {
            applyAction._node.disabled = !dry || (dry.errors || []).length > 0;
            applyAction._node.title = !dry ? 'Run a dry run first.' : '';
            if (dry) {
              const n = extractEmployees().length;
              applyAction._node.textContent = mode.value === 'replace'
                ? `Replace ${n} employees`
                : `Merge ${n} employees`;
            }
          }
        }
      }

      async function applyImport() {
        if (!dry) return;
        const employees = extractEmployees();
        modal.setError(null);
        modal.setBusy(true);
        try {
          if (mode.value === 'replace') {
            await store.actions.employees.replace(employees);
          } else {
            const patches = [];
            for (const emp of dry.diff.added || []) {
              patches.push({
                operatorId: emp.operatorId,
                name: emp.name ?? null,
                internalId: emp.internalId ?? null,
                email: emp.email ?? null,
                zmsEmail: emp.zmsEmail ?? null,
              });
            }
            for (const entry of dry.diff.changed || []) {
              const patch = { operatorId: entry.operatorId };
              for (const change of entry.fields || []) patch[change.name] = change.to;
              patches.push(patch);
            }
            await store.actions.employees.merge(patches, false);
          }
          const before = previousEmployees || [];
          const undo = store.registerUndo({
            id: `employees.import:${Date.now()}`,
            label: 'Import employees',
            restore: async () => {
              try {
                await store.actions.employees.replace(before);
                await Promise.all([store.load('employees').catch(() => {}), refreshRevision()]);
                refresh();
              } catch (err) {
                toast(errMessage(err), { kind: 'danger' });
              }
            },
          });
          await Promise.all([store.load('employees').catch(() => {}), refreshRevision()]);
          toast(`Imported ${employees.length} employee${employees.length === 1 ? '' : 's'}.`, {
            kind: 'neutral',
            undo: () => { undo.run().catch((err) => toast(errMessage(err), { kind: 'danger' })); },
          });
          modal.close();
          refresh();
        } catch (err) {
          const body = err && err.body && typeof err.body === 'object' ? err.body : null;
          if (body && body.diff) renderDiff(body);
          showModalError(modal, err);
          modal.setBusy(false);
        }
      }

      modal = createModal({
        title: 'Import employees',
        description: 'Dry run first. The diff is shown before anything is written.',
        body: [
          field({ label: 'JSON file', input: file }),
          field({ label: 'Or paste JSON', input: textarea }),
          modeField,
          el('div', { class: 'people-muted', text: 'Templates and managers are not changed here.' }),
          diffHost,
        ],
        actions: [
          { label: 'Cancel', variant: 'secondary', onClick: () => modal.close() },
          { label: 'Run dry run', variant: 'secondary', loadingLabel: 'Checking\u2026', onClick: runDry },
          applyAction,
        ],
        initialFocus: textarea,
        onCancel: () => modal.close(),
      });
      modal.open();
    }

    /* ------------------------------------------------------------ prune */

    function openPrune(email) {
      const ttl = input({ type: 'number', value: '30', min: 1, step: 1, ariaLabel: 'TTL days' });
      const ttlField = field({
        label: 'Delete drivers with no mark newer than',
        input: ttl,
        hint: 'TTL in days',
        required: true,
      });
      const plan = el('div', { class: 'people-diff' });
      const applyAction = {
        label: 'Prune drivers',
        variant: 'primary',
        disabled: true,
        loadingLabel: 'Pruning\u2026',
        onClick: () => applyPrune(),
      };
      let temp = null;
      let modal;

      function readTtl() {
        const n = Number(ttl.value);
        if (!Number.isFinite(n) || n <= 0) {
          throw new Error('ttlDays must be a positive finite number.');
        }
        return n;
      }

      function paintDry(res) {
        plan.replaceChildren();
        if (email) {
          const removed = Array.isArray(res.removed) ? res.removed.length : 0;
          plan.appendChild(el('div', {
            class: 'people-muted',
            text: `${removed} driver${removed === 1 ? '' : 's'} would be removed \u00b7 ${res.kept ?? 0} kept`,
          }));
          applyAction.label = `Prune ${removed} driver${removed === 1 ? '' : 's'}`;
        } else {
          const total = Number(res.removedTotal) || 0;
          const lines = (res.results || [])
            .filter((r) => (r.removed || []).length)
            .map((r) => `${r.email}: ${r.removed.length} removed \u00b7 ${r.kept ?? 0} kept`);
          plan.appendChild(el('div', {
            class: 'people-muted',
            text: `${total} driver${total === 1 ? '' : 's'} would be removed`,
          }));
          if (lines.length) plan.appendChild(el('pre', { class: 'people-diff-pre', text: lines.join('\n') }));
          applyAction.label = `Prune ${total} driver${total === 1 ? '' : 's'}`;
        }
      }

      async function dryRun() {
        modal.setError(null);
        modal.setBusy(true);
        try {
          const body = { ttlDays: readTtl(), dryRun: true };
          if (email) body.email = email;
          temp = await store.actions.marks.pruneDrivers(body);
          paintDry(temp);
        } catch (err) {
          temp = null;
          showModalError(modal, err);
        } finally {
          modal.setBusy(false);
          if (applyAction._node) {
            applyAction._node.disabled = !temp;
            if (temp) applyAction._node.textContent = applyAction.label;
          }
        }
      }

      async function applyPrune() {
        if (!temp) return;
        modal.setError(null);
        modal.setBusy(true);
        try {
          const body = { ttlDays: readTtl() };
          if (email) body.email = email;
          const res = await store.actions.marks.pruneDrivers(body);
          const removed = email ? (res.removed || []).length : (Number(res.removedTotal) || 0);
          await Promise.all([store.load('marks').catch(() => {}), refreshRevision()]);
          if (removed === 0) toast('No drivers to prune.', { kind: 'neutral' });
          else toast(`Pruned ${removed} driver${removed === 1 ? '' : 's'}.`, { kind: 'neutral' });
          modal.close();
          if (email && currentEmail === email) fillPanels(currentEmail);
          refresh();
        } catch (err) {
          showModalError(modal, err);
          modal.setBusy(false);
        }
      }

      modal = createModal({
        title: email ? `Prune drivers for ${email}` : 'Prune old drivers',
        description: 'Deletes individual driver buckets with no mark newer than the TTL. Employee buckets and history are kept.',
        body: [ttlField, plan],
        actions: [
          { label: 'Cancel', variant: 'secondary', onClick: () => modal.close() },
          { label: 'Dry run', variant: 'secondary', loadingLabel: 'Checking\u2026', onClick: dryRun },
          applyAction,
        ],
        initialFocus: ttl,
        onCancel: () => modal.close(),
      });
      modal.open();
    }

    /* ------------------------------------------------------- person drawer */

    const panelHosts = {
      overview: el('div', { class: 'people-section' }),
      marks: el('div', { class: 'people-section' }),
      activity: el('div', { class: 'people-section' }),
    };
    let currentEmail = null;
    let panelToken = 0;

    const personDrawer = createDrawer({
      title: 'Person',
      subtitle: '',
      width: 480,
      tabs: [
        { id: 'overview', label: 'Overview', render: () => panelHosts.overview },
        { id: 'marks', label: 'Marks', render: () => panelHosts.marks },
        { id: 'activity', label: 'Activity', render: () => panelHosts.activity },
      ],
      footer: {
        secondary: {
          label: 'Open raw JSON',
          variant: 'secondary',
          onClick: () => { if (currentEmail) downloadMarks(currentEmail); },
        },
        primary: { label: 'Close', variant: 'ghost', onClick: () => personDrawer.close() },
      },
      onClose: () => {},
    });

    function openPerson(email, employee, tabId, editMode = false) {
      if (!email) {
        openUnlinkedPerson(employee, editMode);
        return;
      }
      currentEmail = email;
      const current = (store.state.config.employees || []).find((e) => e.email === email) || employee || null;
      personDrawer.setTitle((current && current.name) || email);
      personDrawer.setSubtitle(email);
      personDrawer.setError(null);
      personDrawer.open(tabId || 'overview');
      pendingEdit = !!editMode;
      fillPanels(email);
    }

    /* Unlinked employees have no email, so the email-keyed overview endpoints
       cannot load. Render their identity + edit form directly instead. */
    function openUnlinkedPerson(employee, editMode = false) {
      if (!employee) return;
      currentEmail = null;
      panelToken += 1;
      personDrawer.setTitle(employee.name || employee.operatorId || 'Person');
      personDrawer.setSubtitle('No email linked');
      personDrawer.setError(null);
      paintUnlinkedOverview(employee, editMode);
      personDrawer.open('overview');
    }

    function paintUnlinkedOverview(employee, editMode = false) {
      for (const host of Object.values(panelHosts)) host.replaceChildren();
      renderOverview(panelHosts.overview, null, { employee }, editMode);
      panelHosts.marks.replaceChildren(el('div', { class: 'people-muted', text: 'Link an email to see marks.' }));
      panelHosts.activity.replaceChildren(el('div', { class: 'people-muted', text: 'Link an email to see activity.' }));
    }

    let pendingEdit = false;

    async function fillPanels(email) {
      if (!email || email !== currentEmail) return;
      const token = ++panelToken;
      for (const host of Object.values(panelHosts)) host.replaceChildren(skeleton({ rows: 3, block: true }));
      const editMode = pendingEdit;
      pendingEdit = false;
      loadOverview(email, token, editMode);
      loadMarksTab(email, token);
      loadActivity(email, token);
    }

    async function loadOverview(email, token, editMode) {
      let data;
      try {
        data = await store.actions.view.personOverview(email);
      } catch (err) {
        if (token !== panelToken) return;
        panelHosts.overview.replaceChildren(errorState({ message: errMessage(err) }));
        return;
      }
      if (token !== panelToken) return;
      renderOverview(panelHosts.overview, email, data, editMode);
    }

    function renderOverview(host, email, data, editMode = false) {
      host.replaceChildren();
      const employee = data.employee || null;

      host.appendChild(el('div', { class: 'people-h', text: 'Identity' }));
      if (!employee) {
        host.appendChild(el('div', { class: 'people-muted', text: 'No employee record for this email.' }));
      } else {
        host.appendChild(el('dl', { class: 'people-kv' },
          el('dt', { text: 'Name' }), el('dd', { text: employee.name || EM_DASH }),
          el('dt', { text: 'Operator ID' }), el('dd', {}, employee.operatorId ? copyable(employee.operatorId) : document.createTextNode(EM_DASH)),
          el('dt', { text: 'Internal ID' }), el('dd', {}, employee.internalId ? copyable(employee.internalId) : document.createTextNode(EM_DASH)),
          el('dt', { text: 'Email' }), el('dd', {}, employee.email ? el('span', { class: 'people-mono-strong', text: employee.email }) : document.createTextNode(EM_DASH)),
          el('dt', { text: 'ZMS email' }), el('dd', {}, employee.zmsEmail ? el('span', { class: 'people-mono-strong', text: employee.zmsEmail }) : document.createTextNode(EM_DASH)),
        ));
      }

      host.appendChild(el('div', { class: 'people-h', text: 'Token' }));
      const token = data.token || {};
      if (!token.registered) {
        host.appendChild(el('div', { class: 'people-muted', text: 'No token registered.' }));
      } else {
        host.appendChild(el('dl', { class: 'people-kv' },
          el('dt', { text: 'Registered' }), el('dd', {}, badge('registered', { tone: token.stale ? 'warning' : 'success' })),
          el('dt', { text: 'Masked' }), el('dd', {}, el('span', { class: 'people-mono', text: token.masked || EM_DASH })),
          el('dt', { text: 'Host' }), el('dd', { text: token.host || EM_DASH }),
          el('dt', { text: 'Updated' }), el('dd', {}, token.updatedAt ? timeCell(token.updatedAt) : document.createTextNode(EM_DASH)),
          el('dt', { text: 'Stale' }), el('dd', {}, badge(token.stale ? 'stale' : 'ok', { tone: token.stale ? 'warning' : 'neutral' })),
        ));
      }

      const marks = data.marks || {};
      host.appendChild(el('div', { class: 'people-h', text: 'Marks' }));
      host.appendChild(el('dl', { class: 'people-kv' },
        el('dt', { text: 'Drivers' }), el('dd', { text: count(marks.drivers) ?? '0' }),
        el('dt', { text: 'Items' }), el('dd', { text: count(marks.items) ?? '0' }),
        el('dt', { text: 'Alarms' }), el('dd', { text: count(marks.alarms) ?? '0' }),
        el('dt', { text: 'Last mark' }), el('dd', {}, marks.lastMarkAt ? timeCell(marks.lastMarkAt) : document.createTextNode(EM_DASH)),
        el('dt', { text: 'Revision' }), el('dd', {}, el('span', { class: 'people-mono', text: String(marks.revision ?? EM_DASH) })),
      ));

      const alerts = data.alerts || {};
      const audit = data.audit || {};
      host.appendChild(el('div', { class: 'people-h', text: 'Alerts' }));
      host.appendChild(el('dl', { class: 'people-kv' },
        el('dt', { text: 'Count' }), el('dd', { text: count(alerts.count) ?? '0' }),
        el('dt', { text: 'Last alert' }), el('dd', {}, alerts.lastAt ? timeCell(alerts.lastAt) : document.createTextNode(EM_DASH)),
      ));
      host.appendChild(el('div', { class: 'people-h', text: 'Audit' }));
      host.appendChild(el('dl', { class: 'people-kv' },
        el('dt', { text: 'Count' }), el('dd', { text: count(audit.count) ?? '0' }),
        el('dt', { text: 'Last action' }), el('dd', {}, audit.lastAt ? timeCell(audit.lastAt) : document.createTextNode(EM_DASH)),
      ));

      const matches = Array.isArray(data.driverIndexMatches) ? data.driverIndexMatches : [];
      if (matches.length) {
        host.appendChild(el('div', { class: 'people-h', text: 'Index matches' }));
        for (const match of matches) {
          host.appendChild(el('div', {
            class: 'people-muted',
            text: [match.name, match.username, match.company].filter(Boolean).join(' \u00b7 ') || match.uid || EM_DASH,
          }));
        }
      }

      host.appendChild(el('div', { class: 'people-h', text: 'Actions' }));
      const actions = el('div', { class: 'people-actions' });
      if (employee) {
        actions.appendChild(el('button', {
          class: 'ui-btn ui-btn--secondary',
          type: 'button',
          text: 'Edit employee',
          on: { click: () => renderEditForm(host, email, employee, data) },
        }));
      }
      actions.appendChild(el('a', { class: 'ui-btn ui-btn--secondary', href: '#/index', text: 'Manage token' }));
      actions.appendChild(el('a', { class: 'ui-btn ui-btn--secondary', href: '#/log/admin', text: 'View in Log' }));
      host.appendChild(actions);

      if (editMode && employee) renderEditForm(host, email, employee, data);
    }

    function renderEditForm(host, email, employee, overviewData) {
      const originalId = employee.operatorId;
      const operatorId = input({ value: employee.operatorId || '', maxLength: 64, ariaLabel: 'Operator ID' });
      const name = input({ value: employee.name || '', maxLength: 200, ariaLabel: 'Name' });
      const internalId = input({ value: employee.internalId || '', maxLength: 64, ariaLabel: 'Internal ID' });
      const emailInput = input({ type: 'email', value: employee.email || '', maxLength: 254, mono: true, ariaLabel: 'Email' });
      const zmsEmailInput = input({ type: 'email', value: employee.zmsEmail || '', maxLength: 254, mono: true, ariaLabel: 'ZMS email' });
      const fId = field({ label: 'Operator ID', input: operatorId, required: true });
      const fName = field({ label: 'Name', input: name });
      const fInternal = field({ label: 'Internal ID', input: internalId });
      const fEmail = field({ label: 'Email', input: emailInput, hint: 'Rtelogs sign-in email.' });
      const fZmsEmail = field({ label: 'ZMS email', input: zmsEmailInput, hint: 'ZMS (beta.zmseld.com) sign-in email.' });
      const form = el('div', { class: 'people-section' },
        el('div', { class: 'people-h', text: 'Edit employee' }),
        fId, fName, fInternal, fEmail, fZmsEmail,
        el('div', { class: 'people-actions' },
          el('button', {
            class: 'ui-btn ui-btn--primary',
            type: 'button',
            text: 'Save',
            on: {
              click: async (event) => {
                const btn = event.currentTarget;
                [fId, fName, fInternal, fEmail, fZmsEmail].forEach((f) => f.setError(null));
                const rawEmail = emailInput.value.trim();
                const rawZmsEmail = zmsEmailInput.value.trim();
                if (rawEmail) {
                  const validated = normalizeEmail(rawEmail);
                  if (!validated.ok) {
                    fEmail.setError(validated.error);
                    emailInput.focus();
                    return;
                  }
                }
                if (rawZmsEmail) {
                  const validated = normalizeEmail(rawZmsEmail);
                  if (!validated.ok) {
                    fZmsEmail.setError(validated.error);
                    zmsEmailInput.focus();
                    return;
                  }
                }
                btn.disabled = true;
                btn.textContent = 'Saving\u2026';
                try {
                  const saved = await store.actions.employees.update(originalId, {
                    operatorId: operatorId.value.trim(),
                    name: name.value.trim() || null,
                    internalId: internalId.value.trim() || null,
                    email: rawEmail || null,
                    zmsEmail: rawZmsEmail || null,
                  });
                  await Promise.all([store.load('employees').catch(() => {}), refreshRevision()]);
                  toast('Employee updated.', { kind: 'neutral' });
                  const nextEmail = (saved && saved.employee && saved.employee.email) || rawEmail || null;
                  if (nextEmail) {
                    currentEmail = nextEmail;
                    personDrawer.setSubtitle(nextEmail);
                    store.actions.view.personOverview(nextEmail).then((fresh) => {
                      if (currentEmail === nextEmail) renderOverview(host, nextEmail, fresh, false);
                    }).catch((err) => personDrawer.setError(errMessage(err)));
                  } else {
                    const fresh = (store.state.config.employees || []).find((e) => e.operatorId === operatorId.value.trim());
                    paintUnlinkedOverview(fresh || { ...employee, name: name.value.trim() || null }, false);
                  }
                  refresh();
                } catch (err) {
                  const message = errMessage(err);
                  if (/zmsEmail/i.test(message)) fZmsEmail.setError(message);
                  else if (/operatorId/i.test(message)) fId.setError(message);
                  else if (/email/i.test(message)) fEmail.setError(message);
                  else if (/internalId/i.test(message)) fInternal.setError(message);
                  else personDrawer.setError(retryText(err));
                  btn.disabled = false;
                  btn.textContent = 'Save';
                }
              },
            },
          }),
          el('button', {
            class: 'ui-btn ui-btn--ghost',
            type: 'button',
            text: 'Cancel',
            on: {
              click: () => {
                if (email) renderOverview(host, email, overviewData, false);
                else paintUnlinkedOverview(employee, false);
              },
            },
          }),
        ),
      );
      host.replaceChildren(form);
    }

    async function loadMarksTab(email, token) {
      let detail;
      try {
        detail = await store.actions.marks.loadDetail(email);
      } catch (err) {
        if (token !== panelToken) return;
        if (err && (err.kind === 'notfound' || err.status === 404)) {
          panelHosts.marks.replaceChildren(el('div', { class: 'people-muted', text: errMessage(err) }));
        } else {
          panelHosts.marks.replaceChildren(errorState({ message: errMessage(err) }));
        }
        return;
      }
      if (token !== panelToken) return;
      renderMarksTab(panelHosts.marks, email, detail);
    }

    function renderMarksTab(host, email, detail) {
      host.replaceChildren();
      const rows = Array.isArray(detail.rows) ? detail.rows : [];
      const totals = detail.totals || {};

      const columns = [
        {
          key: 'driverUid', label: 'Driver', width: 150, kind: 'mono', minWidth: 120,
          render: (value, row) => el('span', { class: 'people-line' },
            el('span', { text: row.name || row.driverUid, title: row.markKey || row.driverUid }),
            row.orphan ? badge('orphan', { tone: 'warning' }) : null,
          ),
        },
        {
          key: 'companyUid', label: 'Company', width: 120, kind: 'text', minWidth: 100,
          render: (value, row) => el('span', {
            text: row.companyName || row.companyUid || EM_DASH,
            title: row.companyName || row.companyUid || 'No company',
          }),
        },
        { key: 'itemCount', label: 'Items', width: 52, align: 'right', kind: 'text', format: 'count', minWidth: 44 },
        {
          key: 'alarmCount', label: 'Alarms', width: 52, align: 'right', kind: 'text', minWidth: 44,
          render: (value) => el('span', { class: value > 0 ? 'people-err' : '', text: count(value) ?? '0' }),
        },
        {
          key: 'lastMarkAt', label: 'Last mark', width: 80, align: 'right', kind: 'mono', minWidth: 64,
          render: (value) => timeCell(value),
        },
      ];

      const totalsLine = `${count(totals.drivers) ?? 0} drivers \u00b7 ${count(totals.driversLinked) ?? 0} linked \u00b7 ${count(totals.driversOrphan) ?? 0} orphan \u00b7 ${count(totals.items) ?? 0} items \u00b7 ${count(totals.alarms) ?? 0} alarms`;
      host.appendChild(el('div', { class: 'people-line' }, el('span', { class: 'people-muted', text: totalsLine })));

      host.appendChild(el('div', { class: 'people-actions' },
        el('button', {
          class: 'ui-btn ui-btn--secondary',
          type: 'button',
          text: 'Prune old drivers\u2026',
          on: { click: () => openPrune(email) },
        }),
        el('button', {
          class: 'ui-btn ui-btn--danger',
          type: 'button',
          text: 'Delete all marks',
          on: { click: () => deleteMarks({ email }) },
        }),
        el('button', {
          class: 'ui-btn ui-btn--secondary',
          type: 'button',
          text: 'Raw JSON',
          on: { click: () => downloadMarks(email) },
        }),
      ));

      if (!rows.length) {
        host.appendChild(emptyState({
          title: 'No driver buckets for this employee.',
          hint: 'Nothing has been pushed yet.',
        }));
        return;
      }

      const table = createTable({
        columns,
        rows,
        getRowKey: 'driverUid',
        rowKey: 'driverUid',
        caption: `Driver buckets for ${email}`,
        emptyState: { title: 'No driver buckets for this employee.', hint: 'Nothing has been pushed yet.' },
      });
      host.appendChild(table.el);

      const rawHost = el('div', { class: 'people-section' });
      host.appendChild(rawHost);
      loadRaw(rawHost, email);
    }

    async function loadRaw(host, email) {
      let bucket;
      try {
        bucket = await store.actions.marks.loadBucket(email);
      } catch (err) {
        host.replaceChildren(el('div', { class: 'people-muted', text: errMessage(err) }));
        return;
      }
      host.replaceChildren();
      host.appendChild(el('details', {},
        el('summary', { class: 'people-summary', text: 'Raw marks object' }),
        el('div', {
          class: 'people-muted',
          text: `revision ${bucket.revision ?? EM_DASH} \u00b7 ${bucket.driverCount ?? 0} drivers \u00b7 ${bucket.markCount ?? 0} marks`,
        }),
        jsonPre(bucket.marks || {}),
      ));
    }

    async function loadActivity(email, token) {
      const historyHost = el('div', { class: 'people-section' });
      const auditHost = el('div', { class: 'people-section' });
      panelHosts.activity.replaceChildren(historyHost, auditHost);

      try {
        const history = await store.actions.marks.loadHistory(email);
        if (token !== panelToken) return;
        renderHistory(historyHost, history);
      } catch (err) {
        if (token !== panelToken) return;
        if (err && (err.kind === 'notfound' || err.status === 404)) {
          historyHost.replaceChildren(el('div', { class: 'people-muted', text: errMessage(err) }));
        } else {
          historyHost.replaceChildren(errorState({ message: errMessage(err) }));
        }
      }

      try {
        const audit = await store.load('audit', { target: email, limit: 50 });
        if (token !== panelToken) return;
        renderAudit(auditHost, audit);
      } catch (err) {
        if (token !== panelToken) return;
        auditHost.replaceChildren(
          el('div', { class: 'people-h', text: 'Audit' }),
          el('div', { class: 'people-err', text: errMessage(err) }),
        );
      }
    }

    function renderHistory(host, data) {
      host.replaceChildren(el('div', { class: 'people-h', text: 'Marks history' }));
      const history = Array.isArray(data.history) ? data.history : [];
      if (!history.length) {
        host.appendChild(el('div', { class: 'people-muted', text: 'No marks activity for this employee.' }));
        return;
      }
      for (const entry of history) {
        const tone = entry.action === 'wipe' || entry.action === 'prune-drivers' ? 'warning' : 'neutral';
        const marksDelta = `${entry.added == null ? EM_DASH : `+${entry.added}`} / ${entry.removed == null ? EM_DASH : `\u2212${entry.removed}`} marks`;
        const driverDelta = `${entry.addedDrivers == null ? EM_DASH : `+${entry.addedDrivers}`} / ${entry.removedDrivers == null ? EM_DASH : `\u2212${entry.removedDrivers}`} drivers`;
        host.appendChild(el('div', { class: 'people-line' },
          el('span', { class: 'people-mono', text: relative(entry.at) || EM_DASH, title: absolute(entry.at) }),
          badge(entry.action || EM_DASH, { tone }),
          el('span', { class: 'people-muted', text: marksDelta }),
          el('span', { class: 'people-muted', text: driverDelta }),
          el('span', { class: 'people-mono', text: entry.by || EM_DASH }),
          entry.actorDetail ? el('span', { class: 'people-muted', text: entry.actorDetail }) : null,
        ));
      }
    }

    function renderAudit(host, data) {
      host.replaceChildren(el('div', { class: 'people-h', text: 'Audit' }));
      const entries = Array.isArray(data.entries) ? data.entries : [];
      if (!entries.length) {
        host.appendChild(el('div', { class: 'people-muted', text: 'No audit entries for this email.' }));
        return;
      }
      for (const entry of entries) {
        host.appendChild(el('div', { class: 'people-line' },
          el('span', { class: 'people-mono', text: relative(entry.at) || EM_DASH, title: absolute(entry.at) }),
          el('span', { class: 'people-mono', text: entry.action || EM_DASH }),
          badge(entry.outcome || EM_DASH, { tone: entry.outcome === 'ok' ? 'success' : 'danger' }),
        ));
      }
    }

    /* ------------------------------------------------------------- boot */

    render();

    Promise.all([
      store.load('employees').catch(() => {}),
      store.load('managers').catch(() => {}),
      store.load('marks').catch(() => {}),
      store.load('marksAlarms', { limit: ALARMS_LIMIT }).catch(() => {}),
      store.load('marksJoinReport').catch(() => {}),
    ]).then(() => { if (!disposed) (mounted ? refreshCurrent() : render()); });

    const unsubscribe = store.subscribe(() => {
      if (disposed) return;
      /* Cheap signature gate: unrelated store writes (toasts, connection,
         selection on other pages) never reach the DOM. When the segment is
         already mounted, patch in place instead of re-rendering the page. */
      if (!mounted || mounted.seg !== active) {
        render();
        return;
      }
      refreshCurrent();
    });

    return {
      el: root,
      unmount() {
        disposed = true;
        unsubscribe();
        try { personDrawer.close(); } catch { /* already closed */ }
        if (personDrawer.el && personDrawer.el.parentNode) personDrawer.el.remove();
      },
      onEvent() {
        // The store refreshes config/marks on SSE events; the subscription above
        // repaints when the data signature changes. Drawer panels refetch on open.
      },
    };
  },
};
