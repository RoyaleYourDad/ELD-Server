'use strict';

// Validation for everything the admin can submit.
// Every function returns { ok, value?, error? } so callers stay boring.

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;

function isPlainObject(v) {
  return !!v && typeof v === 'object' && !Array.isArray(v);
}

function str(v, max = 500) {
  if (typeof v !== 'string') return null;
  const t = v.trim();
  if (!t || t.length > max) return null;
  return t;
}

// Numeric scalars (a JSON number such as 231) are accepted wherever a string
// id is expected and compared as their string form. Rejecting them produced a
// misleading "operatorId is required" for perfectly good payloads.
function idStr(v, max = 500) {
  if (typeof v === 'number') {
    if (!Number.isFinite(v)) return null;
    return String(v).slice(0, max);
  }
  return str(v, max);
}

// Employee shape: { name, operatorId, internalId?, email?, zmsEmail? }.
//   - operatorId: required (the numeric ID the extension emits).
//   - internalId: optional; the internal-app employee id, unique when present.
//   - email:      optional; the Rtelogs sign-in email, unique when present.
//     Unlinked rows store null and get their email filled in later.
//   - zmsEmail:   optional; the ZMS (beta.zmseld.com) sign-in email, unique
//     when present. ZMS has no operator-id convention, so this field is the
//     only way to resolve {{operator.id}} for a ZMS Copy Info click. It is a
//     SEPARATE field from `email` because the same person may sign in to
//     Rtelogs and ZMS with different addresses.
function validateEmployee(input, { requireId = true } = {}) {
  if (!isPlainObject(input)) return { ok: false, error: 'Employee must be an object.' };

  const emailOf = (field) => {
    if (input[field] === undefined || input[field] === null || String(input[field]).trim() === '') {
      return { ok: true, value: null };
    }
    const raw = String(input[field]).trim();
    if (raw.length > 254) return { ok: false, error: `${field} is too long.` };
    if (!EMAIL_RE.test(raw)) return { ok: false, error: `${field} looks invalid: ${raw}` };
    return { ok: true, value: raw.toLowerCase() };
  };

  const emailCheck = emailOf('email');
  if (!emailCheck.ok) return { ok: false, error: emailCheck.error };
  const email = emailCheck.value;

  const zmsCheck = emailOf('zmsEmail');
  if (!zmsCheck.ok) return { ok: false, error: zmsCheck.error };
  const zmsEmail = zmsCheck.value;

  const operatorId = idStr(input.operatorId, 64);
  if (requireId && !operatorId) return { ok: false, error: 'operatorId is required.' };

  const internalId = idStr(input.internalId, 64);

  const name = str(input.name, 200) || null;

  return {
    ok: true,
    value: {
      name,
      operatorId: operatorId || null,
      internalId,
      email,
      zmsEmail,
    },
  };
}

function validateManager(input) {
  if (!isPlainObject(input)) return { ok: false, error: 'Manager must be an object.' };

  const email = str(input.email, 254);
  if (!email) return { ok: false, error: 'email is required.' };
  if (!EMAIL_RE.test(email)) return { ok: false, error: `email looks invalid: ${email}` };

  return {
    ok: true,
    value: {
      email: email.toLowerCase(),
      name: str(input.name, 200) || null,
      note: str(input.note, 500) || null,
    },
  };
}

function validateTemplate(input) {
  if (!isPlainObject(input)) return { ok: false, error: 'Template must be an object.' };

  const id = str(input.id, 100);
  if (!id) return { ok: false, error: 'Template id is required.' };
  if (!/^[A-Za-z0-9_.:-]+$/.test(id)) {
    return { ok: false, error: 'Template id may only contain letters, digits, _ . : -' };
  }

  const name = str(input.name, 200);
  if (!name) return { ok: false, error: 'Template name is required.' };

  if (typeof input.body !== 'string' || !input.body.trim()) {
    return { ok: false, error: 'Template body is required.' };
  }
  if (input.body.length > 200000) {
    return { ok: false, error: 'Template body is too large (limit 200000 chars).' };
  }

  return {
    ok: true,
    value: {
      id,
      name,
      description: str(input.description, 1000) || '',
      body: input.body,
      enabled: input.enabled !== false,
      builtin: false,
    },
  };
}

function validateButton(input) {
  if (!isPlainObject(input)) return { ok: false, error: 'Button must be an object.' };

  const id = str(input.id, 100);
  if (!id) return { ok: false, error: 'Button id is required.' };

  const label = str(input.label, 200);
  if (!label) return { ok: false, error: 'Button label is required.' };

  // The UI has used two names for the same action across versions:
  // 'dom-selector' (admin console) and 'dom-copy' (extension popup + the
  // runtime that actually reads the button). Accept both and normalize to
  // 'dom-copy', which is what tools/copy-info/content.js and the ZMS runner
  // branch on. Rejecting one of them silently dropped the button.
  const rawAction = str(input.actionType, 50) || 'template-export';
  const actionType =
    rawAction === 'dom-selector' || rawAction === 'dom-copy'
      ? 'dom-copy'
      : rawAction;
  const templateId = input.templateId == null ? null : str(input.templateId, 100);

  if (actionType === 'template-export' && !templateId) {
    return { ok: false, error: `Button "${id}": templateId is required for template-export.` };
  }

  if (actionType !== 'template-export' && actionType !== 'dom-copy') {
    return { ok: false, error: `Button "${id}": unknown actionType "${rawAction}".` };
  }

  const domSelector = actionType === 'dom-copy' ? str(input.domSelector, 500) : null;
  if (actionType === 'dom-copy' && !domSelector) {
    return { ok: false, error: `Button "${id}": domSelector is required for dom-copy.` };
  }

  return {
    ok: true,
    value: {
      id,
      label,
      enabled: input.enabled !== false,
      order: Number.isFinite(input.order) ? input.order : 0,
      actionType,
      domSelector,
      templateId,
    },
  };
}

function validateGuardWarning(input) {
  if (!isPlainObject(input)) return { ok: false, error: 'warning must be an object.' };

  if (typeof input.text !== 'string') {
    return { ok: false, error: 'warning.text must be a string.' };
  }
  const text = input.text.trim();
  if (text.length > 4000) {
    return { ok: false, error: 'warning.text is too long (limit 4000 chars).' };
  }

  return {
    ok: true,
    value: {
      enabled: input.enabled !== false,
      text,
    },
  };
}

function validateTemplatesBundle(input) {
  if (!isPlainObject(input)) return { ok: false, error: 'templates must be an object.' };

  const out = {};

  if (input.templates !== undefined) {
    if (!Array.isArray(input.templates)) return { ok: false, error: 'templates.templates must be an array.' };
    const list = [];
    const seen = new Set();
    for (const raw of input.templates) {
      const r = validateTemplate(raw);
      if (!r.ok) return { ok: false, error: r.error };
      if (seen.has(r.value.id)) return { ok: false, error: `Duplicate template id: ${r.value.id}` };
      seen.add(r.value.id);
      list.push(r.value);
    }
    out.templates = list;
  }

  if (input.dropdownButtons !== undefined) {
    if (!Array.isArray(input.dropdownButtons)) {
      return { ok: false, error: 'templates.dropdownButtons must be an array.' };
    }
    const list = [];
    const seen = new Set();
    for (const raw of input.dropdownButtons) {
      const r = validateButton(raw);
      if (!r.ok) return { ok: false, error: r.error };
      if (seen.has(r.value.id)) return { ok: false, error: `Duplicate button id: ${r.value.id}` };
      seen.add(r.value.id);
      list.push(r.value);
    }
    out.dropdownButtons = list;
  }

  if (input.mainCopyTemplateId !== undefined) {
    if (input.mainCopyTemplateId === null) out.mainCopyTemplateId = null;
    else {
      const v = str(input.mainCopyTemplateId, 100);
      if (!v) return { ok: false, error: 'mainCopyTemplateId must be a string or null.' };
      out.mainCopyTemplateId = v;
    }
  }

  for (const key of ['engine', 'timezone']) {
    if (input[key] === undefined) continue;
    if (!isPlainObject(input[key])) return { ok: false, error: `templates.${key} must be an object.` };
    out[key] = input[key];
  }

  if (input.warning !== undefined) {
    const w = validateGuardWarning(input.warning);
    if (!w.ok) return { ok: false, error: w.error };
    out.warning = w.value;
  }

  // Cross-reference: every referenced template must exist (after the update).
  const finalTemplates = out.templates;
  if (finalTemplates) {
    const ids = new Set(finalTemplates.map((t) => t.id));
    if (out.mainCopyTemplateId && !ids.has(out.mainCopyTemplateId)) {
      return { ok: false, error: `mainCopyTemplateId "${out.mainCopyTemplateId}" does not exist.` };
    }
    if (out.dropdownButtons) {
      for (const b of out.dropdownButtons) {
        if (b.templateId && !ids.has(b.templateId)) {
          return { ok: false, error: `Button "${b.id}" points at missing template "${b.templateId}".` };
        }
      }
    }
  }

  return { ok: true, value: out };
}

// ---------------------------------------------------------------------------
// Employee diff (additive; used by dry-run + merge routes)
// ---------------------------------------------------------------------------

const EMPLOYEE_DIFF_FIELDS = ['name', 'operatorId', 'internalId', 'email', 'zmsEmail'];

/**
 * Compare two employee lists keyed by operatorId.
 *
 * Returns:
 *   added:     [ <normalized employee> ]            rows present only in `next`
 *   changed:   [ { operatorId, fields: [ { name, from, to } ] } ]
 *   removed:   [ <normalized employee> ]            rows present only in `current`
 *   unchanged: [ operatorId ]                        identical rows
 *   errors:    [ string ]                           per-row validation problems
 *
 * Never throws: malformed rows are reported in `errors` and skipped.
 */
function diffEmployees(current, next) {
  const errors = [];
  const curList = Array.isArray(current) ? current : [];
  const nextList = Array.isArray(next) ? next : [];
  if (!Array.isArray(current)) errors.push('current must be an array.');
  if (!Array.isArray(next)) errors.push('next must be an array.');

  const curBy = new Map();
  for (let i = 0; i < curList.length; i++) {
    const r = validateEmployee(curList[i]);
    if (!r.ok) {
      errors.push(`current[${i}]: ${r.error}`);
      continue;
    }
    if (curBy.has(r.value.operatorId)) {
      errors.push(`current duplicate operatorId: ${r.value.operatorId}`);
      continue;
    }
    curBy.set(r.value.operatorId, r.value);
  }

  const nextBy = new Map();
  const order = [];
  for (let i = 0; i < nextList.length; i++) {
    const r = validateEmployee(nextList[i]);
    if (!r.ok) {
      errors.push(`next[${i}]: ${r.error}`);
      continue;
    }
    if (nextBy.has(r.value.operatorId)) {
      errors.push(`next duplicate operatorId: ${r.value.operatorId}`);
      continue;
    }
    nextBy.set(r.value.operatorId, r.value);
    order.push(r.value.operatorId);
  }

  const added = [];
  const changed = [];
  const removed = [];
  const unchanged = [];

  for (const id of order) {
    const nv = nextBy.get(id);
    const cv = curBy.get(id);
    if (!cv) {
      added.push(nv);
      continue;
    }
    const fields = [];
    for (const name of EMPLOYEE_DIFF_FIELDS) {
      const from = cv[name] === undefined ? null : cv[name];
      const to = nv[name] === undefined ? null : nv[name];
      if (from !== to) fields.push({ name, from, to });
    }
    if (fields.length) changed.push({ operatorId: id, fields });
    else unchanged.push(id);
  }

  for (const [id, cv] of curBy) {
    if (!nextBy.has(id)) removed.push(cv);
  }

  return { added, changed, removed, unchanged, errors };
}

module.exports = {
  isPlainObject,
  validateEmployee,
  validateManager,
  validateTemplate,
  validateButton,
  validateGuardWarning,
  validateTemplatesBundle,
  diffEmployees,
};
