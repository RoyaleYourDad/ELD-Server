'use strict';


const fs = require('fs');
const path = require('path');

const { DATA_DIR } = require('./paths');
const recoveries = require('./recoveries');
const CONFIG_FILE = path.join(DATA_DIR, 'config.json');

function writeAtomic(file, text) {
  const tmp = `${file}.tmp`;
  const fd = fs.openSync(tmp, 'w');
  try {
    fs.writeSync(fd, text, null, 'utf8');
    fs.fsyncSync(fd);
  } finally {
    fs.closeSync(fd);
  }
  fs.renameSync(tmp, file);
}

function emptyConfig() {
  return {
    schema: 1,
    updatedAt: null,
    revision: 0,
    employees: [],
    templates: {
      dropdownButtons: [],
      templates: [],
      mainCopyTemplateId: null,
      engine: {},
      timezone: {},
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
    const backup = `${CONFIG_FILE}.corrupt-${Date.now()}`;
    try {
      fs.renameSync(CONFIG_FILE, backup);
      console.error(`[store] config.json was unreadable (${e.message}); moved to ${path.basename(backup)}`);
      recoveries.record({ file: 'config.json', reason: e.message });
    } catch {}
    cache = emptyConfig();
    return cache;
  }
}

function normalize(input) {
  const base = emptyConfig();
  if (!input || typeof input !== 'object') return base;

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

  const t = input.templates && typeof input.templates === 'object' ? input.templates : {};
  const templates = {
    dropdownButtons: Array.isArray(t.dropdownButtons) ? t.dropdownButtons : [],
    templates: Array.isArray(t.templates) ? t.templates : [],
    mainCopyTemplateId: typeof t.mainCopyTemplateId === 'string' ? t.mainCopyTemplateId : null,
    engine: t.engine && typeof t.engine === 'object' && !Array.isArray(t.engine) ? t.engine : {},
    timezone: t.timezone && typeof t.timezone === 'object' && !Array.isArray(t.timezone) ? t.timezone : {},
  };

  return {
    schema: 1,
    updatedAt: input.updatedAt || null,
    revision: Number.isFinite(input.revision) ? input.revision : 0,
    employees,
    templates,
  };
}

function save(config) {
  ensureDataDir();
  const next = normalize(config);
  next.revision = (load().revision || 0) + 1;
  next.updatedAt = new Date().toISOString();

  writeAtomic(CONFIG_FILE, JSON.stringify(next, null, 2));

  cache = next;
  return next;
}

function get() {
  return load();
}

function etag() {
  const c = load();
  return `"${c.revision}-${Date.parse(c.updatedAt || 0) || 0}"`;
}

function reset() {
  ensureDataDir();
  const fresh = emptyConfig();
  fresh.revision = (load().revision || 0) + 1;
  fresh.updatedAt = new Date().toISOString();
  writeAtomic(CONFIG_FILE, JSON.stringify(fresh, null, 2));
  cache = fresh;
  return fresh;
}

module.exports = { get, save, etag, reset, emptyConfig, CONFIG_FILE, DATA_DIR };
