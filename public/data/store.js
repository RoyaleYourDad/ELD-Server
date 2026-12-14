/**
 * The single normalized store for the admin console.
 *
 * Every piece of server data the console renders lives in `store.state`.
 * Pages subscribe, call actions, and never touch the network directly.
 */
import { api } from './client.js';
import { ApiError, isApiError } from './errors.js';

/* ------------------------------------------------------------ small utils */

const clone = (value) => {
  if (value === undefined) return value;
  if (typeof globalThis.structuredClone === 'function') {
    try {
      return globalThis.structuredClone(value);
    } catch {
      /* fall through */
    }
  }
  try {
    return JSON.parse(JSON.stringify(value));
  } catch {
    return value;
  }
};

const emptyTemplates = () => ({
  templates: [],
  dropdownButtons: [],
  mainCopyTemplateId: null,
  engine: {},
  timezone: {},
  warning: { enabled: false, text: '' },
});

const initial = () => ({
  auth: { hasPassword: null, lockout: null, verified: false, status: null, loading: false },
  config: {
    employees: [],
    managers: [],
    templates: emptyTemplates(),
    buttons: [],
    revision: null,
    updatedAt: null,
  },
  marks: { rows: [], totals: null, lastPrune: null },
  registry: { tokens: [], preferredEmail: null },
  crawler: { status: null, progress: null, history: [], index: null, indexMeta: null },
  alerts: { rows: [], total: 0, offset: 0, count: 0, stats: null },
  audit: { entries: [], total: 0, offset: 0, count: 0 },
  sessions: { items: [], max: 0 },
  devices: { items: [] },
  enrollPending: { items: [] },
  backups: { items: [], max: 0, tokensExcluded: null },
  metrics: null,
  jobs: [],
  health: null,
  views: {},
  ui: {
    loading: {},
    loaded: {},
    errors: {},
    connection: 'offline',
    connected: false,
    selection: {},
    toasts: [],
  },
});

let state = initial();
const listeners = new Set();
let toastSeq = 0;
const undoTimers = new Map();
const undoEntries = new Map();
const debounceTimers = new Map();
let eventHandle = null;

function notify() {
  for (const fn of Array.from(listeners)) {
    try {
      fn(state);
    } catch {
      /* a broken subscriber must not break the store */
    }
  }
}

function commit(patch) {
  state = { ...state, ...patch };
  notify();
}

/* --------------------------------------------------------- path accessors */

function getPath(obj, path) {
  return path.split('.').reduce((acc, key) => (acc == null ? acc : acc[key]), obj);
}

function setPath(obj, path, value) {
  const parts = path.split('.');
  const next = { ...obj };
  let cursor = next;
  for (let i = 0; i < parts.length - 1; i += 1) {
    cursor[parts[i]] = { ...(cursor[parts[i]] || {}) };
    cursor = cursor[parts[i]];
  }
  cursor[parts[parts.length - 1]] = value;
  return next;
}

/* ------------------------------------------------------------- resources */

function viewKey(name, params) {
  if (!params) return name;
  const clean = Object.keys(params)
    .sort()
    .filter((k) => params[k] !== undefined && params[k] !== null && params[k] !== '')
    .reduce((acc, k) => {
      acc[k] = params[k];
      return acc;
    }, {});
  return Object.keys(clean).length ? `${name}:${JSON.stringify(clean)}` : name;
}

const RESOURCES = {
  auth: {
    fetchFn: () => api.auth.status(),
    apply: (s, d) => ({
      auth: { ...s.auth, hasPassword: d.hasPassword === true, lockout: d.lockout || null, status: d },
    }),
  },
  config: {
    fetchFn: () => api.meta.config(),
    apply: (s, d) => {
      const tpl = d.templates || emptyTemplates();
      return {
        config: {
          employees: Array.isArray(d.employees) ? d.employees : [],
          managers: Array.isArray(d.managers) ? d.managers : [],
          templates: tpl,
          buttons: Array.isArray(tpl.dropdownButtons) ? tpl.dropdownButtons : [],
          revision: d.revision ?? s.config.revision,
          updatedAt: d.updatedAt ?? null,
        },
      };
    },
  },
  employees: {
    fetchFn: () => api.employees.list(),
    apply: (s, d) => ({
      config: { ...s.config, employees: Array.isArray(d.employees) ? d.employees : [] },
    }),
  },
  managers: {
    fetchFn: () => api.managers.list(),
    apply: (s, d) => ({
      config: { ...s.config, managers: Array.isArray(d.managers) ? d.managers : [] },
    }),
  },
  templates: {
    fetchFn: () => api.templates.list(),
    apply: (s, d) => {
      const tpl = d.templates || emptyTemplates();
      return {
        config: {
          ...s.config,
          templates: tpl,
          buttons: Array.isArray(tpl.dropdownButtons) ? tpl.dropdownButtons : s.config.buttons,
          revision: d.revision ?? s.config.revision,
        },
      };
    },
  },
  buttons: {
    fetchFn: () => api.buttons.list(),
    apply: (s, d) => ({
      config: {
        ...s.config,
        buttons: Array.isArray(d.dropdownButtons) ? d.dropdownButtons : [],
        revision: d.revision ?? s.config.revision,
      },
    }),
  },
  marks: {
    fetchFn: () => api.marks.status(),
    apply: (s, d) => ({
      marks: {
        rows: Array.isArray(d.rows) ? d.rows : [],
        totals: d.totals || null,
        lastPrune: d.lastPrune || null,
      },
    }),
  },
  registry: {
    fetchFn: () => api.registry.list(),
    apply: (s, d) => ({
      registry: {
        tokens: Array.isArray(d.tokens) ? d.tokens : [],
        preferredEmail: d.preferredEmail ?? null,
      },
    }),
  },
  crawlerStatus: {
    fetchFn: () => api.crawler.status(),
    apply: (s, d) => ({
      crawler: {
        ...s.crawler,
        status: d,
        progress: d.progress || s.crawler.progress,
      },
    }),
  },
  crawlerHistory: {
    fetchFn: () => api.crawler.history(),
    apply: (s, d) => ({
      crawler: { ...s.crawler, history: Array.isArray(d.entries) ? d.entries : [] },
    }),
  },
  crawlerProgress: {
    fetchFn: () => api.crawler.progress(),
    apply: (s, d) => ({ crawler: { ...s.crawler, progress: d } }),
  },
  driversIndex: {
    fetchFn: () => api.crawler.driversIndex(),
    apply: (s, d) => ({
      crawler: {
        ...s.crawler,
        index: d.index || null,
        indexMeta: d.meta || null,
      },
    }),
  },
  alerts: {
    fetchFn: (params = {}) => api.guard.listAlerts(params.limit, params.offset),
    apply: (s, d) => ({
      alerts: {
        ...s.alerts,
        rows: Array.isArray(d.alerts) ? d.alerts : [],
        total: Number.isFinite(d.total) ? d.total : 0,
        offset: Number.isFinite(d.offset) ? d.offset : 0,
        count: Number.isFinite(d.count) ? d.count : 0,
      },
    }),
  },
  alertStats: {
    fetchFn: () => api.guard.stats(),
    apply: (s, d) => ({ alerts: { ...s.alerts, stats: d } }),
  },
  audit: {
    fetchFn: (params = {}) => api.audit.list(params),
    apply: (s, d) => ({
      audit: {
        entries: Array.isArray(d.entries) ? d.entries : [],
        total: Number.isFinite(d.total) ? d.total : 0,
        offset: Number.isFinite(d.offset) ? d.offset : 0,
        count: Number.isFinite(d.count) ? d.count : 0,
      },
    }),
  },
  sessions: {
    fetchFn: () => api.auth.listSessions(),
    apply: (s, d) => ({
      sessions: {
        items: Array.isArray(d.sessions) ? d.sessions : [],
        max: Number.isFinite(d.max) ? d.max : 0,
      },
    }),
  },
  backups: {
    fetchFn: () => api.ops.backups(),
    apply: (s, d) => ({
      backups: {
        items: Array.isArray(d.backups) ? d.backups : [],
        max: Number.isFinite(d.max) ? d.max : 0,
        tokensExcluded: d.tokensExcluded === true,
      },
    }),
  },
  devices: {
    fetchFn: () => api.devices.list(),
    apply: (s, d) => ({
      devices: {
        items: Array.isArray(d) ? d : Array.isArray(d && d.devices) ? d.devices : [],
      },
    }),
  },
  enrollPending: {
    fetchFn: () => api.devices.pending(),
    apply: (s, d) => ({
      enrollPending: {
        items: Array.isArray(d) ? d : Array.isArray(d && d.requests) ? d.requests : [],
      },
    }),
  },
  metrics: {
    fetchFn: () => api.ops.metrics(),
    apply: (s, d) => ({ metrics: d }),
  },
  jobs: {
    fetchFn: () => api.ops.jobs(),
    apply: (s, d) => ({ jobs: Array.isArray(d.jobs) ? d.jobs : [] }),
  },
  health: {
    fetchFn: () => api.meta.health(),
    apply: (s, d) => ({
      health: d,
      config: Number.isFinite(d.revision)
        ? { ...s.config, revision: d.revision, updatedAt: d.updatedAt ?? s.config.updatedAt }
        : s.config,
    }),
  },
  /* ----- parameterized, stored under state.views[key] ----- */
  search: {
    view: true,
    fetchFn: (params = {}) => api.ops.search(params.q, params.limit),
  },
  personOverview: {
    view: true,
    fetchFn: (params = {}) => api.ops.personOverview(params.email),
  },
  marksHistory: {
    view: true,
    fetchFn: (params = {}) => api.marks.history(params.email),
  },
  marksDetail: {
    view: true,
    fetchFn: (params = {}) => api.marks.detail(params.email),
  },
  marksBucket: {
    view: true,
    fetchFn: (params = {}) => api.marks.bucket(params.email),
  },
  marksFile: {
    view: true,
    fetchFn: (params = {}) => api.marks.file(params.email),
  },
  marksAlarms: {
    view: true,
    fetchFn: (params = {}) => api.marks.alarms(params.limit),
  },
  marksJoinReport: {
    view: true,
    fetchFn: () => api.marks.joinReport(),
  },
  configHistory: {
    view: true,
    fetchFn: (params = {}) => api.configHistory.list(params.limit),
  },
  configSnapshot: {
    view: true,
    fetchFn: (params = {}) => api.configHistory.snapshot(params.revision),
  },
  backupBundle: {
    view: true,
    fetchFn: (params = {}) => api.ops.backup(params.name),
  },
  storage: {
    view: true,
    fetchFn: () => api.ops.storage(),
  },
};

function normalizeThrown(err) {
  if (isApiError(err)) return err;
  return new ApiError(err && err.message ? err.message : 'Request failed.', {
    kind: 'error',
    body: null,
    cause: err,
  });
}

function recordFailure(key, err) {
  const error = normalizeThrown(err);
  commit({
    ui: {
      ...state.ui,
      loading: { ...state.ui.loading, [key]: false },
      errors: { ...state.ui.errors, [key]: error },
      connection: error.kind === 'offline' ? 'offline' : state.ui.connection,
      connected: error.kind === 'offline' ? false : state.ui.connected,
    },
  });
  return error;
}

/**
 * Load one resource into the store. Never fabricates data and never clears
 * existing rows on failure.
 */
async function load(name, params, options = {}) {
  const resource = RESOURCES[name];
  if (!resource) throw new Error(`Unknown store resource: ${name}`);

  const key = resource.view ? viewKey(name, params) : name;
  const target = resource.view ? 'views' : name;

  commit({
    ui: {
      ...state.ui,
      loading: { ...state.ui.loading, [key]: true },
      errors: { ...state.ui.errors, [key]: null },
    },
  });

  try {
    const data = await resource.fetchFn(params || {}, options);
    if (data && data.notModified) {
      commit({
        ui: { ...state.ui, loading: { ...state.ui.loading, [key]: false } },
      });
      return getPath(state, target === 'views' ? `views.${key}` : key);
    }

    let next;
    if (resource.view) {
      next = {
        views: { ...state.views, [key]: data },
        ui: {
          ...state.ui,
          loading: { ...state.ui.loading, [key]: false },
          loaded: { ...state.ui.loaded, [key]: true },
        },
      };
    } else {
      const patch = resource.apply(state, data);
      next = {
        ...patch,
        ui: {
          ...state.ui,
          loading: { ...state.ui.loading, [key]: false },
          loaded: { ...state.ui.loaded, [key]: true },
        },
      };
    }
    // Any response carrying a revision keeps the shared revision in sync.
    if (data && Number.isFinite(data.revision)) {
      next.config = { ...(next.config || state.config), revision: data.revision };
      if (data.updatedAt !== undefined && next.config.updatedAt === undefined) {
        next.config.updatedAt = data.updatedAt;
      }
    }
    if (next.config && !next.config.updatedAt && state.config.updatedAt) {
      next.config.updatedAt = state.config.updatedAt;
    }
    commit(next);
    return data;
  } catch (err) {
    throw recordFailure(key, err);
  }
}

/* ------------------------------------------------------------ optimistic */

/**
 * Apply an optimistic change, await the request, then reconcile.
 *
 * @param {object} spec
 * @param {string} spec.key store path, e.g. 'config.buttons'
 * @param {Function|unknown} spec.optimistic `(current) => next` or a value
 * @param {Function|unknown} spec.request `() => Promise` or a promise
 * @param {Function} [spec.reconcile] `(current, result, previous) => next`
 * @param {Function} [spec.rollback] `(previous, error) => restoredValue`
 * @param {Function} [spec.onError] called with the normalized ApiError
 * @returns {Promise<any>}
 */
async function mutate(spec) {
  const { key, optimistic, request: req, reconcile, rollback, onError } = spec;
  if (!key) throw new Error('mutate requires a key');

  const previous = clone(getPath(state, key));
  const optimisticValue = typeof optimistic === 'function' ? optimistic(previous) : optimistic;

  if (optimisticValue !== undefined) {
    state = setPath(state, key, optimisticValue);
    notify();
  }

  try {
    const result = typeof req === 'function' ? await req() : await req;

    if (result && result.notModified) return result;

    let nextValue;
    if (typeof reconcile === 'function') {
      nextValue = reconcile(getPath(state, key), result, previous);
    }

    const patch = {};
    if (nextValue !== undefined) {
      state = setPath(state, key, nextValue);
      patch.applied = true;
    }
    if (result && Number.isFinite(result.revision)) {
      state = setPath(state, 'config.revision', result.revision);
      patch.applied = true;
    }
    if (result && result.updatedAt && state.config) {
      state = setPath(state, 'config.updatedAt', result.updatedAt);
      patch.applied = true;
    }
    if (patch.applied) notify();
    return result;
  } catch (err) {
    const error = normalizeThrown(err);
    let restored = previous;
    if (typeof rollback === 'function') {
      try {
        const custom = rollback(previous, error);
        if (custom !== undefined) restored = custom;
      } catch {
        restored = previous;
      }
    }
    state = setPath(state, key, restored);
    commit({
      ui: {
        ...state.ui,
        connection: error.kind === 'offline' ? 'offline' : state.ui.connection,
        connected: error.kind === 'offline' ? false : state.ui.connected,
      },
    });
    if (typeof onError === 'function') {
      try {
        onError(error);
      } catch {
        /* ignore handler failures */
      }
    }
    throw error;
  }
}

/* ------------------------------------------------------------------- undo */

const UNDO_TTL = 7000;

/**
 * Register a compensating action for a completed destructive write.
 * `restore` must genuinely re-apply the previous state and be idempotent.
 *
 * @param {{ id?:string, label:string, restore:() => Promise<any>|any, ttl?:number }} spec
 * @returns {{ id:string, label:string, run:() => Promise<boolean> }}
 */
function registerUndo(spec) {
  if (!spec || typeof spec.restore !== 'function') {
    throw new Error('registerUndo requires a restore function');
  }
  const id = spec.id || `undo_${++toastSeq}`;
  const ttl = Number.isFinite(spec.ttl) ? spec.ttl : UNDO_TTL;

  if (undoTimers.has(id)) clearTimeout(undoTimers.get(id));
  if (undoEntries.has(id)) {
    undoTimers.delete(id);
    undoEntries.delete(id);
  }

  const entry = { id, label: spec.label || 'Undo', restore: spec.restore, ttl };
  undoEntries.set(id, entry);
  const timer = setTimeout(() => {
    undoTimers.delete(id);
    undoEntries.delete(id);
  }, ttl);
  undoTimers.set(id, timer);

  return {
    id,
    label: entry.label,
    run: () => runUndo(id),
  };
}

/** Run an undo entry once. Safe to call twice; returns false when expired. */
async function runUndo(id) {
  const entry = undoEntries.get(id);
  if (!entry) return false;
  undoEntries.delete(id);
  const timer = undoTimers.get(id);
  if (timer) {
    clearTimeout(timer);
    undoTimers.delete(id);
  }
  await entry.restore();
  return true;
}

function listUndo() {
  return Array.from(undoEntries.values()).map(({ id, label, ttl }) => ({ id, label, ttl }));
}

/* -------------------------------------------------------------- selection */

function selectionSet(table) {
  return state.ui.selection[table] || new Set();
}

function getSelection(table) {
  return Array.from(selectionSet(table));
}

function isSelected(table, id) {
  return selectionSet(table).has(id);
}

function toggleSelection(table, id) {
  const next = new Set(selectionSet(table));
  if (next.has(id)) next.delete(id);
  else next.add(id);
  commit({ ui: { ...state.ui, selection: { ...state.ui.selection, [table]: next } } });
  return Array.from(next);
}

function setSelection(table, ids) {
  const next = new Set(Array.isArray(ids) ? ids : []);
  commit({ ui: { ...state.ui, selection: { ...state.ui.selection, [table]: next } } });
  return Array.from(next);
}

function clearSelection(table) {
  return setSelection(table, []);
}

/* ------------------------------------------------------------ persistence */

const TABLE_KEY_PREFIX = 'ui.table.';

/** Persist only view state. Never server data, never tokens. */
function saveTableState(page, { segment, search, filters, sort } = {}) {
  const value = {};
  if (segment !== undefined) value.segment = segment;
  if (search !== undefined) value.search = search;
  if (filters !== undefined) value.filters = filters;
  if (sort !== undefined) value.sort = sort;
  try {
    if (!globalThis.localStorage) return false;
    globalThis.localStorage.setItem(TABLE_KEY_PREFIX + page, JSON.stringify(value));
    return true;
  } catch {
    return false;
  }
}

function loadTableState(page) {
  try {
    if (!globalThis.localStorage) return null;
    const raw = globalThis.localStorage.getItem(TABLE_KEY_PREFIX + page);
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === 'object' ? parsed : null;
  } catch {
    return null;
  }
}

/* ------------------------------------------------------------- connection */

function setConnected(connected, kind) {
  const nextKind = kind || (connected ? 'live' : 'offline');
  if (state.ui.connected === Boolean(connected) && state.ui.connection === nextKind) return;
  commit({
    ui: { ...state.ui, connected: Boolean(connected), connection: nextKind },
  });
}

/* ----------------------------------------------------------------- toasts */

function pushToast(toast) {
  if (!toast || !toast.message) return null;
  const entry = {
    id: toast.id || `toast_${++toastSeq}`,
    kind: toast.kind || 'neutral',
    message: toast.message,
    undoId: toast.undoId || null,
  };
  commit({ ui: { ...state.ui, toasts: [...state.ui.toasts, entry] } });
  return entry.id;
}

function dismissToast(id) {
  const toasts = state.ui.toasts.filter((t) => t.id !== id);
  if (toasts.length !== state.ui.toasts.length) {
    commit({ ui: { ...state.ui, toasts } });
  }
}

/* ----------------------------------------------------------------- events */

function scheduleRefresh(name, params, delay = 250) {
  const key = `${name}:${params ? JSON.stringify(params) : ''}`;
  const existing = debounceTimers.get(key);
  if (existing) clearTimeout(existing);
  const timer = setTimeout(() => {
    debounceTimers.delete(key);
    load(name, params).catch(() => {});
  }, delay);
  debounceTimers.set(key, timer);
}

function applyEvent({ type, data }) {
  switch (type) {
    case 'hello':
      setConnected(true, 'live');
      break;
    case 'config.changed':
      if (data && Number.isFinite(data.revision)) {
        state = setPath(state, 'config.revision', data.revision);
        notify();
      }
      scheduleRefresh('config');
      scheduleRefresh('health');
      break;
    case 'admin.login':
    case 'admin.lockout':
      scheduleRefresh('sessions');
      scheduleRefresh('auth');
      break;
    case 'registry.handoff':
    case 'registry.stale':
      scheduleRefresh('registry');
      scheduleRefresh('crawlerStatus');
      break;
    case 'marks.pushed':
      scheduleRefresh('marks');
      break;
    case 'guard.alert':
      scheduleRefresh('alerts');
      scheduleRefresh('alertStats');
      break;
    case 'crawl.progress':
      commit({ crawler: { ...state.crawler, progress: data } });
      break;
    case 'crawl.done':
      scheduleRefresh('crawlerStatus');
      scheduleRefresh('crawlerHistory');
      scheduleRefresh('health');
      break;
    default:
      break;
  }
}

/**
 * Open the SSE stream and wire it to the store. Idempotent: calling twice
 * replaces the previous source instead of leaking a connection.
 */
function attachEvents(handlers = {}) {
  if (eventHandle) {
    eventHandle.close();
    eventHandle = null;
  }
  eventHandle = api.subscribeEvents({
    onOpen: () => setConnected(true, 'live'),
    onError: () => setConnected(false, 'offline'),
    onReconnect: () => setConnected(true, 'live'),
    onEvent: (evt) => {
      applyEvent(evt);
      if (typeof handlers.onEvent === 'function') handlers.onEvent(evt);
    },
  });
  return () => {
    if (eventHandle) eventHandle.close();
    eventHandle = null;
    setConnected(false, 'offline');
  };
}

/* ---------------------------------------------------------------- actions */

const actions = {
  auth: {
    loadStatus: () => load('auth'),
    async login(password, label) {
      const res = await api.auth.login(password, label);
      await load('auth');
      commit({ auth: { ...state.auth, verified: true } });
      return res;
    },
    async setup(password, label) {
      const res = await api.auth.setup(password, label);
      try {
        await api.auth.verify();
        commit({ auth: { ...state.auth, verified: true } });
      } catch {
        commit({ auth: { ...state.auth, verified: false } });
      }
      await load('auth');
      return res;
    },
    async logout() {
      const res = await api.auth.logout();
      commit({
        auth: { ...state.auth, verified: false },
        sessions: { items: [], max: 0 },
      });
      return res;
    },
    async verify() {
      try {
        await api.auth.verify();
        commit({ auth: { ...state.auth, verified: true } });
        return true;
      } catch (err) {
        commit({ auth: { ...state.auth, verified: false } });
        throw normalizeThrown(err);
      }
    },
    async changePassword(currentPassword, newPassword, label) {
      const res = await api.auth.changePassword(currentPassword, newPassword, label);
      await load('auth');
      return res;
    },
    loadSessions: () => load('sessions'),
    revokeSession: (id) => api.auth.revokeSession(id),
  },

  config: {
    load: () => load('config'),
    loadEmployees: () => load('employees'),
    loadManagers: () => load('managers'),
    loadTemplates: () => load('templates'),
    loadButtons: () => load('buttons'),
    loadHistory: (limit) => load('configHistory', { limit }),
    loadSnapshot: (revision) => load('configSnapshot', { revision }),
    restoreSnapshot: (revision) => api.configHistory.restore(revision),
    importConfig: (body) => api.configOps.import(body),
    dryRunImport: (body) => api.configOps.dryRunImport(body),
    reset: () => api.configOps.reset(),
  },

  employees: {
    create: (input) => api.employees.create(input),
    update: (operatorId, input) => api.employees.updateByOperatorId(operatorId, input),
    updateByEmail: (email, input) => api.employees.updateByEmail(email, input),
    remove: (operatorId) => api.employees.deleteByOperatorId(operatorId),
    removeByEmail: (email) => api.employees.deleteByEmail(email),
    replace: (list) => api.employees.replace(list),
    bulkLink: (rows) => api.employees.bulkLink(rows),
    merge: (patches, dryRun) => api.employees.merge(patches, dryRun),
    dryRun: (body) => api.employees.dryRun(body),
  },

  managers: {
    create: (input) => api.managers.create(input),
    update: (email, input) => api.managers.update(email, input),
    remove: (email) => api.managers.remove(email),
    replace: (list) => api.managers.replace(list),
  },

  templates: {
    create: (input) => api.templates.create(input),
    update: (id, input) => api.templates.update(id, input),
    remove: (id) => api.templates.remove(id),
    updateBundle: (partial) => api.templates.updateBundle(partial),
  },

  buttons: {
    replace: (list) => api.buttons.replace(list),
  },

  marks: {
    loadStatus: () => load('marks'),
    loadHistory: (email) => load('marksHistory', { email }),
    loadDetail: (email) => load('marksDetail', { email }),
    loadBucket: (email) => load('marksBucket', { email }),
    loadFile: (email) => load('marksFile', { email }),
    loadAlarms: (limit) => load('marksAlarms', { limit }),
    joinReport: () => load('marksJoinReport'),
    prune: (days) => api.marks.prune(days),
    pruneDrivers: (body) => api.marks.pruneDrivers(body),
    wipe: (email) => api.marks.wipe(email),
    restore: (email, body) => api.marks.restore(email, body),
    exportAll: () => api.marks.exportAll(),
    migrateZms: (dryRun) => api.marks.migrateZms(dryRun),
  },

  registry: {
    load: () => load('registry'),
    prefer: (email) => api.registry.prefer(email),
    remove: (email) => api.registry.remove(email),
    test: (email, body) => api.registry.test(email, body),
  },

  crawler: {
    loadStatus: () => load('crawlerStatus'),
    loadHistory: () => load('crawlerHistory'),
    loadProgress: () => load('crawlerProgress'),
    loadIndex: () => load('driversIndex'),
    rebuild: () => api.crawler.rebuild(),
  },

  alerts: {
    load: (limit, offset) => load('alerts', { limit, offset }),
    loadStats: () => load('alertStats'),
    ack: (id) => api.guard.ackAlert(id),
    create: (body) => api.guard.createAlert(body),
  },

  audit: {
    load: (params) => load('audit', params),
  },

  system: {
    loadBackups: () => load('backups'),
    createBackup: () => api.ops.createBackup(),
    loadBackup: (name) => load('backupBundle', { name }),
    deleteBackup: (name) => api.ops.deleteBackup(name),
    restoreBackup: (name, confirm) => api.ops.restoreBackup(name, { confirm: confirm === true }),
    importBackup: (bundle, confirm) => api.ops.importBackup(bundle, { confirm: confirm === true }),
    loadMetrics: () => load('metrics'),
    loadJobs: () => load('jobs'),
    runJob: (name) => api.ops.runJob(name),
    loadHealth: () => load('health'),
    loadStorage: () => load('storage'),
    loadSessions: () => load('sessions'),
    loadDevices: () => load('devices'),
    loadPendingEnrollments: () => load('enrollPending'),
    approveEnrollment: (requestId, body) => api.devices.approve(requestId, body),
    approveEnrollments: (requestIds) => api.devices.approveBulk(requestIds),
    denyEnrollment: (requestId) => api.devices.deny(requestId),
    revokeDevice: (deviceId) => api.devices.revoke(deviceId),
  },

  view: {
    search: (q, limit) => load('search', { q, limit }),
    personOverview: (email) => load('personOverview', { email }),
    clear(name) {
      if (!name) return;
      const views = { ...state.views };
      for (const key of Object.keys(views)) {
        if (key === name || key.startsWith(`${name}:`)) delete views[key];
      }
      commit({ views });
    },
  },
};

/* ----------------------------------------------------------------- public */

function subscribe(fn) {
  if (typeof fn !== 'function') return () => {};
  listeners.add(fn);
  return () => listeners.delete(fn);
}

function get() {
  return state;
}

function dispose() {
  for (const timer of undoTimers.values()) clearTimeout(timer);
  undoTimers.clear();
  undoEntries.clear();
  for (const timer of debounceTimers.values()) clearTimeout(timer);
  debounceTimers.clear();
  if (eventHandle) {
    eventHandle.close();
    eventHandle = null;
  }
  listeners.clear();
}

export const store = {
  get state() {
    return state;
  },
  subscribe,
  get,
  load,
  refresh: (name, params) => load(name, params),
  mutate,
  registerUndo,
  runUndo,
  listUndo,
  getSelection,
  isSelected,
  toggleSelection,
  setSelection,
  clearSelection,
  saveTableState,
  loadTableState,
  setConnected,
  pushToast,
  dismissToast,
  attachEvents,
  dispose,
  actions,
};

export { initial as initialState, RESOURCES };
export default store;
