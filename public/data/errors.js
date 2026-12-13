/**
 * Error normalization for the admin console data layer.
 * Dependency-free and safe to import in Node (no `window` access).
 */

/** HTTP status -> behaviour kind. */
export const STATUS_KIND = Object.freeze({
  401: 'auth',
  403: 'forbidden',
  404: 'notfound',
  409: 'conflict',
  413: 'tooLarge',
  429: 'rateLimited',
  503: 'unavailable',
});

const FALLBACK_MESSAGE = {
  auth: 'Admin authentication required.',
  forbidden: 'Forbidden.',
  notfound: 'Not found.',
  conflict: 'Conflict.',
  tooLarge: 'Payload too large.',
  rateLimited: 'Too many requests.',
  unavailable: 'Service unavailable.',
  offline: 'Cannot reach the server.',
  error: 'Request failed.',
};

/**
 * Normalized API failure.
 *
 * `message` is always the verbatim server `error` string when the server sent
 * one. Never rewrite it in the UI.
 */
export class ApiError extends Error {
  constructor(message, options = {}) {
    super(message);
    this.name = 'ApiError';
    this.status = Number.isFinite(options.status) ? options.status : 0;
    this.code = typeof options.code === 'string' && options.code ? options.code : 'error';
    this.kind = typeof options.kind === 'string' && options.kind ? options.kind : 'error';
    this.retryAfter = Number.isFinite(options.retryAfter) ? options.retryAfter : null;
    this.attemptsLeft = Number.isFinite(options.attemptsLeft) ? options.attemptsLeft : null;
    this.errors = Array.isArray(options.errors) ? options.errors.slice() : [];
    this.body = options.body === undefined ? null : options.body;
    this.serverRevision = Number.isFinite(options.serverRevision)
      ? options.serverRevision
      : null;
    this.notFound = options.notFound === true;
    if (options.cause) this.cause = options.cause;
  }

  get isApiError() {
    return true;
  }
}

export function isApiError(value) {
  return value instanceof ApiError ||
    Boolean(value && value.isApiError === true && typeof value.kind === 'string');
}

/**
 * Map a failed response to an ApiError.
 *
 * Critical quirk: any body with `ok === false` is a failure even when the HTTP
 * status is 200, so callers never have to inspect `ok` themselves.
 *
 * @param {Response|{status:number}} res
 * @param {unknown} body parsed JSON body (object) or raw text
 * @returns {ApiError}
 */
export function normalizeError(res, body) {
  const status = typeof res === 'number'
    ? res
    : (res && Number.isFinite(res.status) ? res.status : 0);
  const obj = body && typeof body === 'object' && !Array.isArray(body) ? body : null;
  const serverString = obj && typeof obj.error === 'string' ? obj.error : '';
  const kind = STATUS_KIND[status] || 'error';
  const message = serverString || FALLBACK_MESSAGE[kind] || FALLBACK_MESSAGE.error;

  let code = kind;
  if (obj && typeof obj.code === 'string' && obj.code) code = obj.code;
  else if (status >= 400) code = `http_${status}`;

  return new ApiError(message, {
    status,
    code,
    kind,
    retryAfter: obj && Number.isFinite(obj.retryAfter) ? obj.retryAfter : undefined,
    attemptsLeft: obj && Number.isFinite(obj.attemptsLeft) ? obj.attemptsLeft : undefined,
    errors: obj && Array.isArray(obj.errors) ? obj.errors : undefined,
    body: obj || (typeof body === 'string' && body ? body : null),
    serverRevision: obj && Number.isFinite(obj.serverRevision) ? obj.serverRevision : undefined,
    notFound: obj ? obj.notFound === true : false,
  });
}

/** Network failure or abort -> kind `offline`. Never leak a raw TypeError. */
export function offlineError(cause) {
  return new ApiError(FALLBACK_MESSAGE.offline, {
    status: 0,
    code: 'offline',
    kind: 'offline',
    body: null,
    cause,
  });
}
