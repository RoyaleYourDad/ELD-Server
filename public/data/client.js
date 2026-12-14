/**
 * Admin console API client. Same-origin only; cookies carry the session.
 * Only this module performs network I/O for the console.
 */
import { ApiError, normalizeError, offlineError } from './errors.js';

const BASE = '/api';
const TOKEN_KEY = 'admin_token_header';

/* ------------------------------------------------------------------ token */

let memoryToken = null;

function readToken() {
  if (memoryToken) return memoryToken;
  try {
    return globalThis.sessionStorage ? globalThis.sessionStorage.getItem(TOKEN_KEY) : null;
  } catch {
    return null;
  }
}

function writeToken(token) {
  memoryToken = token || null;
  try {
    if (!globalThis.sessionStorage) return;
    if (token) globalThis.sessionStorage.setItem(TOKEN_KEY, token);
    else globalThis.sessionStorage.removeItem(TOKEN_KEY);
  } catch {
    /* sessionStorage may be unavailable; cookie still authenticates */
  }
}

/* Auth-failure hook. shell.js registers a callback that tears the app down and
 * shows the login screen; client.js invokes it on any 401. */
let authFailureHandler = null;
export function onAuthFailure(fn) {
  authFailureHandler = typeof fn === 'function' ? fn : null;
}
function notifyAuthFailure() {
  // Drop the in-memory token: it is known-bad by definition.
  memoryToken = null;
  if (authFailureHandler) {
    try {
      authFailureHandler();
    } catch {
      /* never let UI teardown break the request path */
    }
  }
}

/* -------------------------------------------------------------- utilities */

/** ETag cache keyed by request path; lives in the client only. */
export const etagCache = new Map();

function buildUrl(path, query) {
  let url = path.startsWith('/api') ? path : BASE + path;
  if (query) {
    const params = new URLSearchParams();
    for (const [key, value] of Object.entries(query)) {
      if (value === undefined || value === null || value === '') continue;
      params.set(key, value);
    }
    const qs = params.toString();
    if (qs) url += (url.includes('?') ? '&' : '?') + qs;
  }
  return url;
}

function parseBody(res, text) {
  if (!text) return null;
  const type = res.headers.get('content-type') || '';
  if (type.includes('application/json')) {
    try {
      return JSON.parse(text);
    } catch {
      return text;
    }
  }
  const trimmed = text.trim();
  if (trimmed.startsWith('{') || trimmed.startsWith('[')) {
    try {
      return JSON.parse(trimmed);
    } catch {
      return text;
    }
  }
  return text;
}

/* ---------------------------------------------------------------- request */

/**
 * Perform one API request.
 *
 * @param {string} path
 * @param {object} [opts]
 * @param {string} [opts.method]
 * @param {unknown} [opts.body]
 * @param {Record<string,string>} [opts.headers]
 * @param {AbortSignal} [opts.signal]
 * @param {boolean} [opts.keepalive]
 * @param {string} [opts.etag] cached ETag to send as If-None-Match
 * @param {Record<string,unknown>} [opts.query]
 * @returns {Promise<any|{notModified:true}>}
 */
export async function request(path, opts = {}) {
  const {
    method = 'GET',
    body,
    headers = {},
    signal,
    keepalive = false,
    etag,
    query,
  } = opts;

  const finalHeaders = { Accept: 'application/json', ...headers };
  let payload;

  if (body !== undefined && body !== null) {
    if (typeof body === 'string' || body instanceof Blob || body instanceof FormData) {
      payload = body;
      if (typeof body === 'string' && !finalHeaders['Content-Type']) {
        finalHeaders['Content-Type'] = 'application/json';
      }
    } else {
      payload = JSON.stringify(body);
      finalHeaders['Content-Type'] = 'application/json';
    }
  }

  const token = readToken();
  if (token) finalHeaders['x-admin-token'] = token;
  if (etag) finalHeaders['If-None-Match'] = etag;

  let res;
  try {
    res = await fetch(buildUrl(path, query), {
      method,
      headers: finalHeaders,
      body: payload,
      credentials: 'same-origin',
      signal,
      keepalive,
    });
  } catch (cause) {
    throw offlineError(cause);
  }

  if (res.status === 304) {
    return {
      notModified: true,
      etag: res.headers.get('etag') || etag || null,
    };
  }

  let text = '';
  try {
    text = await res.text();
  } catch (cause) {
    throw offlineError(cause);
  }

  const parsed = parseBody(res, text);

  if (!res.ok) {
    // Central 401 handling: an expired/revoked session must return the UI to
    // the login screen instead of leaving stale data with inline errors.
    if (res.status === 401) notifyAuthFailure();
    throw normalizeError(res, parsed);
  }
  if (parsed && typeof parsed === 'object' && parsed.ok === false) {
    throw normalizeError(res, parsed);
  }

  const tag = res.headers.get('etag');
  if (tag && parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
    Object.defineProperty(parsed, '__etag', {
      value: tag,
      enumerable: false,
      configurable: true,
    });
  }
  return parsed;
}

/* ------------------------------------------------------------------- auth */

const auth = {
  status: (opts) => request('/admin/status', opts),
  setup: async (password, label, opts) => {
    const res = await request('/admin/setup', {
      ...opts,
      method: 'POST',
      body: label === undefined ? { password } : { password, label },
    });
    // Setup authenticates via the HttpOnly cookie; no token is returned.
    if (globalThis.document) {
      try {
        await request('/admin/verify', opts);
      } catch {
        /* surfaced by the caller through status(); nothing to add here */
      }
    }
    return res;
  },
  login: async (password, label, opts) => {
    const res = await request('/admin/login', {
      ...opts,
      method: 'POST',
      body: label === undefined ? { password } : { password, label },
    });
    // Cookie-only session (see setup above); no token in the body.
    return res;
  },
  logout: async (opts) => {
    const res = await request('/admin/logout', { ...opts, method: 'POST' });
    writeToken(null);
    return res;
  },
  verify: (opts) => request('/admin/verify', opts),
  changePassword: async (currentPassword, newPassword, label, opts) => {
    const body = { currentPassword, newPassword };
    if (label !== undefined) body.label = label;
    return request('/admin/change-password', { ...opts, method: 'POST', body });
  },
  listSessions: (opts) => request('/admin/sessions', opts),
  revokeSession: (id, opts) =>
    request(`/admin/sessions/${encodeURIComponent(id)}`, { ...opts, method: 'DELETE' }),
};

/* ---------------------------------------------------------------- devices */

const devices = {
  /** Pending enrollment requests, newest first. */
  pending: (opts) => request('/admin/enroll/pending', opts),
  /** Approve one request; optional label and employee binding. */
  approve: (requestId, body, opts) =>
    request('/admin/enroll/approve', {
      ...opts,
      method: 'POST',
      body: { requestId, ...(body || {}) },
    }),
  /** Approve many pending requests in one call (mass rollout). */
  approveBulk: (requestIds, opts) =>
    request('/admin/enroll/approve-bulk', {
      ...opts,
      method: 'POST',
      body: { requestIds },
    }),
  /** Deny one pending request without creating a device. */
  deny: (requestId, opts) =>
    request('/admin/enroll/deny', {
      ...opts,
      method: 'POST',
      body: { requestId },
    }),
  /** Approved devices; the server answers with a bare array. */
  list: (opts) => request('/admin/devices', opts),
  /** Per-PC sign-in timeline and activity (who was here, what they did). */
  activity: (deviceId, opts) =>
    request(`/admin/devices/${encodeURIComponent(deviceId)}/activity`, opts),
  /** Kill switch: a revoked device can no longer read or write. */
  revoke: (deviceId, opts) =>
    request('/admin/devices/revoke', {
      ...opts,
      method: 'POST',
      body: { deviceId },
    }),
};

/* ----------------------------------------------------------------- history */

const history = {
  /** Per-PC overview: every device + last activity, users, session counts. */
  overview: (opts) => request('/admin/device-history', opts),
  /** One PC's sessions (per portal account), newest first. */
  device: (deviceId, params, opts) =>
    request(`/admin/device-history/${encodeURIComponent(deviceId)}`, { ...opts, query: params || {} }),
};

/* ---------------------------------------------------------------- registry */

const registry = {  handoff: (body, opts) =>
    request('/registry/handoff', { ...opts, method: 'POST', body }),
  list: (opts) => request('/registry/list', opts),
  prefer: (email, opts) =>
    request('/registry/prefer', { ...opts, method: 'POST', body: { email: email ?? null } }),
  remove: (email, opts) =>
    request(`/registry/${encodeURIComponent(email)}`, { ...opts, method: 'DELETE' }),
  test: (email, body, opts) =>
    request(`/registry/test/${encodeURIComponent(email)}`, {
      ...opts,
      method: 'POST',
      body: body || {},
    }),
};

/* ------------------------------------------------------------------- marks */

const marks = {
  /** Open pull with x-lr-email (tooling). Console uses the admin routes. */
  pull: (email, etag, opts) =>
    request('/lr/marks', {
      ...opts,
      headers: { ...(opts && opts.headers), 'x-lr-email': email },
      /* Admin-session callers identify the employee with `as`; device-signed
         callers ignore it and use their bound employee. */
      query: { ...(opts && opts.query), as: email },
      etag,
    }),
  /** Open push with x-lr-email (tooling). */
  push: (email, body, opts) =>
    request('/lr/marks', {
      ...opts,
      method: 'PUT',
      headers: { ...(opts && opts.headers), 'x-lr-email': email },
      query: { ...(opts && opts.query), as: email },
      body,
    }),
  status: (opts) => request('/lr/marks/status', opts),
  history: (email, opts) =>
    request(`/lr/marks/history/${encodeURIComponent(email)}`, { ...opts, query: { ...(opts && opts.query), as: email } }),
  exportAll: (opts) => request('/lr/marks/export-all', opts),
  prune: (days, opts) =>
    request('/lr/marks/prune', { ...opts, method: 'POST', body: { days } }),
  file: (email, opts) =>
    request(`/lr/marks/file/${encodeURIComponent(email)}`, { ...opts, query: { ...(opts && opts.query), as: email } }),
  restore: (email, body, opts) =>
    request(`/lr/marks/restore/${encodeURIComponent(email)}`, {
      ...opts,
      method: 'POST',
      query: { ...(opts && opts.query), as: email },
      body,
    }),
  wipe: (email, opts) =>
    request(`/lr/marks/${encodeURIComponent(email)}`, {
      ...opts,
      method: 'DELETE',
      query: { ...(opts && opts.query), as: email },
    }),
  detail: (email, opts) =>
    request(`/lr/marks/detail/${encodeURIComponent(email)}`, { ...opts, query: { ...(opts && opts.query), as: email } }),
  bucket: (email, opts) =>
    request(`/lr/marks/bucket/${encodeURIComponent(email)}`, { ...opts, query: { ...(opts && opts.query), as: email } }),
  alarms: (limit, opts) => request('/lr/marks/alarms', { ...opts, query: { limit } }),
  joinReport: (opts) => request('/lr/marks/join-report', opts),
  migrateZms: (dryRun, opts) =>
    request('/lr/marks/migrate-zms', {
      ...opts,
      method: 'POST',
      body: { dryRun: dryRun === true },
    }),
  pruneDrivers: (body, opts) =>
    request('/lr/marks/prune-drivers', { ...opts, method: 'POST', body }),
};

/* ----------------------------------------------------------------- crawler */

const crawler = {
  driversIndex: async (etag, opts) => {
    const res = await request('/drivers-index', {
      ...opts,
      etag: etag || etagCache.get('/drivers-index'),
    });
    if (res && res.__etag) etagCache.set('/drivers-index', res.__etag);
    return res;
  },
  rebuild: (opts) => request('/rtelogs-index/rebuild', { ...opts, method: 'POST' }),
  status: (opts) => request('/rtelogs-index/status', opts),
  history: (limit, opts) =>
    request('/rtelogs-index/history', { ...opts, query: { limit } }),
  progress: (opts) => request('/rtelogs-index/progress', opts),
};

/* -------------------------------------------------------------------- meta */

export function configEtag() {
  return etagCache.get('/config') || null;
}

async function loadConfig(opts = {}) {
  const etag = opts.etag || etagCache.get('/config');
  const res = await request('/config', { ...opts, etag });
  if (res && res.notModified) return res;
  if (res && res.__etag) etagCache.set('/config', res.__etag);
  return res;
}

const meta = {
  health: (opts) => request('/health', opts),
  /* Optional route: the shell probes it for the legacy-unsigned banner and
     silently skips the banner when the route is absent. */
  info: (opts) => request('/system/info', opts),
  config: loadConfig,
  exportAll: (opts) => request('/export', opts),
};

/* --------------------------------------------------------------- employees */

const employees = {
  list: (opts) => request('/employees', opts),
  replace: (list, opts) =>
    request('/employees', { ...opts, method: 'PUT', body: list }),
  create: (input, opts) =>
    request('/employees', { ...opts, method: 'POST', body: input }),
  updateByOperatorId: (operatorId, input, opts) =>
    request(`/employees/by-id/${encodeURIComponent(operatorId)}`, {
      ...opts,
      method: 'PUT',
      body: input,
    }),
  deleteByOperatorId: (operatorId, opts) =>
    request(`/employees/by-id/${encodeURIComponent(operatorId)}`, {
      ...opts,
      method: 'DELETE',
    }),
  updateByEmail: (email, input, opts) =>
    request(`/employees/${encodeURIComponent(email)}`, {
      ...opts,
      method: 'PUT',
      body: input,
    }),
  deleteByEmail: (email, opts) =>
    request(`/employees/${encodeURIComponent(email)}`, { ...opts, method: 'DELETE' }),
  bulkLink: (rows, opts) =>
    request('/employees/bulk-link', { ...opts, method: 'POST', body: rows }),
  merge: (patches, dryRun, opts) =>
    request('/employees/merge', {
      ...opts,
      method: 'PUT',
      body: patches,
      query: dryRun ? { dryRun: 1 } : undefined,
    }),
  dryRun: (body, opts) =>
    request('/employees/dry-run', { ...opts, method: 'POST', body }),
};

/* ---------------------------------------------------------------- managers */

const managers = {
  list: (opts) => request('/managers', opts),
  replace: (list, opts) => request('/managers', { ...opts, method: 'PUT', body: list }),
  create: (input, opts) => request('/managers', { ...opts, method: 'POST', body: input }),
  remove: (email, opts) =>
    request(`/managers/${encodeURIComponent(email)}`, { ...opts, method: 'DELETE' }),
  update: (email, input, opts) =>
    request(`/managers/${encodeURIComponent(email)}`, {
      ...opts,
      method: 'PUT',
      body: input,
    }),
};

/* ----------------------------------------------------- templates & buttons */

const templates = {
  list: (opts) => request('/templates', opts),
  updateBundle: (partial, opts) =>
    request('/templates', { ...opts, method: 'PUT', body: partial }),
  create: (input, opts) => request('/templates', { ...opts, method: 'POST', body: input }),
  update: (id, input, opts) =>
    request(`/templates/${encodeURIComponent(id)}`, { ...opts, method: 'PUT', body: input }),
  remove: (id, opts) =>
    request(`/templates/${encodeURIComponent(id)}`, { ...opts, method: 'DELETE' }),
};

const buttons = {
  list: (opts) => request('/buttons', opts),
  replace: (list, opts) => request('/buttons', { ...opts, method: 'PUT', body: list }),
};

/* ------------------------------------------------------------ import/reset */

const configOps = {
  import: (body, opts) => request('/import', { ...opts, method: 'POST', body }),
  dryRunImport: (body, opts) =>
    request('/import/dry-run', { ...opts, method: 'POST', body }),
  reset: (opts) => request('/reset', { ...opts, method: 'POST' }),
};

/* ------------------------------------------------------------- trucks guard */

const guard = {
  createAlert: (body, opts) =>
    request('/trucks-guard/alerts', { ...opts, method: 'POST', body }),
  listAlerts: (limit, offset, opts) =>
    request('/trucks-guard/alerts', { ...opts, query: { limit, offset } }),
  ackAlert: (id, opts) =>
    request(`/trucks-guard/alerts/${encodeURIComponent(id)}/ack`, {
      ...opts,
      method: 'POST',
    }),
  stats: (opts) => request('/trucks-guard/stats', opts),
};

/* --------------------------------------------------------- audit / history */

const audit = {
  list: (params, opts) => request('/audit', { ...opts, query: params }),
};

const configHistory = {
  list: (limit, opts) => request('/config/history', { ...opts, query: { limit } }),
  snapshot: (revision, opts) =>
    request(`/config/snapshot/${encodeURIComponent(revision)}`, opts),
  restore: (revision, opts) =>
    request(`/config/restore/${encodeURIComponent(revision)}`, { ...opts, method: 'POST' }),
};

/* --------------------------------------------------------------------- ops */

const ops = {
  metrics: (opts) => request('/metrics', opts),
  jobs: (opts) => request('/jobs', opts),
  runJob: (name, opts) =>
    request(`/jobs/${encodeURIComponent(name)}/run`, { ...opts, method: 'POST' }),
  createBackup: (opts) => request('/backup', { ...opts, method: 'POST' }),
  backups: (opts) => request('/backups', opts),
  backup: (name, opts) => request(`/backups/${encodeURIComponent(name)}`, opts),
  deleteBackup: (name, opts) =>
    request(`/backups/${encodeURIComponent(name)}`, { ...opts, method: 'DELETE' }),
  restoreBackup: (name, body, opts) =>
    request(`/backups/${encodeURIComponent(name)}/restore`, {
      ...opts,
      method: 'POST',
      body: body || {},
    }),
  importBackup: (bundle, body, opts) =>
    request('/backups/import', {
      ...opts,
      method: 'POST',
      body: { ...(body || {}), bundle },
    }),
  search: (q, limit, opts) => request('/search', { ...opts, query: { q, limit } }),
  personOverview: (email, opts) =>
    request(`/people/${encodeURIComponent(email)}/overview`, opts),
  storage: (opts) => request('/storage', opts),
};

/* -------------------------------------------------------------------- SSE */

const EVENT_NAMES = [
  'hello',
  'config.changed',
  'admin.login',
  'admin.lockout',
  'registry.handoff',
  'registry.stale',
  'marks.pushed',
  'guard.alert',
  'crawl.progress',
  'crawl.done',
];

let activeSource = null;

/**
 * Subscribe to /api/events. EventSource reconnects natively with the server
 * `retry: 3000`. No polling fallback is built here.
 *
 * @returns {{ close: () => void, source: EventSource }}
 */
export function subscribeEvents({ onEvent, onOpen, onError, onReconnect } = {}) {
  if (activeSource) {
    try {
      activeSource.close();
    } catch {
      /* ignore */
    }
    activeSource = null;
  }

  // Cookies are the only credential (the session token is HttpOnly and never
  // returned to JS), so EventSource authenticates on the same origin with no
  // header needed.
  const source = new EventSource('/api/events');
  activeSource = source;
  let opened = false;

  const handleOpen = () => {
    const reconnect = opened;
    opened = true;
    if (typeof onOpen === 'function') onOpen({ reconnected: reconnect });
    if (reconnect && typeof onReconnect === 'function') onReconnect();
  };

  const handleError = () => {
    // readyState CLOSED means the browser gave up (typically a 401 - the
    // session expired). Surface it as an auth event so the shell can return to
    // the login screen rather than silently showing "Disconnected" forever.
    if (source.readyState === EventSource.CLOSED) notifyAuthFailure();
    if (typeof onError === 'function') onError({ readyState: source.readyState });
  };

  /** @type {Array<[string, (ev: MessageEvent) => void]>} */
  const listeners = [];
  const add = (name, fn) => {
    source.addEventListener(name, fn);
    listeners.push([name, fn]);
  };

  add('open', handleOpen);
  add('error', handleError);

  for (const name of EVENT_NAMES) {
    const fn = (ev) => {
      let data = ev.data;
      try {
        data = ev.data ? JSON.parse(ev.data) : null;
      } catch {
        /* leave raw string */
      }
      if (typeof onEvent === 'function') onEvent({ type: ev.type || name, data });
    };
    add(name, fn);
  }

  let closed = false;
  const close = () => {
    if (closed) return;
    closed = true;
    for (const [name, fn] of listeners) source.removeEventListener(name, fn);
    listeners.length = 0;
    source.close();
    if (activeSource === source) activeSource = null;
  };

  return { close, source };
}

/* -------------------------------------------------------------------- api */

export const api = {
  request,
  etagCache,
  auth,
  devices,
  history,
  registry,
  marks,
  crawler,
  meta,
  employees,
  managers,
  templates,
  buttons,
  configOps,
  guard,
  audit,
  configHistory,
  ops,
  subscribeEvents,
  configEtag,
};

export default api;
