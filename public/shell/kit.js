import {
  el, badge, toggle, button, input, select, field, skeleton, emptyState, errorState,
  createTable, createDrawer, createModal, createConfirm, createFilterBar, toast,
} from '../primitives.js';


const FIRST = ['Ada', 'Bram', 'Cleo', 'Dara', 'Eli', 'Faye', 'Gus', 'Hana', 'Iris', 'Joss', 'Kai', 'Lena'];
const LAST = ['Vos', 'Prins', 'Dijk', 'Molen', 'Berg', 'Kort', 'Smit', 'Laar', 'Riet', 'Boer'];
const COMPANIES = ['Northline Transport', 'Van Dijk Logistics', 'Harbour Freight', 'Delta Haulage', 'Meridian Cartage'];

const people = Array.from({ length: 40 }, (_, i) => {
  const n = i + 1;
  const name = `${FIRST[i % FIRST.length]} ${LAST[i % LAST.length]}`;
  return {
    id: `emp-${n}`,
    name,
    operatorId: `OP-${String(1000 + n)}`,
    internalId: `INT-${String(7000 + n * 3)}`,
    email: n % 7 === 0 ? null : `op${n}@eld-tools.test`,
    marks: n % 5 === 0 ? 0 : n * 13,
    company: COMPANIES[i % COMPANIES.length],
    note: i === 3
      ? 'Long note used to prove truncation behaviour: this value is deliberately much longer than the column and must ellipsize with the full text available in its title attribute.'
      : 'Field operator',
    status: n % 9 === 0 ? 'warning' : n % 4 === 0 ? 'neutral' : 'success',
    updated: Date.now() - n * 3600 * 1000,
    enabled: n % 3 !== 0,
  };
});

const columns = [
  { key: 'name', label: 'Name', width: 220, sortable: true, kind: 'text', minWidth: 140 },
  { key: 'operatorId', label: 'Op ID', width: 120, kind: 'mono', sortable: true, minWidth: 96 },
  { key: 'internalId', label: 'Internal ID', width: 120, kind: 'mono', sortable: true, hideBelow: 1024, minWidth: 96 },
  {
    key: 'email', label: 'Email', width: 240, kind: 'link', sortable: true, minWidth: 180, hideBelow: 768,
    href: (row) => (row.email ? `mailto:${row.email}` : null),
    emptyTitle: 'No email linked',
  },
  { key: 'company', label: 'Company', width: 180, kind: 'text', minWidth: 120, hideBelow: 1024 },
  { key: 'note', label: 'Note', width: 260, kind: 'text', minWidth: 140, hideBelow: 1024 },
  { key: 'marks', label: 'Marks', width: 80, align: 'right', kind: 'text', format: 'count', sortable: true, minWidth: 64 },
  { key: 'status', label: 'Status', width: 100, kind: 'badge', minWidth: 80 },
  { key: 'updated', label: 'Updated', width: 120, kind: 'mono', format: 'relative', sortable: true, minWidth: 100 },
];

const rowActions = [
  { label: 'Open', onClick: (row) => openPerson(row) },
  { label: 'Edit', onClick: (row) => toast(`Editing ${row.name} (demo).`) },
  { label: 'Copy email', onClick: (row) => toast(row.email ? `Copied ${row.email}.` : 'No email linked.') },
  { label: 'Delete', danger: true, onClick: (row) => removePerson(row) },
];

function expandContent(row) {
  return el('div', { class: 'kit-stack-gap' },
    el('div', { class: 'kit-inline' },
      el('strong', { text: 'Expanded row: ' }),
      el('span', { class: 'mono', text: row.id }),
    ),
    el('div', { class: 'kit-note' }, `Company: ${row.company} \u00b7 Note: ${row.note}`),
  );
}

let selectionStatus = null;
let currentRows = people.slice();

const fullTable = createTable({
  columns,
  rows: currentRows,
  getRowKey: 'id',
  rowKey: 'id',
  selectable: true,
  caption: 'Employees directory',
  expandedRow: expandContent,
  rowActions,
  onRowClick: (row) => openPerson(row),
  bulkActions: [
    { label: 'Link emails', onClick: (ids) => toast(`${ids.length} rows selected for linking (demo).`) },
    { label: 'Delete', variant: 'danger', onClick: (ids) => confirmDelete(ids.length) },
  ],
  onSelectionChange: (ids) => {
    if (selectionStatus) selectionStatus.textContent = `${ids.length} of ${people.length} selected`;
  },
  emptyState: { title: 'No employees yet.', hint: 'Add an employee or import an export from the extension.' },
});

const selectionLine = el('div', { class: 'kit-status', text: '0 of 40 selected' });
selectionStatus = selectionLine;
const fullHost = document.getElementById('kit-table-full');
fullHost.append(fullTable.el, selectionLine);

document.getElementById('kit-table-selected').appendChild(
  createTable({
    columns: columns.slice(0, 5),
    rows: people.slice(0, 3),
    getRowKey: 'id',
    selectable: true,
    selectedIds: ['emp-1', 'emp-2'],
    caption: 'Partial selection demo',
    emptyState: { title: 'No employees.', hint: 'Nothing selected.' },
  }).el,
);

document.getElementById('kit-table-sorted').appendChild(
  createTable({
    columns: columns.slice(0, 6),
    rows: people.slice(0, 8),
    getRowKey: 'id',
    sort: { key: 'marks', dir: 'desc' },
    caption: 'Employees sorted by marks',
    emptyState: { title: 'No employees.', hint: 'Nothing to show.' },
  }).el,
);

document.getElementById('kit-table-loading').appendChild(
  createTable({
    columns: columns.slice(0, 5),
    rows: [],
    getRowKey: 'id',
    loading: 'first',
    caption: 'Loading employees',
    emptyState: { title: 'No employees.', hint: 'Nothing to show.' },
  }).el,
);

document.getElementById('kit-table-empty').appendChild(
  createTable({
    columns: columns.slice(0, 5),
    rows: [],
    getRowKey: 'id',
    caption: 'Empty employees',
    emptyState: {
      title: 'No employees match these filters.',
      hint: 'Clear the filters to see all 40 employees.',
      action: { label: 'Clear filters', onClick: () => toast('Filters cleared (demo).') },
    },
  }).el,
);

document.getElementById('kit-table-error').appendChild(
  createTable({
    columns: columns.slice(0, 5),
    rows: [],
    getRowKey: 'id',
    caption: 'Employee load failure',
    error: { message: 'Couldn\u2019t load employees. Request failed with status 500: upstream timed out.', retry: () => toast('Retry pressed (demo).') },
    emptyState: { title: 'No employees.', hint: 'Nothing to show.' },
  }).el,
);

function removePerson(row) {
  currentRows = currentRows.filter((p) => p.id !== row.id);
  fullTable.update(currentRows);
  toast(`Removed ${row.name} (demo).`, { kind: 'success' });
}


const drawer = createDrawer({
  title: 'Ada Vos',
  subtitle: 'ada.vos@eld-tools.test',
  tabs: [
    {
      id: 'overview',
      label: 'Overview',
      render: () => el('div', { class: 'kit-stack' },
        field({ label: 'Name', input: input({ value: 'Ada Vos' }) }),
        field({ label: 'Operator ID', input: input({ value: 'OP-1001', mono: true }) }),
        field({ label: 'Email', input: input({ value: 'ada.vos@eld-tools.test', mono: true }), hint: 'Used to join marks and tokens.' }),
      ),
    },
    {
      id: 'activity',
      label: 'Activity',
      render: () => el('div', null,
        el('p', { class: 'kit-note', text: 'No activity yet. Actions taken on this record will be listed here.' }),
        el('p', { class: 'kit-meta', text: 'session:8f2c1a4e \u00b7 rev 42' }),
      ),
    },
  ],
  footer: {
    note: 'Demo drawer',
    secondary: { label: 'Cancel', onClick: () => drawer.close() },
    primary: { label: 'Save', onClick: () => toast('Saved (demo).', { kind: 'success' }) },
  },
  shouldClose: () => true,
});

document.getElementById('kit-drawer-open').addEventListener('click', (event) => {
  drawer.open('overview');
});

function openPerson(row) {
  drawer.setTitle(row.name);
  drawer.setSubtitle(row.email || 'No email linked');
  drawer.open('overview');
}


document.getElementById('kit-modal-form').addEventListener('click', () => {
  const name = input({ value: '', placeholder: 'Full name' });
  const email = input({ type: 'email', value: '', placeholder: 'name@company.test' });
  const modal = createModal({
    title: 'Edit employee',
    description: 'Changes are written to the employee record.',
    body: el('div', { class: 'kit-stack' },
      field({ label: 'Name', input: name, required: true }),
      field({ label: 'Email', input: email, hint: 'Leave empty if this employee has no email.' }),
    ),
    actions: [
      { label: 'Cancel', variant: 'secondary', onClick: () => modal.close() },
      { label: 'Save', variant: 'primary', onClick: () => { modal.close(); toast('Employee saved (demo).', { kind: 'success' }); } },
    ],
    initialFocus: name,
    confirmOnEnter: true,
  });
  modal.open();
});

document.getElementById('kit-modal-confirm').addEventListener('click', async () => {
  const ok = await createConfirm({
    title: 'Delete employee Ada Vos?',
    message: 'This removes the employee and their marks link. This cannot be undone.',
    confirmLabel: 'Delete',
    destructive: true,
  });
  toast(ok ? 'Employee deleted (demo).' : 'Delete cancelled.', { kind: ok ? 'danger' : 'neutral' });
});

document.getElementById('kit-modal-phrase').addEventListener('click', async () => {
  const ok = await createConfirm({
    title: 'Delete 3 employees?',
    message: 'Type delete to confirm. This cannot be undone.',
    confirmLabel: 'Delete',
    destructive: true,
    requirePhrase: 'delete',
  });
  toast(ok ? '3 employees deleted (demo).' : 'Cancelled.', { kind: ok ? 'danger' : 'neutral' });
});

function confirmDelete(count) {
  createConfirm({
    title: `Delete ${count} employee${count === 1 ? '' : 's'}?`,
    message: 'This cannot be undone.',
    confirmLabel: 'Delete',
    destructive: true,
    requirePhrase: 'delete',
  }).then((ok) => {
    if (ok) toast(`${count} employees deleted (demo).`, { kind: 'danger' });
  });
}


let filterCount = { shown: people.length, total: people.length, label: `40 of 40 employees` };

const filterHost = document.getElementById('kit-filterbar-host');
const filterStatus = document.getElementById('kit-filterbar-status');

const filterBar = createFilterBar({
  search: { value: '', placeholder: 'Search name, op ID, email', label: 'Search employees' },
  filters: [
    {
      id: 'status',
      type: 'select',
      label: 'Status',
      options: [
        { value: '', label: 'All statuses' },
        { value: 'success', label: 'Active' },
        { value: 'warning', label: 'Needs review' },
        { value: 'neutral', label: 'Inactive' },
      ],
    },
    { id: 'alarms', type: 'checkbox', label: 'Alarms only' },
    { id: 'orphans', type: 'checkbox', label: 'Orphans only' },
    { id: 'range', type: 'daterange', label: 'Updated' },
  ],
  count: filterCount,
  actions: [
    { label: 'Export', variant: 'ghost', onClick: () => toast('Export started (demo).') },
    { label: 'Import', variant: 'secondary', onClick: () => toast('Import modal would open here (demo).') },
    { label: 'New employee', variant: 'primary', onClick: () => toast('New employee form would open here (demo).') },
  ],
  onChange: (state) => {
    filterStatus.textContent = `search=${JSON.stringify(state.search)} filters=${JSON.stringify(state.filters)}`;
  },
  onReset: () => {
    filterStatus.textContent = 'Filters cleared.';
  },
});
filterHost.appendChild(filterBar.el);


document.getElementById('kit-toast-neutral').addEventListener('click', () => toast('Backup list refreshed.'));
document.getElementById('kit-toast-success').addEventListener('click', () => toast('Linked 3 employees.', { kind: 'success' }));
document.getElementById('kit-toast-danger').addEventListener('click', () => toast('Could not reach Rtelogs.', { kind: 'danger' }));
document.getElementById('kit-toast-undo').addEventListener('click', () => toast('Preferred token set for ops@eld-tools.test.', {
  kind: 'success',
  undo: () => toast('Reverted to the previous preference (demo).', { kind: 'success' }),
}));


const badgesHost = document.getElementById('kit-badges-host');
for (const [tone, label] of [['neutral', 'neutral'], ['success', 'ok'], ['warning', 'stale'], ['danger', 'failed']]) {
  badgesHost.appendChild(badge(label, { tone }));
}

const togglesHost = document.getElementById('kit-toggles-host');
const toggleOn = toggle({ checked: true, label: 'Enabled', onChange: (v) => toast(`Toggle now ${v ? 'on' : 'off'} (demo).`) });
const toggleOff = toggle({ checked: false, label: 'Enabled', onChange: (v) => toast(`Toggle now ${v ? 'on' : 'off'} (demo).`) });
const toggleDisabled = toggle({ checked: true, label: 'Enabled', disabled: true, title: 'Saving in progress' });
togglesHost.append(toggleOn, toggleOff, toggleDisabled);


const fieldsHost = document.getElementById('kit-fields-host');
fieldsHost.append(
  field({
    label: 'Employee name',
    input: input({ value: 'Ada Vos', placeholder: 'Full name' }),
    hint: 'Shown in the directory and on exports.',
  }),
  field({
    label: 'Operator ID',
    input: input({ value: 'OP-1001', mono: true }),
  }),
  field({
    label: 'Email',
    input: input({ value: 'not-an-email', mono: true }),
    error: 'PUT /api/employees/by-id/OP-1001 failed (409): Employee "OP-1001" already has email "other.operator@example.com" in the current export; remove the duplicate before saving.',
    required: true,
  }),
  field({
    label: 'Note',
    input: input({ type: 'textarea', value: 'Textarea control rendered through the same field wrapper.', placeholder: 'Optional note' }),
    hint: 'Max 500 characters.',
  }),
  field({
    label: 'Status',
    input: select({
      options: [
        { value: 'success', label: 'Active' },
        { value: 'warning', label: 'Needs review' },
      ],
      value: 'success',
    }),
  }),
  field({
    label: 'Token',
    input: input({ value: 'Masked', mono: true, disabled: true }),
    hint: 'Disabled field with a title explaining why.',
  }),
);


document.getElementById('kit-skeleton-host').appendChild(skeleton({ rows: 6 }));
document.getElementById('kit-empty-host').appendChild(emptyState({
  title: 'No tokens registered yet.',
  hint: 'The extension registers one on its first handoff.',
}));
document.getElementById('kit-error-host').appendChild(errorState({
  message: 'Couldn\u2019t load tokens. GET /api/registry/list failed: 500 internal error.',
  retry: () => toast('Retry pressed (demo).'),
}));


const viewportsHost = document.getElementById('kit-viewports-host');
for (const w of [1440, 1024, 768, 390]) {
  const frame = el('div', { class: 'kit-frame', dataset: { w: String(w) } });
  frame.appendChild(el('div', { class: 'kit-frame-label', text: `${w}px` }));
  const inner = el('div', { class: 'kit-frame-inner' });
  inner.append(
    el('div', { class: 'kit-mini-toolbar' },
      el('input', { class: 'kit-mini-search', type: 'search', placeholder: 'Search', attrs: { 'aria-label': 'Demo search' } }),
      el('button', { class: 'ui-btn ui-btn--secondary', type: 'button', text: 'Alarms only' }),
      el('button', { class: 'ui-btn ui-btn--primary', type: 'button', text: 'New employee' }),
    ),
    el('table', { class: 'kit-mini-table' },
      el('thead', null,
        el('tr', null,
          el('th', { text: 'Name' }),
          el('th', { text: 'Op ID' }),
          el('th', { class: 'kit-mini-wide', text: 'Company' }),
          el('th', { text: 'Marks', style: { width: 'calc(var(--sp-16))' } }),
          el('th', { text: 'Updated' }),
        ),
      ),
      el('tbody', null,
        ...people.slice(0, 6).map((p) => el('tr', null,
          el('td', { text: p.name }),
          el('td', { class: 'mono', text: p.operatorId }),
          el('td', { class: 'kit-mini-wide', text: p.company }),
          el('td', { class: 'r', text: String(p.marks) }),
          el('td', { class: 'mono', text: '2h ago' }),
        )),
      ),
    ),
    el('div', { class: 'kit-status', text: 'Content wraps and wide columns drop; nothing clips.' }),
  );
  frame.appendChild(inner);
  viewportsHost.appendChild(frame);
}
