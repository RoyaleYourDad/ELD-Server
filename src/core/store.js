'use strict';

// File-backed JSON store. No database, no dependencies.
// Every write goes to a temp file first, then renames over the real file so a
// crash mid-write cannot leave a truncated config.

const fs = require('fs');
const path = require('path');

// Tests point this at a temp dir; production uses ./data next to this file.
// ELD_DATA_DIR keeps the destructive test suites away from production data.
const { DATA_DIR } = require('./paths');
const CONFIG_FILE = path.join(DATA_DIR, 'config.json');

// Empty initial state. Nothing preconfigured.
function emptyConfig() {
  return {
    schema: 1,
    updatedAt: null,
    revision: 0,
    employees: [],
    managers: [],
    templates: {
      dropdownButtons: [],
      templates: [],
      mainCopyTemplateId: null,
      engine: {},
      timezone: {},
      // Custom text shown on the Trucks (vehicles) page by Trucks Guard.
      // `text` is empty by default, so nothing is injected until an admin
      // writes a message and saves it.
      warning: { enabled: false, text: '' },
    },
  };
}

function ensureDataDir() {
  if (!fs.existsSync(DATA_DIR)) fs.mkdirSync(DATA_DIR, { recursive: true });
}

let cache = null;

function load() {
  if (cache) return cache;
  ensureDataDir();
  if (!fs.existsSync(CONFIG_FILE)) {
    cache = emptyConfig();
    return cache;
  }
  try {
    const raw = fs.readFileSync(CONFIG_FILE, 'utf8');
    const parsed = JSON.parse(raw);
    cache = normalize(parsed);
    return cache;
  } catch (e) {
    // Corrupt file: keep the bad copy for forensics, start empty.
    const backup = `${CONFIG_FILE}.corrupt-${Date.now()}`;
    try {
      fs.renameSync(CONFIG_FILE, backup);
      console.error(`[store] config.json was unreadable (${e.message}); moved to ${path.basename(backup)}`);
    } catch {}
    cache = emptyConfig();
    return cache;
  }
}

function normalize(input) {
  const base = emptyConfig();
  if (!input || typeof input !== 'object') return base;

  // Employees pass through in the validation shape: { name, operatorId,
  // internalId?, email?, zmsEmail? }. Link fields are optional and stored as
  // null when absent, so an unlinked row keeps its place and can be linked
  // later.
  const employees = Array.isArray(input.employees)
    ? input.employees
        .filter((e) => e && typeof e === 'object')
        .map((e) => ({
          name: typeof e.name === 'string' && e.name.trim() ? e.name : null,
          operatorId: e.operatorId == null ? null : String(e.operatorId).trim() || null,
          internalId:
            typeof e.internalId === 'string' && e.internalId.trim() ? e.internalId.trim() : null,
          email:
            typeof e.email === 'string' && e.email.trim() ? e.email.trim().toLowerCase() : null,
          zmsEmail:
            typeof e.zmsEmail === 'string' && e.zmsEmail.trim()
              ? e.zmsEmail.trim().toLowerCase()
              : null,
        }))
    : [];

  const managers = Array.isArray(input.managers)
    ? input.managers.filter((m) => m && typeof m === 'object')
    : [];

  const t = input.templates && typeof input.templates === 'object' ? input.templates : {};
  const warning = t.warning && typeof t.warning === 'object' && !Array.isArray(t.warning)
    ? {
        enabled: t.warning.enabled !== false,
        text: typeof t.warning.text === 'string' ? t.warning.text : '',
      }
    : { enabled: false, text: '' };
  const templates = {
    dropdownButtons: Array.isArray(t.dropdownButtons) ? t.dropdownButtons : [],
    templates: Array.isArray(t.templates) ? t.templates : [],
    mainCopyTemplateId: typeof t.mainCopyTemplateId === 'string' ? t.mainCopyTemplateId : null,
    engine: t.engine && typeof t.engine === 'object' && !Array.isArray(t.engine) ? t.engine : {},
    timezone: t.timezone && typeof t.timezone === 'object' && !Array.isArray(t.timezone) ? t.timezone : {},
    warning,
  };

  return {
    schema: 1,
    updatedAt: input.updatedAt || null,
    revision: Number.isFinite(input.revision) ? input.revision : 0,
    employees,
    managers,
    templates,
  };
}

function save(config) {
  ensureDataDir();
  const next = normalize(config);
  next.revision = (load().revision || 0) + 1;
  next.updatedAt = new Date().toISOString();

  const tmp = `${CONFIG_FILE}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(next, null, 2), 'utf8');
  fs.renameSync(tmp, CONFIG_FILE);

  cache = next;
  return next;
}

function get() {
  return load();
}

// Cheap change token for the extension's hourly poll.
function etag() {
  const c = load();
  return `"${c.revision}-${Date.parse(c.updatedAt || 0) || 0}"`;
}

// Reset to a clean, empty config. The revision is MONOTONIC (previous + 1),
// never a hardcoded 1: config-history snapshots are keyed by revision, so
// reusing 1 would overwrite snapshots/1.json and make revision numbers
// ambiguous across a reset. Return shape is identical to save().
function reset() {
  ensureDataDir();
  const fresh = emptyConfig();
  fresh.revision = (load().revision || 0) + 1;
  fresh.updatedAt = new Date().toISOString();
  // Same temp-then-rename rule as save(): a crash mid-reset cannot truncate.
  const tmp = `${CONFIG_FILE}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(fresh, null, 2), 'utf8');
  fs.renameSync(tmp, CONFIG_FILE);
  cache = fresh;
  return fresh;
}

module.exports = { get, save, etag, reset, emptyConfig, CONFIG_FILE, DATA_DIR };
