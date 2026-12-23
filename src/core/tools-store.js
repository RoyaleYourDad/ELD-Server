'use strict';

const fs = require('fs');
const path = require('path');

const { DATA_DIR } = require('./paths');
const recoveries = require('./recoveries');
const SEED_TOOLS = require('./tools-seed');

const TOOLS_FILE = path.join(DATA_DIR, 'tools.json');
const ID_RE = /^[a-z0-9][a-z0-9_-]{0,63}$/;
const HOST_RE = /^(\*\.)?[a-z0-9]([a-z0-9.-]*[a-z0-9])?$/i;
const MATCH_RE = /^(https?|\*):\/\/[^/\s]+(\/.*)?$/;
const SAFE_PATH_RE = /^[A-Za-z0-9_.@/-]+$/;
const RUN_AT = new Set(['document_start', 'document_end', 'document_idle']);
const WORLDS = new Set(['USER_SCRIPT', 'MAIN']);
const LIMITS = {
  name: 120,
  shortName: 40,
  tagline: 300,
  description: 6000,
  sites: 40,
  matches: 80,
  files: 250,
  fileChars: 700000,
  totalChars: 3000000,
  contentScripts: 40,
  backgroundScripts: 20,
};

function isPlainObject(v) {
  return !!v && typeof v === 'object' && !Array.isArray(v);
}

function text(v, max) {
  if (typeof v !== 'string') return '';
  const trimmed = v.trim();
  return trimmed.length > max ? trimmed.slice(0, max) : trimmed;
}

function optionalText(v, max) {
  if (v === undefined || v === null) return '';
  return text(String(v), max);
}

function asList(value) {
  if (Array.isArray(value)) return value;
  if (typeof value === 'string') return value.split(/[\n,]+/);
  return [];
}

function normalizeSites(value) {
  const seen = new Set();
  const out = [];
  for (const raw of asList(value)) {
    const site = String(raw || '').trim().toLowerCase();
    if (!site) continue;
    if (site.length > 200 || !HOST_RE.test(site)) {
      return { ok: false, error: `Invalid site: "${site.slice(0, 80)}". Use a host name only, for example dash.rtelogs.com.` };
    }
    if (seen.has(site)) continue;
    seen.add(site);
    out.push(site);
    if (out.length > LIMITS.sites) return { ok: false, error: `Too many sites (limit ${LIMITS.sites}).` };
  }
  return { ok: true, value: out };
}

function defaultMatches(sites) {
  return sites.map((site) => `https://${site}/*`);
}

function normalizeMatches(value, sites) {
  const raw = asList(value);
  const source = raw.length ? raw : defaultMatches(sites);
  return normalizeMatchList(source);
}

function normalizeMatchList(source) {
  const seen = new Set();
  const out = [];
  for (const item of asList(source)) {
    const match = String(item || '').trim();
    if (!match) continue;
    if (match.length > 300 || !MATCH_RE.test(match)) {
      return {
        ok: false,
        error: `Invalid match pattern: "${match.slice(0, 100)}". Example: https://dash.rtelogs.com/*`,
      };
    }
    if (seen.has(match)) continue;
    seen.add(match);
    out.push(match);
    if (out.length > LIMITS.matches) return { ok: false, error: `Too many match patterns (limit ${LIMITS.matches}).` };
  }
  return { ok: true, value: out };
}

function normalizePath(value, field) {
  if (value === undefined || value === null || value === '') return { ok: true, value: null };
  if (typeof value !== 'string') return { ok: false, error: `${field} must be a relative file path.` };
  const raw = value.trim().replace(/\\/g, '/');
  if (!raw) return { ok: true, value: null };
  const clean = raw.replace(/^\.\//, '');
  if (
    clean.length > 300 ||
    !SAFE_PATH_RE.test(clean) ||
    clean.startsWith('/') ||
    clean.split('/').some((part) => !part || part === '.' || part === '..')
  ) {
    return { ok: false, error: `${field} must be a safe relative path without "..".` };
  }
  return { ok: true, value: clean };
}

function normalizeFileList(value, field) {
  if (value === undefined || value === null) return { ok: true, value: [] };
  if (!Array.isArray(value)) return { ok: false, error: `${field} must be an array of file paths.` };
  if (value.length > LIMITS.files) return { ok: false, error: `${field} has too many entries.` };
  const out = [];
  const seen = new Set();
  for (const item of value) {
    const check = normalizePath(item, field);
    if (!check.ok) return check;
    if (!check.value) continue;
    if (seen.has(check.value)) continue;
    seen.add(check.value);
    out.push(check.value);
  }
  return { ok: true, value: out };
}

function normalizeFiles(input) {
  if (!isPlainObject(input)) return { ok: false, error: 'files must be an object that maps file paths to source text.' };
  const entries = Object.entries(input);
  if (entries.length > LIMITS.files) return { ok: false, error: `Too many files (limit ${LIMITS.files}).` };
  const out = {};
  let total = 0;
  for (const [rawPath, rawText] of entries) {
    const check = normalizePath(rawPath, 'File path');
    if (!check.ok) return check;
    if (!check.value) continue;
    if (typeof rawText !== 'string') {
      return { ok: false, error: `File "${check.value}" must be text. Use a text source file.` };
    }
    if (rawText.length > LIMITS.fileChars) {
      return { ok: false, error: `File "${check.value}" is too large (limit ${LIMITS.fileChars} chars).` };
    }
    total += rawText.length;
    if (total > LIMITS.totalChars) {
      return { ok: false, error: `Tool source is too large (limit ${LIMITS.totalChars} chars).` };
    }
    out[check.value] = rawText;
  }
  return { ok: true, value: out };
}

function validateContentScripts(input, { files, sites }) {
  if (input === undefined || input === null) return { ok: true, value: [] };
  if (!Array.isArray(input)) return { ok: false, error: 'contentScripts must be an array.' };
  if (input.length > LIMITS.contentScripts) {
    return { ok: false, error: `Too many content scripts (limit ${LIMITS.contentScripts}).` };
  }
  const out = [];
  for (let i = 0; i < input.length; i += 1) {
    const raw = input[i];
    if (!isPlainObject(raw)) return { ok: false, error: `contentScripts[${i}] must be an object.` };
    const matchesCheck = raw.matches && raw.matches.length
      ? normalizeMatchList(raw.matches)
      : normalizeMatches([], sites);
    if (!matchesCheck.ok) return { ok: false, error: `contentScripts[${i}]: ${matchesCheck.error}` };
    if (!matchesCheck.value.length) {
      return { ok: false, error: `contentScripts[${i}] needs at least one match pattern or site.` };
    }
    const jsCheck = normalizeFileList(raw.js, `contentScripts[${i}].js`);
    if (!jsCheck.ok) return jsCheck;
    const cssCheck = normalizeFileList(raw.css, `contentScripts[${i}].css`);
    if (!cssCheck.ok) return cssCheck;
    if (!jsCheck.value.length && !cssCheck.value.length) {
      return { ok: false, error: `contentScripts[${i}] needs at least one js or css file.` };
    }
    for (const rel of [...jsCheck.value, ...cssCheck.value]) {
      if (!(rel in files)) {
        return { ok: false, error: `contentScripts[${i}] references missing file "${rel}".` };
      }
    }
    out.push({
      matches: matchesCheck.value,
      js: jsCheck.value,
      css: cssCheck.value,
      runAt: RUN_AT.has(raw.runAt) ? raw.runAt : 'document_idle',
      world: WORLDS.has(raw.world) ? raw.world : 'USER_SCRIPT',
    });
  }
  return { ok: true, value: out };
}

function validateTool(input, { idOverride = null, existing = null } = {}) {
  if (!isPlainObject(input)) return { ok: false, error: 'Tool must be an object.' };

  const id = String(idOverride || input.id || '').trim();
  if (!id) return { ok: false, error: 'Tool id is required.' };
  if (!ID_RE.test(id)) {
    return { ok: false, error: 'Tool id must start with a letter or digit and use only lowercase letters, digits, _ or - (max 64 chars).' };
  }

  const name = text(input.name, LIMITS.name);
  if (!name) return { ok: false, error: 'Tool name is required.' };

  const sitesCheck = normalizeSites(input.sites);
  if (!sitesCheck.ok) return sitesCheck;
  const sites = sitesCheck.value;

  const matchesCheck = normalizeMatches(input.matches, sites);
  if (!matchesCheck.ok) return matchesCheck;

  const filesCheck = normalizeFiles(isPlainObject(input.files) ? input.files : {});
  if (!filesCheck.ok) return filesCheck;
  let files = filesCheck.value;

  const legacyCode = typeof input.code === 'string' ? input.code : '';
  const legacyCss = typeof input.css === 'string' ? input.css : '';
  let rawContentScripts = input.contentScripts;
  if (!Object.keys(files).length && (legacyCode.trim() || legacyCss.trim())) {
    const base = `tools/${id}`;
    files = {};
    const jsPath = legacyCode.trim() ? `${base}/content.js` : null;
    const cssPath = legacyCss.trim() ? `${base}/content.css` : null;
    if (jsPath) files[jsPath] = legacyCode;
    if (cssPath) files[cssPath] = legacyCss;
    if (!Array.isArray(rawContentScripts) || !rawContentScripts.length) {
      rawContentScripts = [{
        matches: matchesCheck.value.length ? matchesCheck.value : defaultMatches(sites),
        js: jsPath ? [jsPath] : [],
        css: cssPath ? [cssPath] : [],
        runAt: RUN_AT.has(input.runAt) ? input.runAt : 'document_idle',
        world: WORLDS.has(input.world) ? input.world : 'USER_SCRIPT',
      }];
    }
  }
  if (!Object.keys(files).length) {
    return { ok: false, error: 'A tool needs source files. Add code files or upload a source package.' };
  }

  const contentCheck = validateContentScripts(rawContentScripts, { files, sites });
  if (!contentCheck.ok) return contentCheck;
  const contentScripts = contentCheck.value;

  const bgCheck = normalizeFileList(input.backgroundScripts, 'backgroundScripts');
  if (!bgCheck.ok) return bgCheck;
  if (bgCheck.value.length > LIMITS.backgroundScripts) {
    return { ok: false, error: `Too many background scripts (limit ${LIMITS.backgroundScripts}).` };
  }
  for (const rel of bgCheck.value) {
    if (!(rel in files)) {
      return { ok: false, error: `backgroundScripts references missing file "${rel}".` };
    }
  }

  const popupCheck = normalizePath(input.popup, 'popup');
  if (!popupCheck.ok) return popupCheck;
  if (popupCheck.value && !(popupCheck.value in files)) {
    return { ok: false, error: `popup references missing file "${popupCheck.value}".` };
  }

  const dnrCheck = normalizePath(input.declarativeNetRequestRules, 'declarativeNetRequestRules');
  if (!dnrCheck.ok) return dnrCheck;
  if (dnrCheck.value) {
    if (!(dnrCheck.value in files)) {
      return { ok: false, error: `declarativeNetRequestRules references missing file "${dnrCheck.value}".` };
    }
    try {
      const parsed = JSON.parse(files[dnrCheck.value]);
      if (!Array.isArray(parsed)) throw new Error('not an array');
    } catch {
      return { ok: false, error: `declarativeNetRequestRules file "${dnrCheck.value}" must contain a JSON array.` };
    }
  }

  const folderCheck = normalizePath(input.folder, 'folder');
  if (!folderCheck.ok) return folderCheck;

  if (!contentScripts.length && !bgCheck.value.length && !popupCheck.value) {
    return { ok: false, error: 'A tool needs at least one content script, background script, or popup.' };
  }

  const color = typeof input.color === 'string' && /^#[0-9a-fA-F]{3,8}$/.test(input.color.trim())
    ? input.color.trim()
    : '#2e7d32';
  const icon = /^[a-z0-9-]+$/i.test(String(input.icon || '').trim())
    ? String(input.icon).trim().slice(0, 40)
    : 'wrench';

  return {
    ok: true,
    value: {
      id,
      name,
      shortName: text(input.shortName, LIMITS.shortName) || name.slice(0, LIMITS.shortName),
      tagline: text(input.tagline, LIMITS.tagline) || name,
      description: optionalText(input.description, LIMITS.description),
      sites,
      matches: matchesCheck.value,
      icon,
      color,
      auto: input.auto !== false,
      optIn: input.optIn === true,
      hidden: input.hidden === true,
      builtIn: input.builtIn === true,
      maintenance: optionalText(input.maintenance, 60) || null,
      folder: folderCheck.value,
      popup: popupCheck.value,
      version: optionalText(input.version, 40),
      runtime: 'remote',
      contentScripts,
      backgroundScripts: bgCheck.value,
      declarativeNetRequestRules: dnrCheck.value,
      files,
    },
  };
}

function emptyState() {
  return { schema: 2, revision: 0, updatedAt: null, tools: [] };
}

let cache = null;

function seedState() {
  const tools = [];
  for (const seed of SEED_TOOLS) {
    const check = validateTool(seed, { existing: { runtime: 'remote' } });
    if (!check.ok) {
      console.error(`[tools] seed tool "${seed && seed.id}" is invalid: ${check.error}`);
      continue;
    }
    tools.push({ ...check.value, updatedAt: null });
  }
  return { ...emptyState(), tools };
}

function ensureDataDir() {
  if (!fs.existsSync(DATA_DIR)) fs.mkdirSync(DATA_DIR, { recursive: true });
}

function normalizeState(input) {
  if (!isPlainObject(input) || input.schema !== 2) return seedState();
  const tools = [];
  const seen = new Set();
  for (const raw of Array.isArray(input.tools) ? input.tools : []) {
    if (!isPlainObject(raw)) continue;
    const check = validateTool(raw, { existing: raw });
    if (!check.ok) {
      console.warn(`[tools] dropped invalid tool "${raw && raw.id ? raw.id : '?'}": ${check.error}`);
      continue;
    }
    if (seen.has(check.value.id)) continue;
    seen.add(check.value.id);
    tools.push({
      ...check.value,
      updatedAt: typeof raw.updatedAt === 'string' ? raw.updatedAt : null,
    });
  }
  return {
    schema: 2,
    revision: Number.isFinite(input.revision) ? input.revision : 0,
    updatedAt: typeof input.updatedAt === 'string' ? input.updatedAt : null,
    tools,
  };
}

function load() {
  if (cache) return cache;
  ensureDataDir();
  if (!fs.existsSync(TOOLS_FILE)) {
    cache = seedState();
    return cache;
  }
  try {
    cache = normalizeState(JSON.parse(fs.readFileSync(TOOLS_FILE, 'utf8')));
    return cache;
  } catch (e) {
    const backup = `${TOOLS_FILE}.corrupt-${Date.now()}`;
    try {
      fs.renameSync(TOOLS_FILE, backup);
      console.error(`[tools] tools.json was unreadable (${e.message}); moved to ${path.basename(backup)}`);
      recoveries.record({ file: 'tools.json', reason: e.message });
    } catch {}
    cache = seedState();
    return cache;
  }
}

function persist(next) {
  ensureDataDir();
  const saved = {
    schema: 2,
    revision: (load().revision || 0) + 1,
    updatedAt: new Date().toISOString(),
    tools: next,
  };
  const tmp = `${TOOLS_FILE}.tmp`;
  const fd = fs.openSync(tmp, 'w');
  try {
    fs.writeSync(fd, JSON.stringify(saved, null, 2), null, 'utf8');
    fs.fsyncSync(fd);
  } finally {
    fs.closeSync(fd);
  }
  fs.renameSync(tmp, TOOLS_FILE);
  cache = saved;
  return saved;
}

function get() {
  return load();
}

function list() {
  return load().tools;
}

function find(id) {
  return load().tools.find((tool) => tool.id === id) || null;
}

function publicTool(tool) {
  return tool;
}

function create(input) {
  const check = validateTool(input);
  if (!check.ok) return check;
  const state = load();
  if (state.tools.some((tool) => tool.id === check.value.id)) {
    return { ok: false, conflict: true, error: `Tool id already exists: ${check.value.id}` };
  }
  const tool = { ...check.value, updatedAt: new Date().toISOString() };
  const saved = persist([...state.tools, tool]);
  return { ok: true, tool: publicTool(tool), state: saved };
}

function update(id, input) {
  const state = load();
  const idx = state.tools.findIndex((tool) => tool.id === id);
  if (idx === -1) return { ok: false, notFound: true, error: 'Tool not found.' };
  const check = validateTool(input, { idOverride: id, existing: state.tools[idx] });
  if (!check.ok) return check;
  const tool = { ...check.value, updatedAt: new Date().toISOString() };
  const tools = state.tools.slice();
  tools[idx] = tool;
  const saved = persist(tools);
  return { ok: true, tool: publicTool(tool), state: saved };
}

function remove(id) {
  const state = load();
  const idx = state.tools.findIndex((tool) => tool.id === id);
  if (idx === -1) return { ok: false, notFound: true, error: 'Tool not found.' };
  const tools = state.tools.slice();
  const [removed] = tools.splice(idx, 1);
  const saved = persist(tools);
  return { ok: true, removed, state: saved };
}

function importTools(input) {
  const rawList = Array.isArray(input)
    ? input
    : isPlainObject(input) && Array.isArray(input.tools)
      ? input.tools
      : isPlainObject(input) && input.tool
        ? [input.tool]
        : isPlainObject(input)
          ? [input]
          : null;
  if (!rawList || !rawList.length) {
    return { ok: false, error: 'Upload a tool object, an array of tools, or { "tools": [...] }.' };
  }
  if (rawList.length > 200) return { ok: false, error: 'Too many tools in one upload (limit 200).' };

  const state = load();
  const byId = new Map(state.tools.map((tool) => [tool.id, tool]));
  const imported = [];
  for (const raw of rawList) {
    const existing = raw && byId.get(raw.id);
    const check = validateTool(raw, { existing });
    if (!check.ok) return { ok: false, error: `${raw && raw.id ? `Tool "${raw.id}": ` : ''}${check.error}` };
    const tool = { ...check.value, updatedAt: new Date().toISOString() };
    byId.set(tool.id, tool);
    imported.push(tool);
  }
  const saved = persist(Array.from(byId.values()));
  return { ok: true, tools: imported, state: saved };
}

// Full replace used by backup restore. Validates every tool before writing.
function restore(input) {
  const rawList = Array.isArray(input)
    ? input
    : isPlainObject(input) && Array.isArray(input.tools)
      ? input.tools
      : null;
  if (!rawList) return { ok: false, error: 'Backup tools must be an array or { tools: [...] }.' };
  if (rawList.length > 500) return { ok: false, error: 'Too many tools in backup (limit 500).' };
  const tools = [];
  const seen = new Set();
  for (const raw of rawList) {
    if (!isPlainObject(raw)) return { ok: false, error: 'Backup tool entries must be objects.' };
    const check = validateTool(raw, { existing: raw });
    if (!check.ok) {
      return { ok: false, error: `${raw.id ? `Tool "${raw.id}": ` : ''}${check.error}` };
    }
    if (seen.has(check.value.id)) continue;
    seen.add(check.value.id);
    tools.push({
      ...check.value,
      updatedAt: typeof raw.updatedAt === 'string' ? raw.updatedAt : new Date().toISOString(),
    });
  }
  const saved = persist(tools);
  return { ok: true, tools, state: saved };
}

module.exports = {
  TOOLS_FILE,
  validateTool,
  get,
  list,
  find,
  create,
  update,
  remove,
  importTools,
  restore,
};
