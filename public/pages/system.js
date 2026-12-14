/**
 * SYSTEM page — Backups · Sessions · Server.
 *
 * Vanilla ES module. All network I/O goes through the store / api client; this
 * module never calls `fetch` itself. Layout and copy come from docs/IA.md §2.5.
 */
import {
  el,
  createTable,
  createModal,
  createConfirm,
  toast,
  badge,
  field,
  input,
  emptyState,
  errorState,
  skeleton,
} from '../primitives.js';
import { api } from '../data/client.js';
import { store } from '../data/store.js';

/* --------------------------------------------------------------- utilities */

const SEGMENTS = [
  { id: 'backups', label: 'Backups' },
  { id: 'sessions', label: 'Sessions' },
  { id: 'devices', label: 'Devices' },
  { id: 'warning', label: 'Vehicles warning' },
  { id: 'server', label: 'Server' },
];

const EM = '\u2014';

/* Cheap slice gate: `changed('health', sig)` returns false when the tuple of
   consumed store fields is byte-identical, so unrelated store notifications
   (toasts, selection, another page's fetch) never touch this page's DOM. */
const sliceSigs = new Map();
function changed(name, sig) {
  if (sliceSigs.get(name) === sig) return false;
  sliceSigs.set(name, sig);
  return true;
}

function absTime(value) {
  if (value == null || value === '') return null;
  const ms = typeof value === 'number' ? (value < 1e12 ? value * 1000 : value) : Date.parse(value);
  if (!Number.isFinite(ms)) return null;
  return new Date(ms).toISOString().replace('T', ' ').replace('.000Z', ' UTC').replace('Z', ' UTC');
}

function relTime(value) {
  if (value == null || value === '') return null;
  const ms = typeof value === 'number' ? (value < 1e12 ? value * 1000 : value) : Date.parse(value);
  if (!Number.isFinite(ms)) return null;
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

function fmtBytes(value) {
  const n = Number(value);
  if (!Number.isFinite(n)) return EM;
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(n < 10240 ? 1 : 0)} KB`;
  if (n < 1024 * 1024 * 1024) return `${(n / (1024 * 1024)).toFixed(1)} MB`;
  return `${(n / (1024 * 1024 * 1024)).toFixed(1)} GB`;
}

function fmtCounts(c) {
  if (!c) return EM;
  return `${c.employees ?? 0}e \u00b7 ${c.managers ?? 0}m \u00b7 ${c.templates ?? 0}t \u00b7 ${c.buttons ?? 0}b`;
}

function viewKey(name, params) {
  if (!params) return name;
  const clean = Object.keys(params)
    .sort()
    .filter((k) => params[k] !== undefined && params[k] !== null && params[k] !== '')
    .reduce((acc, k) => { acc[k] = params[k]; return acc; }, {});
  return Object.keys(clean).length ? `${name}:${JSON.stringify(clean)}` : name;
}

function segmentBar(active) {
  const bar = el('div', {
    class: 'ui-toolbar',
    attrs: { role: 'tablist', 'aria-label': 'System segments' },
    style: {
      gap: 'var(--sp-4)',
      borderBottom: 'var(--bw) solid var(--c-border)',
      marginBottom: 'var(--sp-3)',
      minHeight: 'var(--h-segment)',
      alignItems: 'flex-end',
    },
  });
  for (const seg of SEGMENTS) {
    const isActive = seg.id === active;
    bar.appendChild(el('button', {
      type: 'button',
      text: seg.label,
      attrs: { role: 'tab', 'aria-selected': isActive ? 'true' : 'false' },
      dataset: { segment: seg.id },
      style: {
        background: 'transparent',
        border: '0',
        padding: '0 0 var(--sp-2) 0',
        cursor: 'pointer',
        fontFamily: 'inherit',
        fontSize: 'var(--fs-2)',
        fontWeight: isActive ? 'var(--fw-medium)' : 'var(--fw-regular)',
        color: isActive ? 'var(--c-text-1)' : 'var(--c-text-2)',
        borderBottom: isActive ? 'var(--bw) solid var(--c-text-1)' : 'var(--bw) solid transparent',
      },
      onClick: () => {
        location.hash = `#/system/${seg.id}`;
      },
    }));
  }
  return bar;
}

function sectionHeading(text) {
  return el('div', {
    text,
    style: {
      fontSize: 'var(--fs-1)',
      fontWeight: 'var(--fw-medium)',
      color: 'var(--c-text-2)',
      marginBottom: 'var(--sp-2)',
    },
  });
}

function panel(...children) {
  return el('div', {
    style: {
      display: 'flex',
      flexDirection: 'column',
      gap: 'var(--sp-4)',
      border: 'var(--bw) solid var(--c-border)',
      borderRadius: 'var(--r-panel)',
      background: 'var(--c-surface)',
      padding: 'var(--sp-4)',
    },
  }, ...children);
}

function muted(text) {
  return el('div', { text, style: { fontSize: 'var(--fs-1)', color: 'var(--c-text-2)' } });
}

function defRow(label, valueNode) {
  return el('div', {
    style: {
      display: 'grid',
      gridTemplateColumns: 'minmax(var(--w-sidebar), var(--w-sidebar)) minmax(0, 1fr)',
      gap: 'var(--sp-3)',
      padding: 'var(--sp-1) 0',
    },
  },
  el('div', { text: label, style: { fontSize: 'var(--fs-2)', color: 'var(--c-text-2)' } }),
  el('div', { style: { fontSize: 'var(--fs-2)', color: 'var(--c-text-1)' } }, valueNode));
}

function mono(value) {
  return el('span', {
    text: value == null || value === '' ? EM : String(value),
    style: { fontFamily: 'var(--font-mono)', fontSize: 'var(--fs-2)' },
  });
}

function timeCell(value) {
  const abs = absTime(value);
  const rel = relTime(value);
  if (abs == null) return el('span', { text: EM, style: { color: 'var(--c-text-3)' } });
  return el('span', { text: abs, title: rel || abs, style: { fontFamily: 'var(--font-mono)', fontSize: 'var(--fs-2)' } });
}

function relCell(value) {
  const rel = relTime(value);
  if (rel == null) return el('span', { text: EM, style: { color: 'var(--c-text-3)' } });
  return el('span', { text: rel, title: absTime(value) || rel });
}

function disclosure(summaryLabel, onOpen) {
  const body = el('div');
  body.hidden = true;
  let loadedOnce = false;
  const trigger = el('button', {
    type: 'button',
    text: summaryLabel,
    attrs: { 'aria-expanded': 'false' },
    style: {
      display: 'flex',
      alignItems: 'center',
      gap: 'var(--sp-2)',
      background: 'transparent',
      border: '0',
      padding: '0',
      cursor: 'pointer',
      color: 'var(--c-text-1)',
      fontFamily: 'inherit',
      fontSize: 'var(--fs-2)',
      fontWeight: 'var(--fw-medium)',
    },
  });
  const caret = el('span', { text: '\u25b8', style: { color: 'var(--c-text-2)' } });
  trigger.prepend(caret);
  trigger.addEventListener('click', () => {
    const open = trigger.getAttribute('aria-expanded') !== 'true';
    trigger.setAttribute('aria-expanded', open ? 'true' : 'false');
    caret.textContent = open ? '\u25be' : '\u25b8';
    body.hidden = !open;
    if (open && !loadedOnce) {
      loadedOnce = true;
      if (typeof onOpen === 'function') onOpen();
    }
  });
  return { el: el('div', { style: { display: 'flex', flexDirection: 'column', gap: 'var(--sp-2)' } }, trigger, body), body, trigger };
}

/* ------------------------------------------------------------------- mount */

export default {
  mount({ segment }) {
    const active = SEGMENTS.some((s) => s.id === segment) ? segment : 'backups';
    /* Per-mount gate cache: a remount must not inherit stale signatures. */
    sliceSigs.clear();
    const page = el('section', { class: 'ui-page', dataset: { page: 'system', segment: active } },
      segmentBar(active));

    const cleanups = [];
    const timers = [];
    let running = true;
    const addTimer = (fn, ms) => {
      const id = setInterval(() => { if (running) fn(); }, ms);
      timers.push(id);
      return id;
    };
    const later = (fn, ms) => {
      const id = setTimeout(() => { if (running) fn(); }, ms);
      timers.push(id);
      return id;
    };

    /* ================================================================== */
    /* Backups                                                            */
    /* ================================================================== */
    if (active === 'backups') {
      const historyKey = viewKey('configHistory', { limit: 50 });

      const createBtn = el('button', {
        type: 'button',
        class: 'ui-btn ui-btn--primary',
        text: 'Create backup',
      });
      const importBtn = el('button', {
        type: 'button',
        class: 'ui-btn',
        text: 'Restore from file\u2026',
      });
      const importInput = el('input', {
        type: 'file',
        accept: 'application/json,.json',
        style: { display: 'none' },
      });
      importBtn.addEventListener('click', () => importInput.click());
      importInput.addEventListener('change', () => {
        const file = importInput.files && importInput.files[0];
        importInput.value = '';
        if (file) startBackupImport(file);
      });
      const header = el('div', {
        class: 'ui-page-header',
        style: { justifyContent: 'flex-end' },
      },
      el('div', { class: 'ui-toolbar' }, importBtn, createBtn, importInput));

      const revisionsTable = createTable({
        caption: 'Config revisions',
        rowKey: 'revision',
        columns: [
          { key: 'revision', label: 'Rev', width: 72, align: 'right', kind: 'mono', format: 'count' },
          { key: 'at', label: 'Time', width: 160, align: 'left', kind: 'mono', render: (v) => timeCell(v) },
          { key: 'action', label: 'Action', width: 100, align: 'left', kind: 'badge', tone: (v) => (v === 'save' ? 'neutral' : 'warning') },
          { key: '_counts', label: 'Counts', width: 200, align: 'left', kind: 'text' },
          { key: '__actions', label: 'Restore', width: 90, align: 'right', kind: 'actions' },
        ],
        rows: [],
        loading: 'first',
        rowActions: [
          { label: 'Preview', onClick: (row) => previewRevision(row) },
          { label: 'Restore', danger: true, onClick: (row) => restoreRevision(row) },
        ],
        emptyState: {
          title: 'No config revisions yet.',
          hint: 'Save a change to create the first snapshot.',
        },
      });

      const backupsTable = createTable({
        caption: 'Backup files',
        rowKey: 'name',
        columns: [
          { key: 'name', label: 'File', width: 300, align: 'left', kind: 'mono' },
          { key: 'bytes', label: 'Size', width: 100, align: 'right', kind: 'mono', render: (v) => mono(fmtBytes(v)) },
          { key: 'modifiedAt', label: 'Modified', width: 160, align: 'left', kind: 'mono', render: (v) => timeCell(v) },
          { key: '__download', label: 'Download', width: 100, align: 'right', kind: 'text', render: (v, row) => downloadButton(row) },
          { key: '__actions', label: 'Restore', width: 90, align: 'right', kind: 'actions' },
        ],
        rows: [],
        loading: 'first',
        rowActions: [
          { label: 'Restore', danger: true, onClick: (row) => startBackupRestore(row) },
        ],
        emptyState: {
          title: 'No backups yet.',
          hint: 'Create a backup to protect config, marks and guard history.',
          action: { label: 'Create backup', onClick: () => createBackup() },
        },
      });

      const backupFooter = el('div', {
        dataset: { role: 'backup-caption' },
        style: { fontSize: 'var(--fs-1)', color: 'var(--c-text-2)', marginTop: 'var(--sp-2)' },
      });

      page.append(
        header,
        sectionHeading('Config revisions'),
        revisionsTable.el,
        el('div', { style: { height: 'var(--sp-4)' } }),
        sectionHeading('Backup files'),
        backupsTable.el,
        backupFooter,
      );

      const notLoaded = (key) => !store.state.ui.loaded[key];

      function sync() {
        const s = store.state;
        const view = s.views[historyKey];
        const revError = s.ui.errors[historyKey];
        const revisions = Array.isArray(view && view.revisions)
          ? view.revisions.map((r) => ({ ...r, _counts: fmtCounts(r.counts) }))
          : [];
        revisionsTable.update(revisions, {
          loading: revError ? false : s.ui.loading[historyKey] ? 'refetch' : notLoaded(historyKey) ? 'first' : false,
          error: revError ? { message: revError.message, retry: () => loadRevisions() } : null,
        });

        const bError = s.ui.errors.backups;
        backupsTable.update(Array.isArray(s.backups.items) ? s.backups.items : [], {
          loading: bError ? false : s.ui.loading.backups ? 'refetch' : notLoaded('backups') ? 'first' : false,
          error: bError ? { message: bError.message, retry: () => loadBackups() } : null,
        });

        if (s.backups.max) {
          backupFooter.textContent = `${s.backups.max} backups max \u00b7 ${s.backups.tokensExcluded ? 'tokens excluded' : 'tokens not excluded'}`;
        } else {
          backupFooter.textContent = '';
        }
      }

      const loadRevisions = () => store.load('configHistory', { limit: 50 }).catch(() => {});
      const loadBackups = () => store.actions.system.loadBackups().catch(() => {});
      const refreshAll = () => { loadRevisions(); loadBackups(); store.actions.system.loadHealth().catch(() => {}); };

      async function createBackup() {
        createBtn.disabled = true;
        const idle = createBtn.textContent;
        createBtn.textContent = 'Creating\u2026';
        try {
          const res = await store.actions.system.createBackup();
          toast(`Backup created (${fmtBytes(res && res.bytes)}).`, { kind: 'success' });
          await loadBackups();
        } catch (err) {
          toast(err && err.message ? err.message : 'Backup failed.', { kind: 'danger' });
        } finally {
          if (running) {
            createBtn.disabled = false;
            createBtn.textContent = idle;
          }
        }
      }
      createBtn.addEventListener('click', createBackup);

      function downloadButton(row) {
        const btn = el('button', {
          type: 'button',
          class: 'ui-rowbtn',
          text: 'Download',
          dataset: { role: 'download-backup', name: row.name },
        });
        btn.addEventListener('click', async (event) => {
          event.stopPropagation();
          btn.disabled = true;
          btn.textContent = 'Preparing\u2026';
          try {
            const res = await api.ops.backup(row.name);
            const bundle = res && res.backup ? res.backup.bundle : null;
            const payload = JSON.stringify(bundle == null ? res : bundle, null, 2);
            const blob = new Blob([payload], { type: 'application/json' });
            const url = URL.createObjectURL(blob);
            const a = el('a', { href: url, download: (res && res.backup && res.backup.file) || row.name });
            document.body.appendChild(a);
            a.click();
            a.remove();
            later(() => URL.revokeObjectURL(url), 1000);
          } catch (err) {
            toast(err && err.message ? err.message : 'Couldn\u2019t read the backup.', { kind: 'danger' });
          } finally {
            if (running) {
              btn.disabled = false;
              btn.textContent = 'Download';
            }
          }
        });
        return btn;
      }

      async function previewRevision(row) {
        const body = el('div', { class: 'ui-stack' });
        const modal = createModal({
          title: `Revision ${row.revision}`,
          description: 'Snapshot compared with the current config.',
          variant: 'form',
          body,
          actions: [
            { label: 'Close', variant: 'secondary', onClick: () => modal.close() },
          ],
        });
        modal.open();
        body.append(skeleton({ rows: 3, block: true }));
        try {
          const res = await store.load('configSnapshot', { revision: row.revision });
          const snap = res && res.snapshot ? res.snapshot : null;
          const current = store.state.config;
          body.replaceChildren();
          if (!snap) {
            body.appendChild(errorState({ message: 'Snapshot payload was empty.' }));
            return;
          }
          const snapCounts = {
            employees: Array.isArray(snap.employees) ? snap.employees.length : 0,
            managers: Array.isArray(snap.managers) ? snap.managers.length : 0,
            templates: snap.templates && Array.isArray(snap.templates.templates) ? snap.templates.templates.length : 0,
            buttons: snap.templates && Array.isArray(snap.templates.dropdownButtons) ? snap.templates.dropdownButtons.length : 0,
          };
          const curCounts = {
            employees: store.state.config.employees.length,
            managers: store.state.config.managers.length,
            templates: store.state.config.templates.templates.length,
            buttons: store.state.config.buttons.length,
          };
          const delta = (a, b) => {
            const d = b - a;
            if (d === 0) return 'no change';
            return d > 0 ? `+${d}` : String(d);
          };
          body.append(
            sectionHeading('Snapshot'),
            el('div', { style: { fontSize: 'var(--fs-2)' } }, mono(fmtCounts(snapCounts))),
            el('div', { style: { fontSize: 'var(--fs-1)', color: 'var(--c-text-2)' } }, 'checksum ', mono(row.checksum)),
            sectionHeading('Current'),
            el('div', { style: { fontSize: 'var(--fs-2)' } }, mono(fmtCounts(curCounts))),
            sectionHeading('Delta'),
            el('div', { style: { fontSize: 'var(--fs-2)' } },
              `employees ${delta(snapCounts.employees, curCounts.employees)} \u00b7 `
              + `managers ${delta(snapCounts.managers, curCounts.managers)} \u00b7 `
              + `templates ${delta(snapCounts.templates, curCounts.templates)} \u00b7 `
              + `buttons ${delta(snapCounts.buttons, curCounts.buttons)}`),
          );
        } catch (err) {
          body.replaceChildren(errorState({ message: err && err.message ? err.message : 'Couldn\u2019t load the snapshot.' }));
        }
      }

      async function restoreRevision(row) {
        const rev = row.revision;
        const current = store.state.config;
        const curCounts = {
          employees: current.employees.length,
          managers: current.managers.length,
          templates: current.templates.templates.length,
          buttons: current.buttons.length,
        };
        const ok = await createConfirm({
          title: `Restore revision ${rev}?`,
          message: `Current ${fmtCounts(curCounts)} will be replaced by the snapshot ${fmtCounts(row.counts)}. `
            + 'This writes a new revision. The current config remains in history. This cannot be undone from here.',
          confirmLabel: `Restore revision ${rev}`,
          destructive: true,
          requirePhrase: String(rev),
        });
        if (!ok) return;
        try {
          const res = await store.actions.config.restoreSnapshot(rev);
          toast(`Restored revision ${rev} as revision ${res && res.revision}.`, { kind: 'success' });
          refreshAll();
        } catch (err) {
          const extra = err && Array.isArray(err.errors) && err.errors.length
            ? ` ${err.errors.join(' ')}`
            : '';
          toast(`${err && err.message ? err.message : 'Restore failed.'}${extra}`, { kind: 'danger' });
        }
      }

      async function startBackupRestore(row) {
        let plan = null;
        try {
          const res = await store.actions.system.restoreBackup(row.name, false);
          plan = res && res.plan ? res.plan : null;
        } catch (err) {
          plan = err && err.body && err.body.plan ? err.body.plan : null;
          if (!plan) {
            toast(err && err.message ? err.message : 'Couldn\u2019t build a restore plan.', { kind: 'danger' });
            return;
          }
        }
        if (!plan) {
          toast('Couldn\u2019t build a restore plan.', { kind: 'danger' });
          return;
        }

        const body = el('div', { class: 'ui-stack' });
        const applyBtn = el('button', {
          type: 'button',
          class: 'ui-btn ui-btn--danger',
          text: `Restore ${row.name}`,
          disabled: plan.valid !== true,
          title: plan.valid === true ? undefined : 'The plan reported errors, so restore is disabled.',
        });

        const summary = plan.summary || {};
        const summaryRows = [
          ['Captured at', summary.at == null ? EM : absTime(summary.at)],
          ['Employees', summary.employees],
          ['Managers', summary.managers],
          ['Marks buckets', summary.marksBuckets],
          ['Guard alerts', summary.guardAlertCount],
          ['Audit entries', summary.auditCount],
          ['Tokens excluded', summary.tokensExcluded ? 'yes' : 'no'],
        ];
        body.append(
          sectionHeading('Plan summary'),
          el('div', {}, ...summaryRows.map(([label, value]) => defRow(label, mono(value)))),
          sectionHeading('Actions'),
        );
        const actionList = el('ul', { style: { margin: '0', paddingLeft: 'var(--sp-4)', fontSize: 'var(--fs-2)', color: 'var(--c-text-1)' } });
        for (const line of Array.isArray(plan.actions) ? plan.actions : []) {
          actionList.appendChild(el('li', { text: String(line) }));
        }
        body.appendChild(actionList);

        if (Array.isArray(plan.errors) && plan.errors.length) {
          body.append(
            sectionHeading('Errors'),
            el('div', {
              class: 'ui-banner ui-banner--danger',
              attrs: { role: 'alert' },
              style: { margin: '0' },
            }, ...plan.errors.map((line) => el('div', { text: String(line) }))),
          );
        }

        const modal = createModal({
          title: `Restore backup ${row.name}?`,
          description: plan.valid === true
            ? 'Applying writes a new config revision. This cannot be undone.'
            : 'The plan is invalid; nothing can be applied.',
          variant: 'form',
          body,
          actions: [
            { label: 'Cancel', variant: 'secondary', onClick: () => modal.close() },
            applyBtn,
          ],
        });
        modal.open();

        applyBtn.addEventListener('click', async () => {
          applyBtn.disabled = true;
          applyBtn.textContent = 'Applying\u2026';
          modal.setBusy(true);
          try {
            const res = await store.actions.system.restoreBackup(row.name, true);
            modal.setBusy(false);
            modal.close();
            const applied = res && res.applied ? res.applied : {};
            toast(`Backup restored (config revision ${applied.configRevision}).`, { kind: 'success' });
            const limited = Array.isArray(applied.historyLimitations) ? applied.historyLimitations : [];
            if (limited.length) {
              toast(`History was not restored for: ${limited.join(', ')}`, { kind: 'danger' });
            }
            refreshAll();
          } catch (err) {
            modal.setBusy(false);
            applyBtn.disabled = false;
            applyBtn.textContent = `Restore ${row.name}`;
            const lines = [];
            if (err && err.message) lines.push(err.message);
            const errPlan = err && err.body && err.body.plan;
            if (errPlan && Array.isArray(errPlan.errors)) lines.push(...errPlan.errors);
            if (err && Array.isArray(err.errors)) lines.push(...err.errors);
            modal.setError(lines.join(' '));
          }
        });
        applyBtn.disabled = plan.valid !== true;
      }

      /* Restore from a JSON file the admin downloaded earlier. The server
         validates the bundle and returns the same plan shape as a stored
         backup; nothing is written until the admin confirms. */
      async function startBackupImport(file) {
        let bundle;
        try {
          bundle = JSON.parse(await file.text());
        } catch {
          toast(`${file.name} is not valid JSON.`, { kind: 'danger' });
          return;
        }

        let plan = null;
        try {
          const res = await store.actions.system.importBackup(bundle, false);
          plan = res && res.plan ? res.plan : null;
        } catch (err) {
          plan = err && err.body && err.body.plan ? err.body.plan : null;
          if (!plan) {
            toast(err && err.message ? err.message : 'Couldn\u2019t validate that backup.', { kind: 'danger' });
            return;
          }
        }
        if (!plan || plan.valid !== true) {
          const errors = plan && Array.isArray(plan.errors) ? plan.errors : ['Unknown validation failure.'];
          toast(`Backup rejected: ${errors.join(' ')}`, { kind: 'danger' });
          return;
        }

        const summary = plan.summary || {};
        const ok = await createConfirm({
          title: `Restore ${file.name}?`,
          message: `Captured ${summary.at ? absTime(summary.at) : 'at an unknown time'}: `
            + `${summary.employees} employees, ${summary.managers} managers, ${summary.marksBuckets} marks buckets. `
            + 'Replaces the current config and marks and writes a new revision. '
            + 'The file is also saved to the backup list. This cannot be undone from here.',
          confirmLabel: 'Restore and save',
          destructive: true,
          requirePhrase: 'RESTORE',
        });
        if (!ok) return;

        try {
          const res = await store.actions.system.importBackup(bundle, true);
          const applied = (res && res.applied) || {};
          const savedName = res && res.saved ? res.saved.name : null;
          toast(
            `Backup restored (config revision ${applied.configRevision})`
              + `${savedName ? `; saved as ${savedName}` : ''}.`,
            { kind: 'success' },
          );
          const limited = Array.isArray(applied.historyLimitations) ? applied.historyLimitations : [];
          if (limited.length) {
            toast(`History was not restored for: ${limited.join(', ')}`, { kind: 'danger' });
          }
          refreshAll();
        } catch (err) {
          const lines = [];
          if (err && err.message) lines.push(err.message);
          const errPlan = err && err.body && err.body.plan;
          if (errPlan && Array.isArray(errPlan.errors)) lines.push(...errPlan.errors);
          toast(lines.join(' ') || 'Restore failed.', { kind: 'danger' });
        }
      }

      const unsubscribe = store.subscribe(sync);
      cleanups.push(unsubscribe);
      sync();
      loadRevisions();
      loadBackups();
      addTimer(refreshAll, 30000);

      return {
        el: page,
        unmount() {
          running = false;
          timers.forEach((id) => { clearInterval(id); clearTimeout(id); });
          cleanups.forEach((fn) => { try { fn(); } catch { /* ignore */ } });
          revisionsTable.destroy();
          backupsTable.destroy();
        },
        onEvent(event) {
          if (event && event.type === 'config.changed') refreshAll();
        },
      };
    }

    /* ================================================================== */
    /* Sessions                                                           */
    /* ================================================================== */
    if (active === 'sessions') {
      const banner = el('div', {
        class: 'ui-banner ui-banner--danger',
        attrs: { role: 'alert', 'aria-live': 'polite' },
        style: { margin: '0 0 var(--sp-3) 0', display: 'none' },
        dataset: { role: 'lockout-banner' },
      });

      const sessionsTable = createTable({
        caption: 'Sessions',
        rowKey: 'id',
        columns: [
          /* ID stays clean and fully readable; the "this session" cue lives in
             its own fixed-width column so it can never be squeezed by a
             narrow ID cell (table-layout: fixed would otherwise clip it). */
          { key: 'id', label: 'ID', width: 110, align: 'left', kind: 'mono' },
          {
            key: '__current', label: 'Session', width: 130, align: 'left', kind: 'text',
            render: (value, row) => (row.current
              ? badge('this session', { title: 'Your current session' })
              : el('span', { class: 'ui-muted', text: '\u2014', title: 'Another session' })),
          },
          { key: 'label', label: 'Label', width: 140, align: 'left', kind: 'text' },

          { key: 'createdAt', label: 'Created', width: 160, align: 'left', kind: 'mono', render: (v) => timeCell(v) },
          { key: 'lastSeenAt', label: 'Last seen', width: 160, align: 'left', kind: 'mono', render: (v) => timeCell(v) },
          { key: 'ip', label: 'IP', width: 120, align: 'left', kind: 'mono' },
          { key: 'userAgent', label: 'Client', width: 200, align: 'left', kind: 'text' },
          { key: '__actions', label: '\u22ef', width: 80, align: 'right', kind: 'actions' },
        ],
        rows: [],
        loading: 'first',
        rowActions: [
          {
            label: 'Revoke',
            danger: true,
            hidden: (row) => !!row.current,
            onClick: (row) => revokeSession(row),
          },
        ],
        emptyState: {
          title: 'No other sessions.',
          hint: 'Signing in elsewhere adds a session here.',
        },
      });

      const caption = el('div', {
        dataset: { role: 'sessions-caption' },
        style: { fontSize: 'var(--fs-1)', color: 'var(--c-text-2)', marginTop: 'var(--sp-2)' },
      });

      const tableCol = el('div', {}, sessionsTable.el, caption);

      /* ---- password form (fixed column) ---- */
      const currentInput = input({ type: 'password', autocomplete: 'current-password' });
      const newInput = input({ type: 'password', autocomplete: 'new-password', minLength: 12 });
      const labelInput = input({ type: 'text', maxLength: 40 });
      const currentField = field({ label: 'Current password', input: currentInput, required: true });
      const newField = field({ label: 'New password', input: newInput, hint: 'Minimum 12 characters.', required: true });
      const labelField = field({ label: 'Label (optional)', input: labelInput, hint: 'Max 40 characters.' });
      const formError = el('div', { attrs: { role: 'alert' }, style: { fontSize: 'var(--fs-1)', color: 'var(--c-danger)', display: 'none' } });
      const formHint = el('div', { style: { fontSize: 'var(--fs-1)', color: 'var(--c-text-2)' } });
      const submitBtn = el('button', { type: 'button', class: 'ui-btn ui-btn--primary', text: 'Change password' });

      const form = el('form', {
        style: { display: 'flex', flexDirection: 'column', gap: 'var(--sp-3)' },
        attrs: { autocomplete: 'off' },
      },
        el('div', { text: 'Change password', style: { fontSize: 'var(--fs-3)', fontWeight: 'var(--fw-strong)' } }),
        currentField,
        newField,
        labelField,
        formError,
        formHint,
        el('div', { class: 'ui-toolbar' }, submitBtn),
      );

      const formPanel = el('div', { style: { minWidth: '0' } }, panel(form));

      const grid = el('div', {
        class: 'ui-grid-2',
        style: { alignItems: 'start' },
      }, tableCol, formPanel);

      page.append(banner, grid);

      let retryTimer = null;
      let busy = false;

      function setFormBusy(value, label) {
        busy = value;
        submitBtn.disabled = value;
        submitBtn.textContent = value ? 'Changing\u2026' : 'Change password';
        if (label) formHint.textContent = label;
      }

      function clearRetry() {
        if (retryTimer) { clearInterval(retryTimer); retryTimer = null; }
      }

      function showFormError(message) {
        formError.textContent = message || '';
        formError.style.display = message ? 'block' : 'none';
      }

      async function submitPassword() {
        if (busy) return;
        showFormError('');
        formHint.textContent = '';
        clearRetry();
        if (!currentInput.value) { showFormError('Current password is required.'); return; }
        if (newInput.value.length < 12) { showFormError('Use at least 12 characters.'); return; }
        setFormBusy(true);
        try {
          await store.actions.auth.changePassword(
            currentInput.value,
            newInput.value,
            labelInput.value ? labelInput.value : undefined,
          );
          toast('Password changed. Other sessions were signed out.', { kind: 'success' });
          currentInput.value = '';
          newInput.value = '';
          labelInput.value = '';
          await loadSessions();
        } catch (err) {
          const message = err && err.message ? err.message : 'Could not change the password.';
          const parts = [message];
          if (err && Number.isFinite(err.attemptsLeft)) {
            parts.push(`${err.attemptsLeft} attempt${err.attemptsLeft === 1 ? '' : 's'} left`);
          }
          showFormError(parts.join(' \u00b7 '));
          if (err && Number.isFinite(err.retryAfter) && err.retryAfter > 0) {
            let remaining = err.retryAfter;
            submitBtn.disabled = true;
            submitBtn.textContent = `Try again in ${remaining}s`;
            formHint.textContent = `Too many attempts. Try again in ${remaining}s.`;
            retryTimer = setInterval(() => {
              if (!running) { clearRetry(); return; }
              remaining -= 1;
              if (remaining <= 0) {
                clearRetry();
                if (!busy) {
                  submitBtn.disabled = false;
                  submitBtn.textContent = 'Change password';
                  formHint.textContent = '';
                }
                return;
              }
              submitBtn.textContent = `Try again in ${remaining}s`;
              formHint.textContent = `Too many attempts. Try again in ${remaining}s.`;
            }, 1000);
          }
        } finally {
          if (running) setFormBusy(false);
        }
      }

      submitBtn.addEventListener('click', (event) => {
        event.preventDefault();
        submitPassword();
      });
      form.addEventListener('submit', (event) => {
        event.preventDefault();
        submitPassword();
      });

      const loadSessions = () => store.actions.auth.loadSessions().catch(() => {});

      async function revokeSession(row) {
        const id = String(row.id).slice(0, 8);
        const ok = await createConfirm({
          title: `Revoke session ${id}?`,
          message: 'This signs that session out immediately. This cannot be undone.',
          confirmLabel: 'Revoke',
          destructive: true,
          requirePhrase: id,
        });
        if (!ok) return;
        try {
          await store.actions.auth.revokeSession(id);
          toast(`Session ${id} revoked.`, { kind: 'success' });
          loadSessions();
        } catch (err) {
          toast(err && err.message ? err.message : 'Couldn\u2019t revoke the session.', { kind: 'danger' });
        }
      }

      function sync() {
        const s = store.state;
        const error = s.ui.errors.sessions;
        const items = Array.isArray(s.sessions.items) ? s.sessions.items : [];
        if (!changed('sessions', JSON.stringify([error && error.message, s.ui.loaded.sessions ? 1 : 0,
          s.ui.loading.sessions ? 1 : 0, s.sessions.max, items]))) return;
        sessionsTable.update(items, {
          loading: error ? false : s.ui.loading.sessions ? 'refetch' : !s.ui.loaded.sessions ? 'first' : false,
          error: error ? { message: error.message, retry: () => loadSessions() } : null,
        });
        if (s.sessions.max) {
          caption.textContent = `${items.length} of ${s.sessions.max} used`;
        } else {
          caption.textContent = '';
        }
      }

      /* ---- lockout banner + live countdown ---- */
      let countdownTimer = null;
      let lockoutSig = null;
      function renderLockout() {
        const lockout = store.state.auth.lockout;
        const until = lockout && Number.isFinite(lockout.until) ? lockout.until : null;
        /* Only the lockout timestamp can change this banner. Every other store
           write (health/jobs/sessions toasts…) must not touch it. */
        if (!changed('lockout', String(until))) return;
        if (!until) {
          banner.style.display = 'none';
          banner.textContent = '';
          if (countdownTimer) { clearInterval(countdownTimer); countdownTimer = null; }
          return;
        }
        banner.style.display = 'block';
        const tick = () => {
          const remaining = Math.max(0, until - Date.now());
          const total = Math.ceil(remaining / 1000);
          const mm = String(Math.floor(total / 60)).padStart(2, '0');
          const ss = String(total % 60).padStart(2, '0');
          banner.textContent = `Login is locked until ${absTime(until) || new Date(until).toISOString()}. ${mm}:${ss}`;
        };
        tick();
        if (!countdownTimer) countdownTimer = setInterval(tick, 1000);
      }

      let lockoutPoll = null;
      function ensureLockoutPoll() {
        const has = store.state.auth.lockout && Number.isFinite(store.state.auth.lockout.until);
        if (has && !lockoutPoll) {
          lockoutPoll = setInterval(() => {
            if (!running) return;
            store.actions.auth.loadStatus().catch(() => {});
          }, 5000);
          timers.push(lockoutPoll);
        }
        if (!has && lockoutPoll) {
          clearInterval(lockoutPoll);
          lockoutPoll = null;
        }
      }

      const unsubscribe = store.subscribe(() => { sync(); renderLockout(); ensureLockoutPoll(); });
      cleanups.push(unsubscribe);
      sync();
      renderLockout();
      loadSessions();
      store.actions.auth.loadStatus().catch(() => {});
      addTimer(() => { loadSessions(); store.actions.auth.loadStatus().catch(() => {}); }, 10000);

      return {
        el: page,
        unmount() {
          running = false;
          timers.forEach((id) => { clearInterval(id); clearTimeout(id); });
          clearRetry();
          if (countdownTimer) clearInterval(countdownTimer);
          cleanups.forEach((fn) => { try { fn(); } catch { /* ignore */ } });
          sessionsTable.destroy();
        },
        onEvent(event) {
          if (!event) return;
          if (event.type === 'admin.login' || event.type === 'admin.lockout') {
            loadSessions();
            store.actions.auth.loadStatus().catch(() => {});
          }
        },
      };
    }

    /* ================================================================== */
    /* Vehicles warning                                                   */
    /* ================================================================== */
    if (active === 'warning') {
      const enabledBox = el('input', {
        type: 'checkbox',
        class: 'ui-check',
        id: 'vehicles-warning-enabled',
      });
      const textArea = input({
        type: 'textarea',
        id: 'vehicles-warning-text',
        maxLength: 4000,
        placeholder: 'Warning: Search results are restricted to the current container inventory.',
      });
      textArea.rows = 6;

      const saveBtn = el('button', {
        type: 'button',
        class: 'ui-btn ui-btn--primary',
        text: 'Save warning',
      });
      const status = el('div', {
        style: { fontSize: 'var(--fs-1)', color: 'var(--c-text-2)' },
      });

      let dirty = false;
      const markDirty = () => {
        dirty = true;
        status.textContent = 'Unsaved changes';
      };
      enabledBox.addEventListener('change', markDirty);
      textArea.addEventListener('input', markDirty);

      const enabledHintId = 'vehicles-warning-enabled-hint';
      enabledBox.setAttribute('aria-describedby', enabledHintId);
      const enabledRow = el('label', {
        class: 'ui-row',
        style: { cursor: 'pointer' },
        attrs: { for: 'vehicles-warning-enabled' },
      }, enabledBox, el('span', { class: 'ui-field-label', text: 'Enabled' }));

      const form = panel(
        el('div', { class: 'ui-field' },
          enabledRow,
          el('div', {
            class: 'ui-field-hint',
            id: enabledHintId,
            text: 'Uncheck to hide the warning without deleting the text.',
          }),
        ),
        field({
          label: 'Warning text',
          input: textArea,
          hint: 'Shown on every /vehicles page for every user (managers included). Line breaks are preserved.',
        }),
        el('div', {
          style: { display: 'flex', alignItems: 'center', gap: 'var(--sp-3)' },
        }, saveBtn, status),
      );

      page.append(sectionHeading('Vehicles warning'), form);

      const warningFromStore = () => {
        const bundle = store.state.config.templates || {};
        const w = bundle.warning;
        return {
          enabled: !!(w && w.enabled !== false),
          text: w && typeof w.text === 'string' ? w.text : '',
        };
      };

      function sync() {
        if (dirty) return;
        if (!store.state.ui.loaded.templates) return;
        const w = warningFromStore();
        enabledBox.checked = w.enabled;
        textArea.value = w.text;
      }

      const loadTemplates = () => store.load('templates').catch(() => {});

      saveBtn.addEventListener('click', async () => {
        if (saveBtn.disabled) return;
        saveBtn.disabled = true;
        const label = saveBtn.textContent;
        saveBtn.textContent = 'Saving\u2026';
        status.textContent = '';
        try {
          await store.actions.templates.updateBundle({
            warning: {
              enabled: enabledBox.checked,
              text: textArea.value,
            },
          });
          dirty = false;
          await loadTemplates();
          status.textContent = 'Saved. Open the Trucks page in Rtelogs to see it.';
          toast('Vehicles warning saved.', { kind: 'success' });
        } catch (err) {
          status.textContent = '';
          toast(err && err.message ? err.message : 'Could not save the warning.', { kind: 'danger' });
        } finally {
          if (running) {
            saveBtn.disabled = false;
            saveBtn.textContent = label;
          }
        }
      });

      const unsubscribe = store.subscribe(sync);
      cleanups.push(unsubscribe);

      sync();
      loadTemplates();

      return {
        el: page,
        unmount() {
          running = false;
          timers.forEach((id) => { clearInterval(id); clearTimeout(id); });
          cleanups.forEach((fn) => { try { fn(); } catch { /* ignore */ } });
        },
        onEvent(event) {
          if (event && event.type === 'config.changed') {
            loadTemplates();
          }
        },
      };
    }

    /* ================================================================== */
    /* Devices                                                            */
    /* ================================================================== */
    if (active === 'devices') {
      const intro = el('div', { class: 'sys-device-note' },
        el('div', { text: 'Device approval and access', class: 'sys-device-note-title' }),
        el('div', {
          text: 'A device is a browser profile someone uses with the ELD extension. Approving one lets it read and write shared data as whoever is signed in to the portal on that machine — a PC is never bound to an employee. '
            + 'The server keeps a per-PC history: who was signed in (email, name, Rtelogs/ZMS) hour by hour, and what that account did. '
            + 'Revoking is the kill switch: that device immediately loses access, and you can approve it again later.',
        }),
      );

      const pendingCount = el('span', { class: 'sys-device-count' });
      const pendingHost = el('div', { class: 'sys-device-pending' });
      const selectedRequests = new Set();

      const selectAllBtn = el('button', {
        type: 'button',
        class: 'ui-btn ui-btn--ghost',
        text: 'Select all',
      });
      const approveSelectedBtn = el('button', {
        type: 'button',
        class: 'ui-btn ui-btn--primary',
        text: 'Approve selected',
        disabled: true,
      });
      const pendingTools = el('div', { class: 'sys-device-tools' },
        selectAllBtn,
        approveSelectedBtn,
      );
      const pendingSection = el('div', {},
        el('div', { class: 'sys-device-heading' },
          el('span', { text: 'Pending enrollments' }),
          pendingCount,
          pendingTools,
        ),
        pendingHost,
      );

      const devicesTable = createTable({
        caption: 'Approved devices',
        rowKey: 'deviceId',
        columns: [
          { key: 'label', label: 'Label', width: 180, align: 'left', kind: 'text' },
          {
            key: 'identities', label: 'Signed in', width: 260, align: 'left', kind: 'mono',
            render: (v) => identitiesCell(v),
          },
          { key: 'fingerprint', label: 'Fingerprint', width: 150, align: 'left', kind: 'mono' },
          { key: 'createdAt', label: 'Created', width: 160, align: 'left', kind: 'mono', render: (v) => timeCell(v) },
          { key: 'lastSeenAt', label: 'Last seen', width: 160, align: 'left', kind: 'mono', render: (v) => timeCell(v) },
          { key: 'ip', label: 'IP', width: 120, align: 'left', kind: 'mono' },
          { key: '__actions', label: '\u22ef', width: 140, align: 'right', kind: 'actions' },
        ],
        rows: [],
        loading: 'first',
        rowActions: [
          { label: 'History', onClick: (row) => deviceHistory(row) },
          { label: 'Revoke', danger: true, onClick: (row) => revokeDevice(row) },
        ],
        emptyState: {
          title: 'No approved devices.',
          hint: 'Approve a pending request above to let an extension install read and write shared data.',
        },
      });

      const devicesSection = el('div', {},
        sectionHeading('Approved devices'),
        devicesTable.el,
      );

      page.append(intro, pendingSection, el('div', { style: { height: 'var(--sp-4)' } }), devicesSection);

      const loadPending = () => store.actions.system.loadPendingEnrollments().catch(() => {});
      const loadDevices = () => store.actions.system.loadDevices().catch(() => {});

      selectAllBtn.addEventListener('click', () => {
        if (currentPending.length && selectedRequests.size === currentPending.length) {
          selectedRequests.clear();
        } else {
          for (const pending of currentPending) selectedRequests.add(pending.requestId);
        }
        renderPending(currentPending, null, true, false);
      });
      approveSelectedBtn.addEventListener('click', () => {
        void bulkApprove([...selectedRequests]);
      });

      let currentPending = [];

      function syncPendingTools() {
        const live = new Set(currentPending.map((item) => item.requestId));
        for (const id of [...selectedRequests]) {
          if (!live.has(id)) selectedRequests.delete(id);
        }
        const total = currentPending.length;
        const count = selectedRequests.size;
        approveSelectedBtn.disabled = count === 0;
        approveSelectedBtn.textContent = count ? `Approve selected (${count})` : 'Approve selected';
        selectAllBtn.disabled = total === 0;
        selectAllBtn.textContent = total > 0 && count === total ? 'Clear selection' : 'Select all';
      }

      function renderPending(items, error, loaded, loading) {
        currentPending = Array.isArray(items) ? items : [];
        pendingHost.replaceChildren();
        pendingCount.textContent = currentPending.length ? String(currentPending.length) : '';
        syncPendingTools();
        if (error) {
          pendingHost.appendChild(errorState({ message: error.message, retry: () => loadPending() }));
          return;
        }
        if (!loaded && !items.length) {
          pendingHost.appendChild(skeleton({ rows: 2, block: true }));
          return;
        }
        if (!items.length) {
          pendingHost.appendChild(emptyState({
            title: 'No pending enrollments.',
            hint: 'Open the extension on a new device and start enrollment; its code appears here.',
          }));
          return;
        }
        for (const pending of items) pendingHost.appendChild(pendingCard(pending));
      }

      function pendingCard(pending) {
        const code = el('div', {
          class: 'sys-device-code',
          text: pending.code || EM,
          attrs: { 'aria-label': `Enrollment code ${pending.code || 'unknown'}` },
        });

        const label = el('div', {
          class: 'sys-device-label',
          text: pending.label || 'Unlabelled device',
        });

        const meta = el('div', { class: 'sys-device-meta' },
          metaItem('Fingerprint', mono(pending.fingerprint)),
          metaItem('IP', mono(pending.ip)),
          metaItem('Requested', relCell(pending.createdAt)),
          metaItem('Expires', relCell(pending.expiresAt)),
        );

        const approveBtn = el('button', {
          type: 'button',
          class: 'ui-btn ui-btn--primary',
          text: 'Approve',
          dataset: { role: 'approve-enrollment', code: pending.code || '' },
        });
        const denyBtn = el('button', {
          type: 'button',
          class: 'ui-btn ui-btn--danger',
          text: 'Deny',
          dataset: { role: 'deny-enrollment', code: pending.code || '' },
        });
        approveBtn.addEventListener('click', () => approvePending(pending));
        denyBtn.addEventListener('click', () => denyPending(pending));

        const deviceName = pending.userAgent
          ? el('div', { class: 'sys-device-agent', text: pending.userAgent, title: pending.userAgent })
          : null;

        const check = el('input', {
          type: 'checkbox',
          class: 'sys-device-check',
          attrs: { 'aria-label': `Select ${pending.label || pending.code || 'device'}` },
        });
        check.checked = selectedRequests.has(pending.requestId);
        check.addEventListener('change', () => {
          if (check.checked) selectedRequests.add(pending.requestId);
          else selectedRequests.delete(pending.requestId);
          syncPendingTools();
        });

        return el('div', { class: 'sys-device-card', dataset: { requestId: pending.requestId || '' } },
          check,
          el('div', { class: 'sys-device-card-main' }, code, label, meta, deviceName),
          el('div', { class: 'sys-device-actions' }, approveBtn, denyBtn),
        );
      }

      function metaItem(label, valueNode) {
        return el('div', { class: 'sys-device-meta-item' },
          el('span', { class: 'sys-device-meta-label', text: label }),
          el('span', { class: 'sys-device-meta-value' }, valueNode),
        );
      }

      async function approvePending(pending) {
        const labelInput = input({ type: 'text', maxLength: 80, value: pending.label || '' });
        const body = el('div', { class: 'ui-stack' },
          el('div', { class: 'sys-device-approve-summary' },
            el('span', { class: 'sys-device-meta-label', text: 'Code' }),
            mono(pending.code || EM),
            el('span', { class: 'sys-device-meta-label', text: 'Fingerprint' }),
            mono(pending.fingerprint || EM),
          ),
          field({
            label: 'Device label',
            input: labelInput,
            hint: 'Shown in the approved list. Leave blank to use the label the device sent.',
          }),
        );

        const approveBtn = el('button', { type: 'button', class: 'ui-btn ui-btn--primary', text: 'Approve device' });
        const modal = createModal({
          title: 'Approve device',
          description: `Match the code below with the code shown in the extension. Code ${pending.code || ''}.`,
          variant: 'form',
          body,
          actions: [
            { label: 'Cancel', variant: 'secondary', onClick: () => modal.close() },
            approveBtn,
          ],
        });
        modal.open();

        approveBtn.addEventListener('click', async () => {
          approveBtn.disabled = true;
          approveBtn.textContent = 'Approving\u2026';
          modal.setBusy(true);
          modal.setError('');
          try {
            const res = await store.actions.system.approveEnrollment(pending.requestId, {
              label: labelInput.value.trim() || undefined,
            });
            modal.setBusy(false);
            modal.close();
            const deviceId = res && res.deviceId ? res.deviceId : null;
            toast(deviceId ? `Device approved (${deviceId}).` : 'Device approved.', { kind: 'success' });
            loadPending();
            loadDevices();
          } catch (err) {
            modal.setBusy(false);
            approveBtn.disabled = false;
            approveBtn.textContent = 'Approve device';
            modal.setError(err && err.message ? err.message : 'Could not approve the device.');
          }
        });
      }

      async function denyPending(pending) {
        const ok = await createConfirm({
          title: `Deny request ${pending.code || ''}?`,
          message: 'The extension will keep showing "waiting for approval" until the request expires or it starts again. '
            + 'Nothing is stored for a denied device.',
          confirmLabel: 'Deny',
          destructive: true,
        });
        if (!ok) return;
        try {
          await store.actions.system.denyEnrollment(pending.requestId);
          toast('Enrollment request denied.', { kind: 'success' });
          loadPending();
        } catch (err) {
          toast(err && err.message ? err.message : 'Could not deny the request.', { kind: 'danger' });
        }
      }

      async function bulkApprove(ids) {
        const unique = [...new Set(ids.filter(Boolean))];
        if (!unique.length) return;

        const ok = await createConfirm({
          title: `Approve ${unique.length} device${unique.length === 1 ? '' : 's'}?`,
          message: 'They can read and write shared data immediately. A PC is never bound to an employee: '
            + 'whoever is signed in to the portal on each machine is the actor, and History shows who that was and what they did.',
          confirmLabel: unique.length === 1 ? 'Approve' : `Approve ${unique.length}`,
        });
        if (!ok) return;

        approveSelectedBtn.disabled = true;
        try {
          const res = await store.actions.system.approveEnrollments(unique);
          const approvedList = res && Array.isArray(res.approved) ? res.approved : [];
          const approved = approvedList.length;
          const failed = res && Array.isArray(res.failed) ? res.failed : [];
          const approvedIds = new Set(approvedList.map((item) => item.requestId));
          selectedRequests.clear();
          if (approvedIds.size) {
            currentPending = currentPending.filter((item) => !approvedIds.has(item.requestId));
            renderPending(currentPending, null, true, false);
          }
          if (failed.length) {
            toast(
              `Approved ${approved}; ${failed.length} could not be approved (expired or already handled).`,
              { kind: 'warning' },
            );
          } else {
            toast(`Approved ${approved} device${approved === 1 ? '' : 's'}.`, { kind: 'success' });
          }
          loadPending();
          loadDevices();
        } catch (err) {
          toast(err && err.message ? err.message : 'Could not approve the devices.', { kind: 'danger' });
          syncPendingTools();
        }
      }

      /* ------------------------------------------------ device history */

      const PORTAL_LABELS = { rtelogs: 'Rtelogs', zms: 'ZMS' };

      /** "Signed in" cell: the latest portal account per product, newest first. */
      function identitiesCell(raw) {
        const identities = raw && typeof raw === 'object' ? raw : {};
        const parts = [];
        for (const portal of ['rtelogs', 'zms']) {
          const identity = identities[portal];
          if (!identity || !identity.email) continue;
          const who = identity.name || identity.email;
          const when = identity.at ? ` (${relCell(identity.at)})` : '';
          parts.push(`${who} · ${PORTAL_LABELS[portal]}${when}`);
        }
        if (!parts.length) return el('span', { class: 'ui-muted', text: 'no sign-in seen yet' });
        return el('span', { class: 'sys-device-identities', text: parts.join(' · ') });
      }

      /**
       * Presence grid: one row per hour (newest first) with the portal
       * accounts that were signed in during it. Built from the identity
       * entries — a sign-in lasts until the next sign-in on the same portal.
       */
      function presenceByHour(entries, hours = 48) {
        const now = Date.now();
        const intervals = [];
        const byPortal = new Map();
        for (const entry of entries) {
          if (!entry || entry.kind !== 'identity' || !entry.portal || !entry.at) continue;
          if (!byPortal.has(entry.portal)) byPortal.set(entry.portal, []);
          byPortal.get(entry.portal).push(entry);
        }
        for (const [portal, list] of byPortal) {
          list.sort((a, b) => Date.parse(a.at) - Date.parse(b.at));
          for (let i = 0; i < list.length; i += 1) {
            const start = Date.parse(list[i].at);
            const end = i + 1 < list.length ? Date.parse(list[i + 1].at) : now;
            intervals.push({
              portal,
              email: list[i].email,
              name: list[i].name,
              start,
              end: Math.min(Number.isFinite(end) ? end : now, now),
            });
          }
        }

        const HOUR = 60 * 60 * 1000;
        const currentHour = Math.floor(now / HOUR) * HOUR;
        const rows = [];
        for (let h = 0; h < hours; h += 1) {
          const hourStart = currentHour - h * HOUR;
          const hourEnd = hourStart + HOUR;
          const seen = new Set();
          const present = [];
          for (const interval of intervals) {
            if (interval.start >= hourEnd || interval.end <= hourStart) continue;
            const key = `${interval.portal}\u0000${interval.email}`;
            if (seen.has(key)) continue;
            seen.add(key);
            present.push(interval);
          }
          if (present.length) rows.push({ hourStart, present });
        }
        return rows;
      }

      function hourLabel(hourStart) {
        const from = new Date(hourStart);
        const to = new Date(hourStart + 60 * 60 * 1000);
        const day = from.toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
        const fmt = (d) => d.toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' });
        return `${day} · ${fmt(from)} – ${fmt(to)}`;
      }

      function entryLine(entry) {
        const who = entry.name || entry.email || 'unknown account';
        const portal = entry.portal ? PORTAL_LABELS[entry.portal] || entry.portal : '';
        const at = relCell(entry.at);
        switch (entry.kind) {
          case 'identity':
            return `${who} signed in to ${portal || 'a portal'} (${at})`;
          case 'marks': {
            const count = entry.detail && Number.isFinite(entry.detail.markCount)
              ? entry.detail.markCount
              : null;
            return `${who} saved Location Review marks${count != null ? ` (${count})` : ''} on ${portal} (${at})`;
          }
          case 'handoff':
            return `${who} handed off the Rtelogs sign-in for the driver index (${at})`;
          case 'alert': {
            const reason = entry.detail && entry.detail.reason ? `: ${entry.detail.reason}` : '';
            return `Trucks Guard alert by ${who}${reason} (${at})`;
          }
          default:
            return `${who} — ${entry.kind} (${at})`;
        }
      }

      async function deviceHistory(row) {
        const deviceId = String(row.deviceId || '');
        const name = row.label || deviceId;

        const body = el('div', { class: 'ui-stack' },
          el('div', { class: 'sys-device-history', attrs: { role: 'log' } },
            el('div', { class: 'sys-device-history-loading', text: 'Loading history…' }),
          ),
        );
        const modal = createModal({
          title: `PC history — ${name}`,
          description: 'Who was signed in to this PC (Rtelogs / ZMS), hour by hour, and what that account did. '
            + 'A PC is never bound to an employee; the signed-in portal account is the actor.',
          variant: 'form',
          body,
          actions: [
            { label: 'Close', variant: 'secondary', onClick: () => modal.close() },
          ],
        });
        modal.open();

        let entries = [];
        try {
          const res = await api.devices.activity(deviceId, { limit: 1000 });
          entries = res && Array.isArray(res.entries) ? res.entries : [];
        } catch (err) {
          body.firstChild.replaceChildren(
            el('div', { class: 'ui-muted', text: (err && err.message) || 'Could not load the history.' }),
          );
          return;
        }

        const host = body.firstChild;
        host.replaceChildren();

        if (!entries.length) {
          host.appendChild(el('div', {
            class: 'ui-muted',
            text: 'Nothing recorded yet. The extension reports the signed-in portal account on use and every hour.',
          }));
          return;
        }

        const presence = presenceByHour(entries);
        if (presence.length) {
          host.appendChild(el('div', { class: 'sys-device-history-heading', text: 'Who was here' }));
          const presenceWrap = el('div', { class: 'sys-device-history-presence' });
          for (const hour of presence) {
            const who = hour.present
              .map((p) => `${p.name || p.email} · ${PORTAL_LABELS[p.portal] || p.portal}`)
              .join('  ·  ');
            presenceWrap.appendChild(el('div', { class: 'sys-device-history-hour' },
              el('span', { class: 'sys-device-history-when', text: hourLabel(hour.hourStart) }),
              el('span', { class: 'sys-device-history-who', text: who }),
            ));
          }
          host.appendChild(presenceWrap);
        }

        host.appendChild(el('div', { class: 'sys-device-history-heading', text: 'What they did' }));
        const feed = el('div', { class: 'sys-device-history-feed' });
        for (const entry of entries.slice(0, 200)) {
          feed.appendChild(el('div', { class: 'sys-device-history-entry', text: entryLine(entry) }));
        }
        host.appendChild(feed);
      }

      async function revokeDevice(row) {
        const id = String(row.deviceId || '');
        const name = row.label || id;
        const ok = await createConfirm({
          title: `Revoke ${name}?`,
          message: 'This is the kill switch. The device loses access immediately: it can no longer read or write marks and must be approved again. This cannot be undone.',
          confirmLabel: 'Revoke device',
          destructive: true,
          requirePhrase: id.slice(0, 8),
        });
        if (!ok) return;
        try {
          await store.actions.system.revokeDevice(id);
          toast(`Device ${name} revoked.`, { kind: 'success' });
          loadDevices();
          loadPending();
        } catch (err) {
          toast(err && err.message ? err.message : 'Could not revoke the device.', { kind: 'danger' });
        }
      }

      function sync() {
        const s = store.state;
        const pendingError = s.ui.errors.enrollPending;
        const pendingItems = Array.isArray(s.enrollPending.items) ? s.enrollPending.items : [];
        if (changed('enrollPending', JSON.stringify([
          pendingError && pendingError.message,
          s.ui.loading.enrollPending ? 1 : 0,
          s.ui.loaded.enrollPending ? 1 : 0,
          pendingItems,
        ]))) {
          renderPending(
            pendingItems,
            pendingError,
            !!s.ui.loaded.enrollPending,
            !!s.ui.loading.enrollPending,
          );
        }

        const deviceError = s.ui.errors.devices;
        const devices = Array.isArray(s.devices.items) ? s.devices.items : [];
        devicesTable.update(devices, {
          loading: deviceError ? false : s.ui.loading.devices ? 'refetch' : !s.ui.loaded.devices ? 'first' : false,
          error: deviceError ? { message: deviceError.message, retry: () => loadDevices() } : null,
        });
      }

      const unsubscribe = store.subscribe(sync);
      cleanups.push(unsubscribe);

      const onVisibility = () => {
        if (!running || document.hidden) return;
        loadPending();
        loadDevices();
      };
      document.addEventListener('visibilitychange', onVisibility);
      cleanups.push(() => document.removeEventListener('visibilitychange', onVisibility));

      sync();
      loadPending();
      loadDevices();
      addTimer(() => { if (!document.hidden) loadPending(); }, 5000);
      addTimer(() => { if (!document.hidden) loadDevices(); }, 15000);

      return {
        el: page,
        unmount() {
          running = false;
          timers.forEach((id) => { clearInterval(id); clearTimeout(id); });
          cleanups.forEach((fn) => { try { fn(); } catch { /* ignore */ } });
          devicesTable.destroy();
        },
      };
    }

    /* ================================================================== */
    /* Server                                                             */
    /* ================================================================== */
    const healthBody = el('div');
    const healthWrap = panel(el('div', { style: { display: 'flex', flexDirection: 'column' } }, healthBody));

    const jobsWrap = el('div', { style: { display: 'flex', flexDirection: 'column', gap: 'var(--sp-2)' } });

    const storageLine = el('div', {
      class: 'ui-row',
      style: { gap: 'var(--sp-2)', fontSize: 'var(--fs-2)', color: 'var(--c-text-1)' },
    });
    const storageTable = createTable({
      caption: 'Storage files',
      rowKey: 'file',
      columns: [
        { key: 'file', label: 'File', width: 360, align: 'left', kind: 'mono' },
        { key: 'bytes', label: 'Size', width: 100, align: 'right', kind: 'mono', render: (v) => mono(fmtBytes(v)) },
        {
          key: 'exists', label: 'Exists', width: 90, align: 'left', kind: 'badge',
          tone: (v) => (v ? 'success' : 'danger'),
          render: (v) => badge(v ? 'present' : 'missing', { tone: v ? 'success' : 'danger' }),
        },
        { key: 'lastModified', label: 'Modified', width: 160, align: 'left', kind: 'mono', render: (v) => timeCell(v) },
      ],
      rows: [],
      loading: 'first',
      emptyState: { title: 'No data files.', hint: 'The data directory is empty.' },
    });
    const storageDisclosure = disclosure('Storage detail', null);
    storageDisclosure.body.appendChild(storageTable.el);

    const metricsLine = el('div', {
      style: { fontSize: 'var(--fs-1)', color: 'var(--c-text-2)' },
      dataset: { role: 'metrics-line' },
    });
    const metricsTable = createTable({
      caption: 'Metrics by route',
      rowKey: 'route',
      columns: [
        { key: 'route', label: 'Route', width: 360, align: 'left', kind: 'mono' },
        { key: 'count', label: 'Count', width: 80, align: 'right', kind: 'mono' },
        { key: 'errors4xx', label: '4xx', width: 80, align: 'right', kind: 'mono' },
        { key: 'errors5xx', label: '5xx', width: 80, align: 'right', kind: 'mono' },
        { key: 'r429', label: '429', width: 80, align: 'right', kind: 'mono' },
        { key: 'p50', label: 'p50', width: 80, align: 'right', kind: 'mono', render: (v) => mono(v == null ? EM : `${v} ms`) },
        { key: 'p95', label: 'p95', width: 80, align: 'right', kind: 'mono', render: (v) => mono(v == null ? EM : `${v} ms`) },
        { key: 'max', label: 'Max', width: 80, align: 'right', kind: 'mono', render: (v) => mono(v == null ? EM : `${v} ms`) },
      ],
      rows: [],
      loading: 'first',
      emptyState: { title: 'No requests recorded.', hint: 'Metrics appear after the server handles traffic.' },
    });
    const metricsCaption = el('div', {
      style: { fontSize: 'var(--fs-1)', color: 'var(--c-text-2)', marginTop: 'var(--sp-2)' },
    });
    const metricsDisclosure = disclosure('Metrics detail', () => {
      metricsTable.setLoading('first');
      store.actions.system.loadMetrics().catch(() => {});
    });
    metricsDisclosure.body.append(metricsTable.el, metricsCaption);

    const dangerRule = el('div', { style: { borderTop: 'var(--bw) solid var(--c-border)', marginTop: 'var(--sp-6)' } });

    const resetBtn = el('button', { type: 'button', class: 'ui-btn ui-btn--danger', text: 'Reset config' });
    const dangerZone = el('div', { style: { marginTop: 'var(--sp-4)' } },
      el('div', { text: 'Danger zone', style: { fontSize: 'var(--fs-1)', fontWeight: 'var(--fw-medium)', color: 'var(--c-text-2)', marginBottom: 'var(--sp-2)' } }),
      el('div', {
        style: {
          display: 'flex',
          alignItems: 'flex-start',
          justifyContent: 'space-between',
          gap: 'var(--sp-4)',
        },
      },
      el('div', {},
        el('div', { text: 'Reset config', style: { fontSize: 'var(--fs-3)', fontWeight: 'var(--fw-medium)', color: 'var(--c-text-1)' } }),
        el('div', {
          text: 'Empties employees, managers, templates and buttons. Marks, tokens, logs and backups are not touched. This cannot be undone from here.',
          style: { fontSize: 'var(--fs-2)', color: 'var(--c-text-2)', maxWidth: '72ch' },
        }),
      ),
      resetBtn),
    );

    page.append(
      sectionHeading('Health'),
      healthWrap,
      el('div', { style: { height: 'var(--sp-4)' } }),
      sectionHeading('Jobs'),
      jobsWrap,
      el('div', { style: { height: 'var(--sp-4)' } }),
      sectionHeading('Storage'),
      storageLine,
      storageDisclosure.el,
      el('div', { style: { height: 'var(--sp-4)' } }),
      sectionHeading('Metrics'),
      metricsLine,
      metricsDisclosure.el,
      dangerRule,
      dangerZone,
    );

    function syncHealth() {
      const s = store.state;
      const h = s.health;
      const err = s.ui.errors.health;
      if (!changed('health', JSON.stringify([err && err.message, h && h.revision, h && h.updatedAt, h && h.serverTime, h && h.counts]))) return;
      healthBody.replaceChildren();
      if (err) {
        healthBody.appendChild(errorState({ message: err.message, retry: () => loadHealth() }));
        return;
      }
      if (!h) {
        healthBody.appendChild(skeleton({ rows: 8 }));
        return;
      }
      const counts = h.counts || {};
      const rows = [
        ['Service', mono(h.service)],
        ['Version', mono(h.version)],
        ['Revision', mono(h.revision)],
        ['Updated', relCell(h.updatedAt)],
        ['Employees', el('span', { text: Number.isFinite(counts.employees) ? String(counts.employees) : EM })],
        ['Managers', el('span', { text: Number.isFinite(counts.managers) ? String(counts.managers) : EM })],
        ['Templates', el('span', { text: Number.isFinite(counts.templates) ? String(counts.templates) : EM })],
        ['Buttons', el('span', { text: Number.isFinite(counts.buttons) ? String(counts.buttons) : EM })],
        ['Server clock', mono(h.serverTime)],
      ];
      healthBody.append(...rows.map(([label, node]) => defRow(label, node)));
    }

    function syncJobs() {
      const s = store.state;
      const err = s.ui.errors.jobs;
      if (!changed('jobs', JSON.stringify([err && err.message, s.ui.loaded.jobs ? 1 : 0, s.jobs]))) return;
      jobsWrap.replaceChildren();
      if (err) {
        jobsWrap.appendChild(errorState({ message: err.message, retry: () => loadJobs() }));
        return;
      }
      if (!s.ui.loaded.jobs) {
        jobsWrap.appendChild(skeleton({ rows: 3 }));
        return;
      }
      const jobs = Array.isArray(s.jobs) ? s.jobs : [];
      if (!jobs.length) {
        jobsWrap.appendChild(emptyState({ title: 'No jobs registered.', hint: 'The server exposes no scheduled jobs.' }));
        return;
      }
      for (const job of jobs) {
        jobsWrap.appendChild(jobLine(job));
      }
    }

    /* Per-job run feedback survives the post-run refetch (which rebuilds rows). */
    const jobFeedback = new Map();

    function jobLine(job) {
      const line = el('div', {
        class: 'ui-row',
        style: { flexWrap: 'wrap', gap: 'var(--sp-2)', minHeight: 'var(--h-row)', fontSize: 'var(--fs-2)' },
        dataset: { job: job.name },
      });
      const runBtn = el('button', {
        type: 'button',
        class: 'ui-btn ui-btn--secondary',
        text: 'Run now',
        disabled: !!job.running,
        title: job.running ? 'Job is already running.' : undefined,
      });
      const feedback = jobFeedback.get(job.name) || { error: '', result: null };
      const resultBox = el('div', {
        style: { flexBasis: '100%', fontSize: 'var(--fs-1)', color: 'var(--c-text-2)', fontFamily: 'var(--font-mono)', whiteSpace: 'pre-wrap' },
        dataset: { role: 'job-result' },
      });
      const errorBox = el('div', {
        style: { flexBasis: '100%', fontSize: 'var(--fs-2)', color: 'var(--c-danger)' },
        attrs: { role: 'alert' },
        dataset: { role: 'job-error' },
      });
      errorBox.textContent = feedback.error;
      if (feedback.result != null) renderJobResult(resultBox, feedback.result);
      const sep = () => el('span', { text: '\u00b7', style: { color: 'var(--c-text-3)' } });

      const intervalHours = Number.isFinite(job.intervalMs) ? job.intervalMs / 3600000 : null;
      const intervalText = intervalHours == null ? EM
        : intervalHours >= 1 ? `every ${Math.round(intervalHours)}h` : `every ${Math.round(job.intervalMs / 60000)}m`;

      line.append(
        mono(job.name),
        sep(),
        el('span', { text: intervalText }),
        sep(),
        badge(job.running ? 'running' : 'idle', { tone: job.running ? 'warning' : 'neutral' }),
        sep(),
        el('span', { text: 'last ', style: { color: 'var(--c-text-2)' } }),
        relCell(job.lastRun),
        sep(),
        el('span', { text: 'next ', style: { color: 'var(--c-text-2)' } }),
        relCell(job.nextRun),
        runBtn,
        errorBox,
        resultBox,
      );

      runBtn.addEventListener('click', async () => {
        jobFeedback.set(job.name, { error: '', result: null });
        errorBox.textContent = '';
        resultBox.textContent = '';
        runBtn.textContent = 'Running\u2026';
        try {
          const res = await store.actions.system.runJob(job.name);
          const result = res && res.result != null ? res.result : res;
          jobFeedback.set(job.name, { error: '', result });
          renderJobResult(resultBox, result);
        } catch (err) {
          const message = err && err.message ? err.message : 'Job failed.';
          jobFeedback.set(job.name, { error: message, result: null });
          errorBox.textContent = message;
        } finally {
          runBtn.textContent = 'Run now';
          if (running) loadJobs();
        }
      });

      return line;
    }

    function renderJobResult(box, result) {
      if (result == null) { box.textContent = ''; return; }
      let text;
      try { text = JSON.stringify(result); } catch { text = String(result); }
      if (text == null) { box.textContent = ''; return; }
      if (!text.includes('\n') && text.length <= 160) {
        box.textContent = text;
        return;
      }
      const pre = el('pre', {
        text: JSON.stringify(result, null, 2),
        style: {
          margin: '0',
          fontFamily: 'var(--font-mono)',
          fontSize: 'var(--fs-1)',
          whiteSpace: 'pre-wrap',
          maxHeight: 'var(--sp-16)',
          overflow: 'auto',
        },
      });
      const det = disclosure('Result detail', null);
      det.body.appendChild(pre);
      box.replaceChildren(det.el);
    }

    function syncStorage() {
      const s = store.state;
      const key = 'storage';
      const view = s.views[key];
      const err = s.ui.errors[key];
      if (!changed('storage', JSON.stringify([err && err.message, s.ui.loaded[key] ? 1 : 0, s.ui.loading[key] ? 1 : 0, view]))) return;
      storageLine.replaceChildren();
      storageTable.update(Array.isArray(view && view.files) ? view.files : [], {
        loading: err ? false : s.ui.loading[key] ? 'refetch' : !s.ui.loaded[key] ? 'first' : false,
        error: err ? { message: err.message, retry: () => loadStorage() } : null,
      });
      if (!view) {
        if (!err) storageLine.appendChild(skeleton({ rows: 1 }));
        return;
      }
      storageLine.append(
        el('span', { text: `${fmtBytes(view.totalBytes)} across ${Array.isArray(view.files) ? view.files.length : 0} files` }),
      );
      if (view.alertRotationNear) {
        storageLine.appendChild(badge('alerts near rotation', { tone: 'warning' }));
        storageLine.appendChild(el('span', {
          text: `${fmtBytes(view.thresholds && view.thresholds.alertBytes)} of ${fmtBytes(view.thresholds && view.thresholds.alertMaxBytes)}`,
          style: { fontSize: 'var(--fs-1)', color: 'var(--c-text-2)' },
        }));
      }
    }

    function syncMetrics() {
      const s = store.state;
      const metric = s.metrics;
      const err = s.ui.errors.metrics;
      if (!changed('metrics', JSON.stringify([err && err.message, s.ui.loaded.metrics ? 1 : 0, s.ui.loading.metrics ? 1 : 0, metric]))) return;
      metricsLine.replaceChildren();
      metricsTable.update(Array.isArray(metric && metric.routes) ? metric.routes : [], {
        loading: err ? false : s.ui.loading.metrics ? 'refetch' : !s.ui.loaded.metrics && !metric ? 'first' : false,
        error: err ? { message: err.message, retry: () => store.actions.system.loadMetrics().catch(() => {}) } : null,
      });
      if (err) {
        metricsCaption.textContent = '';
        return;
      }
      if (!metric) {
        metricsLine.textContent = '';
        return;
      }
      metricsLine.append(
        el('span', { text: `Since ${absTime(metric.since) || EM}` }),
        el('span', { text: ' \u00b7 ', style: { color: 'var(--c-text-3)' } }),
        el('span', { text: `${metric.totals && Number.isFinite(metric.totals.requests) ? metric.totals.requests : 0} requests` }),
      );
      const limits = metric.rateLimits || {};
      metricsCaption.textContent = 'Percentiles are bucket upper bounds. '
        + `Rate limits: handoff ${limits.handoff ?? 0} \u00b7 marks ${limits.marks ?? 0} \u00b7 trucks guard alerts ${limits.trucksGuardAlerts ?? 0}`;
    }

    const loadHealth = () => store.actions.system.loadHealth().catch(() => {});
    const loadJobs = () => store.actions.system.loadJobs().catch(() => {});
    const loadStorage = () => store.actions.system.loadStorage().catch(() => {});

    resetBtn.addEventListener('click', async () => {
      const counts = {
        employees: store.state.config.employees.length,
        managers: store.state.config.managers.length,
        templates: store.state.config.templates.templates.length,
        buttons: store.state.config.buttons.length,
      };
      const ok = await createConfirm({
        title: 'Reset all config?',
        message: `Clears ${counts.employees} employees \u00b7 ${counts.managers} managers \u00b7 ${counts.templates} templates \u00b7 ${counts.buttons} buttons. `
          + 'Marks, tokens, logs and backups are not touched. This cannot be undone from here; the prior state is only in revisions and backups.',
        confirmLabel: 'Reset',
        destructive: true,
        requirePhrase: 'reset',
      });
      if (!ok) return;
      resetBtn.disabled = true;
      try {
        const res = await store.actions.config.reset();
        toast(res && res.message ? res.message : 'Config reset to empty.', { kind: 'success' });
        loadHealth();
      } catch (err) {
        toast(err && err.message ? err.message : 'Reset failed.', { kind: 'danger' });
      } finally {
        if (running) resetBtn.disabled = false;
      }
    });

    const unsubscribe = store.subscribe(() => {
      syncHealth();
      syncJobs();
      syncStorage();
      syncMetrics();
    });
    cleanups.push(unsubscribe);

    syncHealth();
    syncJobs();
    syncStorage();
    syncMetrics();

    loadHealth();
    loadJobs();
    loadStorage();
    // Metrics stay lazy: the disclosure triggers the first request.
    addTimer(() => loadHealth(), 15000);
    addTimer(() => loadJobs(), 10000);
    addTimer(() => loadStorage(), 30000);

    return {
      el: page,
      unmount() {
        running = false;
        timers.forEach((id) => { clearInterval(id); clearTimeout(id); });
        cleanups.forEach((fn) => { try { fn(); } catch { /* ignore */ } });
        storageTable.destroy();
        metricsTable.destroy();
      },
      onEvent(event) {
        if (!event) return;
        if (event.type === 'config.changed' || event.type === 'crawl.done') {
          loadHealth();
          loadJobs();
          if (event.type === 'config.changed') loadStorage();
        }
      },
    };
  },
};
