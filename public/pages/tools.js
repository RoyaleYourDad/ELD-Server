// Code Studio — the Tools page.
// One live editor instance per open tab (undo/scroll/selection survive switching),
// real folder tree, quick open, global search, diff, drafts, manifest-aware renames.

import {
  el, badge, button, createConfirm, emptyState, field, input, toast, toggle,
} from '../primitives.js';
import { api } from '../data/client.js';

const NEW_KEY = 'new';
const PREFS_KEY = 'studio.prefs.v1';
const DRAFT_PREFIX = 'studio.draft.v1.';
const MAX_VIEW_CACHE = 24;
const MAX_UPLOAD_BYTES = 2 * 1024 * 1024;
const TEXT_EXT = /\.(js|mjs|cjs|json|css|html?|md|txt|toml|yml|yaml|svg|csv|xml|map)$/i;
const ICON_CHOICES = ['wrench', 'truck', 'pin', 'fuel', 'compass', 'box', 'check', 'clock', 'map', 'copy', 'shield', 'bolt'];

// ---------------------------------------------------------------- tiny dom utils

const t = (s) => document.createTextNode(String(s == null ? '' : s));
const clamp = (n, a, b) => Math.max(a, Math.min(b, n));
const fmtBytes = (n) => (n < 1024 ? `${n} B` : n < 1048576 ? `${(n / 1024).toFixed(1)} KB` : `${(n / 1048576).toFixed(2)} MB`);
const relTime = (ms) => {
  const d = Date.now() - ms;
  if (d < 60000) return 'just now';
  if (d < 3600000) return `${Math.floor(d / 60000)}m ago`;
  if (d < 86400000) return `${Math.floor(d / 3600000)}h ago`;
  return `${Math.floor(d / 86400000)}d ago`;
};
const debounce = (fn, ms) => { let id = null; return (...a) => { clearTimeout(id); id = setTimeout(() => fn(...a), ms); }; };

const ICON_PATHS = {
  file: 'M6 2h8l4 4v16H6z M14 2v4h4',
  folder: 'M3 5h6l2 2h10v12H3z',
  folderOpen: 'M6 14l1.45-2.9A2 2 0 0 1 9.24 10H20a2 2 0 0 1 1.94 2.5l-1.55 6a2 2 0 0 1-1.94 1.5H4a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h3.93a2 2 0 0 1 1.66.9l.82 1.2a2 2 0 0 0 1.66.9H18a2 2 0 0 1 2 2v2',
  chevron: 'M9 6l6 6-6 6',
  js: 'M4 4h16v16H4z M9 9v6a2 2 0 0 1-4 0 M13 15a2 2 0 0 0 4 0c0-2-4-2-4-4a2 2 0 0 1 4 0',
  json: 'M8 4c-2 0-2 2-2 4s0 4-2 4c2 0 2 2 2 4s0 4 2 4 M16 4c2 0 2 2 2 4s0 4 2 4c-2 0-2 2-2 4s0 4-2 4',
  css: 'M4 4h16l-1.5 16L12 22l-6.5-2z M8 9h8l-.5 6-3.5 1-3.5-1',
  html: 'M8 6l-5 6 5 6 M16 6l5 6-5 6 M13 4l-2 16',
  md: 'M3 6h18v12H3z M6 15V9l3 3 3-3v6 M17 9v6 M15 13l2 2 2-2',
  lock: 'M6 11h12v9H6z M9 11V7a3 3 0 0 1 6 0v4',
  close: 'M6 6l12 12 M18 6L6 18',
  plus: 'M12 5v14 M5 12h14',
  upload: 'M12 16V4 M7 9l5-5 5 5 M4 20h16',
  download: 'M12 4v12 M7 11l5 5 5-5 M4 20h16',
  refresh: 'M20 12a8 8 0 1 1-2.3-5.6 M20 3v5h-5',
  search: 'M10 4a6 6 0 1 0 0 12 6 6 0 0 0 0-12z M15 15l6 6',
  command: 'M9 9h6v6H9z M9 9V6a3 3 0 1 0-3 3h3 M15 9V6a3 3 0 1 1 3 3h-3 M9 15v3a3 3 0 1 1-3-3h3 M15 15v3a3 3 0 1 0 3-3h-3',
  keyboard: 'M3 6h18v12H3z M7 10h.01 M11 10h.01 M15 10h.01 M7 14h10',
  sliders: 'M4 8h10 M18 8h2 M4 16h4 M12 16h8 M14 5v6 M8 13v6',
  save: 'M5 3h11l3 3v15H5z M8 3v5h7V3 M8 21v-7h8v7',
  revert: 'M4 10a8 8 0 1 1 2 6 M4 10V4m0 6h6',
  trash: 'M4 7h16 M9 7V4h6v3 M6 7l1 14h10l1-14 M10 11v6 M14 11v6',
  copy: 'M9 9h11v11H9z M5 15H4V4h11v1',
  rename: 'M4 20h16 M6 16l10-10 2 2-10 10-3 1z',
  diff: 'M8 3v18 M16 3v18 M3 8h5 M3 16h5 M16 8h5 M16 16h5',
  eye: 'M2 12s4-7 10-7 10 7 10 7-4 7-10 7-10-7-10-7z M12 9a3 3 0 1 0 0 6 3 3 0 0 0 0-6z',
  menu: 'M4 7h16 M4 12h16 M4 17h16',
  check: 'M4 12l5 5L20 6',
  warn: 'M12 3L2 21h20z M12 10v5 M12 18h.01',
  tool: 'M14 6a4 4 0 0 0-5.6 5.6L3 17l4 4 5.4-5.4A4 4 0 0 0 18 10l-3-1-1-3z',
  external: 'M14 4h6v6 M20 4l-9 9 M18 13v7H4V6h7',
};

function iconSvg(name, size = 15, cls = '') {
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.setAttribute('width', size);
  svg.setAttribute('height', size);
  svg.setAttribute('fill', 'none');
  svg.setAttribute('stroke', 'currentColor');
  svg.setAttribute('stroke-width', '1.7');
  svg.setAttribute('stroke-linecap', 'round');
  svg.setAttribute('stroke-linejoin', 'round');
  svg.setAttribute('aria-hidden', 'true');
  if (cls) svg.setAttribute('class', cls);
  const p = document.createElementNS('http://www.w3.org/2000/svg', 'path');
  p.setAttribute('d', ICON_PATHS[name] || ICON_PATHS.file);
  svg.appendChild(p);
  return svg;
}

function fileIcon(path) {
  const n = path.toLowerCase();
  if (n.endsWith('.js') || n.endsWith('.mjs')) return 'js';
  if (n.endsWith('.json')) return 'json';
  if (n.endsWith('.css')) return 'css';
  if (n.endsWith('.html') || n.endsWith('.htm')) return 'html';
  if (n.endsWith('.md')) return 'md';
  return 'file';
}

function iconBtn(name, label, onClick, extra = {}) {
  const b = el('button', {
    class: `studio-iconbtn${extra.active ? ' is-active' : ''}`,
    attrs: { type: 'button', 'aria-label': label, title: label, ...(extra.attrs || {}) },
  }, iconSvg(name, extra.size || 15));
  if (extra.text) b.appendChild(el('span', { class: 'studio-iconbtn-text', text: extra.text }));
  if (extra.disabled) b.disabled = true;
  b.addEventListener('click', onClick);
  return b;
}

// ---------------------------------------------------------------- fuzzy matching

function fuzzy(query, text) {
  if (!query) return { score: 0, indices: [] };
  const q = query.toLowerCase();
  const s = text.toLowerCase();
  let qi = 0, score = 0, streak = 0;
  const indices = [];
  for (let i = 0; i < s.length && qi < q.length; i += 1) {
    if (s[i] === q[qi]) {
      indices.push(i);
      streak += 1;
      score += 2 + streak * 2;
      if (i === 0 || '/._-'.includes(s[i - 1])) score += 8;
      qi += 1;
    } else streak = 0;
  }
  if (qi < q.length) return null;
  score -= Math.floor((text.length - indices[indices.length - 1]) / 4);
  return { score, indices };
}

function markMatches(text, indices) {
  const frag = document.createDocumentFragment();
  const set = new Set(indices);
  let buf = '', marked = false;
  const flush = () => {
    if (!buf) return;
    if (marked) { const m = document.createElement('mark'); m.textContent = buf; frag.appendChild(m); }
    else frag.appendChild(t(buf));
    buf = '';
  };
  for (let i = 0; i < text.length; i += 1) {
    const isMark = set.has(i);
    if (isMark !== marked) { flush(); marked = isMark; }
    buf += text[i];
  }
  flush();
  return frag;
}

// ---------------------------------------------------------------- draft model

function manifestOf(tool) {
  return {
    contentScripts: Array.isArray(tool.contentScripts) ? tool.contentScripts : [],
    backgroundScripts: Array.isArray(tool.backgroundScripts) ? tool.backgroundScripts : [],
    popup: tool.popup || null,
    declarativeNetRequestRules: tool.declarativeNetRequestRules || null,
  };
}

function draftFromTool(tool) {
  return {
    key: tool.id, isNew: false,
    id: tool.id,
    name: tool.name || '', shortName: tool.shortName || '',
    tagline: tool.tagline || '', description: tool.description || '',
    sitesText: Array.isArray(tool.sites) ? tool.sites.join(', ') : '',
    icon: tool.icon || 'wrench', color: tool.color || '#2f6bff',
    auto: tool.auto !== false, optIn: !!tool.optIn, hidden: !!tool.hidden,
    builtIn: !!tool.builtIn, maintenance: tool.maintenance || '',
    version: tool.version || '1.0.0', folder: tool.folder || `tools/${tool.id}`,
    files: { ...(tool.files || {}) },
    manifestText: JSON.stringify(manifestOf(tool), null, 2),
    restored: false, restoredAt: null,
  };
}

function emptyDraft() {
  return {
    key: NEW_KEY, isNew: true,
    id: 'new-tool', name: '', shortName: '', tagline: '', description: '',
    sitesText: 'dash.rtelogs.com', icon: 'wrench', color: '#2f6bff',
    auto: true, optIn: false, hidden: false, builtIn: false, maintenance: '',
    version: '1.0.0', folder: 'tools/new-tool',
    files: { 'tools/new-tool/content.js': "// New tool — runs on the sites listed in Properties.\nconsole.log('tool loaded');\n" },
    manifestText: JSON.stringify({
      contentScripts: [{ matches: ['https://dash.rtelogs.com/*'], js: ['tools/new-tool/content.js'], css: [], runAt: 'document_idle', world: 'USER_SCRIPT' }],
      backgroundScripts: [], popup: null, declarativeNetRequestRules: null,
    }, null, 2),
    restored: false, restoredAt: null,
  };
}

const META_FIELDS = ['id', 'name', 'shortName', 'tagline', 'description', 'sitesText', 'icon', 'color', 'auto', 'optIn', 'hidden', 'builtIn', 'maintenance', 'version', 'folder'];
const DRAFT_STRINGS = ['id', 'name', 'shortName', 'tagline', 'description', 'sitesText', 'icon', 'color', 'maintenance', 'version', 'folder', 'manifestText'];
const DRAFT_BOOLEANS = ['auto', 'optIn', 'hidden', 'builtIn'];
function cleanDraftShape(merged, fallback) {
  for (const k of DRAFT_STRINGS) {
    if (typeof merged[k] !== 'string') merged[k] = typeof fallback[k] === 'string' ? fallback[k] : '';
  }
  for (const k of DRAFT_BOOLEANS) {
    if (typeof merged[k] !== 'boolean') merged[k] = typeof fallback[k] === 'boolean' ? fallback[k] : false;
  }
  const files = merged.files && typeof merged.files === 'object' && !Array.isArray(merged.files) ? merged.files : {};
  const cleanFiles = {};
  for (const [p, v] of Object.entries(files)) if (typeof v === 'string') cleanFiles[p] = v;
  merged.files = cleanFiles;
  return merged;
}
function metaSig(d) { const o = {}; for (const k of META_FIELDS) o[k] = d[k]; return JSON.stringify(o); }
function snapshotOf(d) { return { meta: metaSig(d), manifest: d.manifestText, files: { ...d.files } }; }

function payloadFromDraft(d) {
  let manifest;
  try { manifest = JSON.parse(d.manifestText || '{}'); }
  catch (err) { throw new Error(`tool.json is not valid JSON: ${err.message}`); }
  if (!manifest || typeof manifest !== 'object' || Array.isArray(manifest)) throw new Error('tool.json must be a JSON object.');
  if (!d.id || !/^[a-z0-9][a-z0-9_-]{0,63}$/.test(d.id)) throw new Error('Tool id must be lowercase letters, digits, _ or - (max 64).');
  if (!d.name.trim()) throw new Error('Tool name is required (Properties panel).');
  return {
    id: d.id, name: d.name.trim(), shortName: d.shortName.trim(), tagline: d.tagline.trim(),
    description: d.description, sites: d.sitesText.split(/[,\n]+/).map((s) => s.trim()).filter(Boolean),
    icon: d.icon, color: d.color, auto: d.auto, optIn: d.optIn, hidden: d.hidden, builtIn: d.builtIn,
    maintenance: d.maintenance.trim() || null, version: d.version.trim() || '1.0.0',
    folder: d.folder.trim() || `tools/${d.id}`, files: { ...d.files },
    contentScripts: Array.isArray(manifest.contentScripts) ? manifest.contentScripts : [],
    backgroundScripts: Array.isArray(manifest.backgroundScripts) ? manifest.backgroundScripts : [],
    popup: manifest.popup || null,
    declarativeNetRequestRules: manifest.declarativeNetRequestRules || null,
  };
}

function starterFor(path) {
  const n = path.toLowerCase();
  if (n.endsWith('.json')) return '{}\n';
  if (n.endsWith('.css')) return `/* ${path.split('/').pop()} */\n`;
  if (n.endsWith('.html') || n.endsWith('.htm')) return '<!doctype html>\n<html>\n<head>\n  <meta charset="utf-8">\n  <title>Popup</title>\n</head>\n<body>\n  \n</body>\n</html>\n';
  if (n.endsWith('.md')) return `# ${path.split('/').pop().replace(/\.md$/i, '')}\n`;
  if (n.endsWith('.js')) return `// ${path.split('/').pop()}\n`;
  return '';
}

function normalizePath(p) {
  const clean = String(p || '').replace(/\\/g, '/').replace(/^\/+/, '').trim();
  const parts = [];
  for (const seg of clean.split('/')) {
    if (!seg || seg === '.') continue;
    if (seg === '..') return null;
    parts.push(seg);
  }
  return parts.length ? parts.join('/') : null;
}

// ---------------------------------------------------------------- mount

export function mount() {
  let alive = true;

  const prefs = (() => {
    try { return JSON.parse(localStorage.getItem(PREFS_KEY) || '{}') || {}; } catch { return {}; }
  })();
  const savePrefs = debounce(() => {
    try {
      localStorage.setItem(PREFS_KEY, JSON.stringify({
        explorerWidth: state.explorerWidth, collapsed: state.collapsed,
        expanded: [...state.expanded], confirmSaves: state.confirmSaves,
        recent: state.recent.slice(0, 12),
      }));
    } catch {}
  }, 250);

  const state = {
    tools: [], revision: null, loading: true, loadError: null, saving: false,
    drafts: new Map(), snapshots: new Map(),
    tabs: [], activeTabKey: null, activeToolKey: null,
    expanded: new Set(Array.isArray(prefs.expanded) ? prefs.expanded : []),
    explorerWidth: clamp(Number(prefs.explorerWidth) || 280, 200, 480),
    collapsed: !!prefs.collapsed,
    confirmSaves: prefs.confirmSaves !== false,
    recent: Array.isArray(prefs.recent) ? prefs.recent : [],
    editorApi: null, fallback: false,
    views: new Map(),          // tabKey -> { handle, mountEl, order }
    viewOrder: 0,
    cursor: new Map(),         // tabKey -> {line,col,selected}
    diffMode: false, diffHandle: null,
    readOnly: false,
    serverTree: null, serverTreeError: null, serverFiles: new Map(), serverBulk: null,
    propertiesOpen: false,
    saveError: null, remoteChanged: false,
    undo: null,
    focusNode: null,
  };

  // ---------------------------------------------------------------- root layout

  const undoHost = el('div', { class: 'studio-undo', attrs: { role: 'status' } });
  const toolbarHost = el('div', { class: 'studio-toolbar', attrs: { role: 'toolbar', 'aria-label': 'Studio actions' } });
  const explorerHost = el('aside', { class: 'studio-explorer', attrs: { 'aria-label': 'File explorer' } });
  const resizer = el('div', { class: 'studio-resizer', attrs: { role: 'separator', 'aria-orientation': 'vertical', 'aria-label': 'Resize explorer', tabindex: '0' } });
  const tabsHost = el('div', { class: 'studio-tabs', attrs: { role: 'tablist', 'aria-label': 'Open files' } });
  const crumbHost = el('div', { class: 'studio-crumbs', attrs: { 'aria-hidden': 'true' } });
  const editorHost = el('div', { class: 'studio-editor-host' });
  const diffHost = el('div', { class: 'studio-diff-host', attrs: { hidden: '' } });
  const saveBarHost = el('div', { class: 'studio-savebar', attrs: { role: 'status', 'aria-live': 'polite', hidden: '' } });
  const statusHost = el('div', { class: 'studio-statusbar' });
  const propsHost = el('aside', { class: 'studio-props', attrs: { 'aria-label': 'Tool properties', hidden: '' } });
  const editorCol = el('section', { class: 'studio-editor-col' }, tabsHost, crumbHost, editorHost, diffHost, saveBarHost, statusHost);
  const grid = el('div', { class: 'studio-grid' }, explorerHost, resizer, editorCol, propsHost);
  const frame = el('div', { class: 'studio-frame' }, toolbarHost, undoHost, grid);
  const root = el('div', { class: 'studio-page', dataset: { page: 'tools' } }, frame);

  // ---------------------------------------------------------------- drafts

  function ensureDraft(key) {
    if (state.drafts.has(key)) return state.drafts.get(key);
    let d;
    if (key === NEW_KEY) d = emptyDraft();
    else {
      const tool = state.tools.find((x) => x.id === key);
      if (!tool) return null;
      d = draftFromTool(tool);
    }
    const stored = readDraftStorage(key);
    if (stored) {
      const serverAt = key === NEW_KEY ? 0 : Date.parse((state.tools.find((x) => x.id === key) || {}).updatedAt || 0) || 0;
      if (stored.at > serverAt) {
        const base = d;
        d = cleanDraftShape({ ...base, ...stored.draft, key, restored: true, restoredAt: stored.at }, base);
      } else clearDraftStorage(key);
    }
    state.drafts.set(key, d);
    if (key !== NEW_KEY && !state.snapshots.has(key)) {
      const tool = state.tools.find((x) => x.id === key);
      if (tool) state.snapshots.set(key, snapshotOf(draftFromTool(tool)));
    }
    return d;
  }

  function readDraftStorage(key) {
    try {
      const raw = JSON.parse(localStorage.getItem(DRAFT_PREFIX + key) || 'null');
      if (raw && raw.v === 1 && raw.draft && typeof raw.at === 'number') return raw;
    } catch {}
    return null;
  }
  function clearDraftStorage(key) { try { localStorage.removeItem(DRAFT_PREFIX + key); } catch {} }
  const flushDraft = (key) => {
    const d = state.drafts.get(key);
    if (!d) return;
    if (!isToolDirty(key) && !d.isNew) { clearDraftStorage(key); return; }
    try { localStorage.setItem(DRAFT_PREFIX + key, JSON.stringify({ v: 1, at: Date.now(), draft: d })); } catch {}
  };
  const scheduleDraft = debounce((key) => flushDraft(key), 600);
  function flushAllDrafts() { for (const key of state.drafts.keys()) flushDraft(key); }

  function isToolDirty(key) {
    const d = state.drafts.get(key);
    if (!d) return false;
    if (d.isNew) return true;
    const snap = state.snapshots.get(key);
    if (!snap) return true;
    if (metaSig(d) !== snap.meta || d.manifestText !== snap.manifest) return true;
    const pk = Object.keys(snap.files), nk = Object.keys(d.files);
    if (pk.length !== nk.length) return true;
    for (const k of nk) if (!(k in snap.files) || snap.files[k] !== d.files[k]) return true;
    return false;
  }
  function anyDirty() { for (const key of state.drafts.keys()) if (isToolDirty(key)) return true; return false; }
  function dirtyFiles(key) {
    const d = state.drafts.get(key), snap = state.snapshots.get(key);
    if (!d) return { added: [], removed: [], changed: [], meta: false, manifest: false };
    if (!snap) return { added: Object.keys(d.files), removed: [], changed: [], meta: true, manifest: true };
    const added = Object.keys(d.files).filter((p) => !(p in snap.files));
    const removed = Object.keys(snap.files).filter((p) => !(p in d.files));
    const changed = Object.keys(d.files).filter((p) => p in snap.files && snap.files[p] !== d.files[p]);
    return { added, removed, changed, meta: metaSig(d) !== snap.meta, manifest: d.manifestText !== snap.manifest };
  }
  function isFileDirty(toolKey, path) {
    const d = state.drafts.get(toolKey), snap = state.snapshots.get(toolKey);
    if (!d) return false;
    if (path === 'tool.json' && !d.files['tool.json']) return !snap || d.manifestText !== snap.manifest;
    if (!snap) return true;
    return !(path in snap.files) || snap.files[path] !== d.files[path];
  }

  // ---------------------------------------------------------------- catalog

  async function loadCatalog({ preserveSelection = true } = {}) {
    state.loading = true; state.loadError = null; paintExplorer();
    try {
      const res = await api.tools.list();
      if (!alive) return;
      state.tools = Array.isArray(res.tools) ? res.tools : [];
      state.revision = Number.isFinite(res.revision) ? res.revision : null;
      for (const tool of state.tools) {
        const fresh = draftFromTool(tool);
        state.snapshots.set(tool.id, snapshotOf(fresh));
        if (!state.drafts.has(tool.id) || !isToolDirty(tool.id)) {
          const restored = readDraftStorage(tool.id);
          if (restored && restored.at > (Date.parse(tool.updatedAt || 0) || 0)) {
            state.drafts.set(tool.id, cleanDraftShape({ ...fresh, ...restored.draft, key: tool.id, restored: true, restoredAt: restored.at }, fresh));
          } else {
            if (restored) clearDraftStorage(tool.id);
            state.drafts.set(tool.id, fresh);
          }
          syncViewsForTool(tool.id);
        }
      }
      for (const key of [...state.drafts.keys()]) {
        if (key !== NEW_KEY && !state.tools.some((x) => x.id === key)) {
          state.drafts.delete(key); state.snapshots.delete(key);
          closeTabsForTool(key);
        }
      }
      if (!preserveSelection || !state.activeToolKey) {
        const first = state.tools[0];
        state.activeToolKey = first ? first.id : (state.drafts.has(NEW_KEY) ? NEW_KEY : null);
        if (first) {
          state.expanded.add(`tool:${first.id}`);
          const firstFile = Object.keys(first.files || {}).sort()[0];
          if (firstFile && !state.tabs.length) openFile(first.id, firstFile);
        }
      }
      state.remoteChanged = false;
      state.loading = false;
      paintAll();
    } catch (err) {
      if (!alive) return;
      state.loading = false;
      state.loadError = err && err.message ? err.message : 'Could not load tools.';
      paintAll();
    }
  }

  function syncViewsForTool(toolKey) {
    const d = state.drafts.get(toolKey);
    if (!d) return;
    for (const tab of state.tabs) {
      if (tab.toolKey !== toolKey || tab.server) continue;
      const entry = state.views.get(tab.key);
      if (!entry) continue;
      const next = tabContent(tab);
      if (entry.handle.getDoc() !== next) entry.handle.setDoc(next);
    }
  }

  // ---------------------------------------------------------------- tabs & views

  const tabKeyFor = (toolKey, path, server = false) => `${server ? 'srv' : toolKey}::${path}`;

  function activeTab() { return state.tabs.find((x) => x.key === state.activeTabKey) || null; }
  function activeToolKey() {
    const tab = activeTab();
    return state.activeToolKey || (tab && !tab.server ? tab.toolKey : null);
  }
  function activeDraft() { const k = activeToolKey(); return k ? ensureDraft(k) : null; }

  function tabContent(tab) {
    if (!tab) return '';
    if (tab.server) return state.serverFiles.get(tab.path) || '';
    const d = state.drafts.get(tab.toolKey);
    if (!d) return '';
    if (tab.virtual === 'manifest') return d.manifestText;
    return d.files[tab.path] == null ? '' : d.files[tab.path];
  }

  function tabReadOnly(tab) {
    if (!tab) return true;
    return tab.server || state.readOnly;
  }

  function openFile(toolKey, path, goto = null) {
    const d = ensureDraft(toolKey);
    if (!d) return;
    const virtual = path === 'tool.json' && !(path in d.files) ? 'manifest' : null;
    const key = tabKeyFor(toolKey, path);
    let tab = state.tabs.find((x) => x.key === key);
    if (!tab) {
      tab = { key, toolKey, path, server: false, virtual };
      state.tabs.push(tab);
    }
    state.activeToolKey = toolKey;
    state.expanded.add(`tool:${toolKey}`);
    expandAncestors(toolKey, path);
    activateTab(key, { goto });
    rememberRecent({ toolKey, path, server: false });
  }

  async function openServerFile(path, goto = null) {
    const key = tabKeyFor('srv', path, true);
    let tab = state.tabs.find((x) => x.key === key);
    if (!tab) { tab = { key, toolKey: null, path, server: true }; state.tabs.push(tab); }
    activateTab(key);
    rememberRecent({ toolKey: null, path, server: true });
    if (!state.serverFiles.has(path)) {
      paintEditorLoading(path);
      try {
        const res = await api.request('/source/file', { query: { path } });
        if (!alive) return;
        state.serverFiles.set(path, typeof res.content === 'string' ? res.content : '');
      } catch (err) {
        if (!alive) return;
        state.serverFiles.set(path, `// Could not read ${path}\n// ${err && err.message ? err.message : 'Request failed.'}\n`);
        toast(err && err.message ? err.message : 'Could not read server file.', { kind: 'danger' });
      }
      const entry = state.views.get(key);
      if (entry) entry.handle.setDoc(state.serverFiles.get(path));
      else if (state.activeTabKey === key) mountActive();
    }
    if (goto) gotoActive(goto);
  }

  function rememberRecent(item) {
    const id = item.server ? `srv::${item.path}` : `${item.toolKey}::${item.path}`;
    state.recent = [item, ...state.recent.filter((r) => (r.server ? `srv::${r.path}` : `${r.toolKey}::${r.path}`) !== id)].slice(0, 12);
    savePrefs();
  }

  function expandAncestors(toolKey, path) {
    const parts = path.split('/');
    let acc = '';
    for (let i = 0; i < parts.length - 1; i += 1) {
      acc = acc ? `${acc}/${parts[i]}` : parts[i];
      state.expanded.add(`dir:${toolKey}/${acc}`);
    }
  }

  function activateTab(key, { goto = null } = {}) {
    state.activeTabKey = key;
    state.diffMode = false;
    const tab = activeTab();
    if (tab && !tab.server) state.activeToolKey = tab.toolKey;
    paintTabs(); paintCrumbs(); paintToolbar(); mountActive(); paintSaveBar(); paintStatus(); paintExplorerSelection();
    if (goto) gotoActive(goto);
  }

  function gotoActive({ line, col = 1, len = 0 }) {
    const tab = activeTab();
    if (!tab) return;
    const entry = state.views.get(tab.key);
    if (entry) entry.handle.goto(line, col, len);
  }

  function closeTab(key) {
    const idx = state.tabs.findIndex((x) => x.key === key);
    if (idx === -1) return;
    const [tab] = state.tabs.splice(idx, 1);
    destroyView(key);
    state.cursor.delete(key);
    if (state.activeTabKey === key) {
      const next = state.tabs[Math.min(idx, state.tabs.length - 1)] || null;
      state.activeTabKey = next ? next.key : null;
      if (next && !next.server) state.activeToolKey = next.toolKey;
      state.diffMode = false;
      mountActive();
    }
    paintTabs(); paintCrumbs(); paintToolbar(); paintSaveBar(); paintStatus(); paintExplorerSelection();
    if (tab && !tab.server) paintTreeDirty(tab.toolKey);
  }

  function closeTabsForTool(toolKey) {
    for (const tab of state.tabs.filter((x) => x.toolKey === toolKey)) closeTab(tab.key);
  }

  function destroyView(key) {
    const entry = state.views.get(key);
    if (entry) { try { entry.handle.destroy(); } catch {} entry.mountEl.remove(); state.views.delete(key); }
  }

  function evictViews() {
    if (state.views.size <= MAX_VIEW_CACHE) return;
    const candidates = [...state.views.entries()]
      .filter(([key]) => key !== state.activeTabKey)
      .sort((a, b) => a[1].order - b[1].order);
    while (state.views.size > MAX_VIEW_CACHE && candidates.length) {
      const [key] = candidates.shift();
      destroyView(key);
    }
  }

  function mountActive() {
    destroyDiff();
    const tab = activeTab();
    for (const [key, entry] of state.views) entry.mountEl.hidden = key !== (tab && tab.key);
    if (!tab) { paintEditorEmpty(); return; }
    if (!state.views.has(tab.key)) createView(tab);
    const entry = state.views.get(tab.key);
    entry.order = ++state.viewOrder;
    entry.mountEl.hidden = false;
    entry.handle.setReadOnly(tabReadOnly(tab));
    evictViews();
    if (state.diffMode && !tab.server) mountDiff(tab);
  }

  function createView(tab) {
    const mountEl = el('div', { class: 'studio-editor-mount', attrs: { role: 'tabpanel' } });
    editorHost.appendChild(mountEl);
    const doc = tabContent(tab);
    const onChange = (text) => {
      if (!alive || tab.server) return;
      const d = state.drafts.get(tab.toolKey);
      if (!d) return;
      if (tab.virtual === 'manifest') d.manifestText = text;
      else d.files[tab.path] = text;
      scheduleDraft(tab.toolKey);
      paintTreeDirty(tab.toolKey); paintTabDirty(tab.key); paintSaveBar(); paintStatus();
    };
    const onCursor = (pos) => {
      state.cursor.set(tab.key, pos);
      if (state.activeTabKey === tab.key) paintStatus();
    };
    const onSave = () => saveActiveTool();
    let handle;
    if (state.editorApi) {
      handle = state.editorApi.createEditor({
        parent: mountEl, doc, path: tab.path,
        readOnly: tabReadOnly(tab), onChange, onSave, onCursor,
      });
    } else {
      handle = buildFallbackEditor({ parent: mountEl, doc, readOnly: tabReadOnly(tab), onChange, onSave, onCursor });
    }
    state.views.set(tab.key, { handle, mountEl, order: ++state.viewOrder });
    const saved = state.cursor.get(tab.key);
    if (saved && saved.line > 1) handle.goto(saved.line, saved.col);
  }

  function paintEditorEmpty() {
    for (const [, entry] of state.views) entry.mountEl.hidden = true;
    let empty = editorHost.querySelector('.studio-empty');
    if (!empty) {
      empty = el('div', { class: 'studio-empty' });
      editorHost.appendChild(empty);
    }
    empty.hidden = false;
    empty.replaceChildren(emptyState({
      title: state.tools.length || state.drafts.has(NEW_KEY) ? 'No file open.' : 'No tools yet.',
      hint: state.tools.length || state.drafts.has(NEW_KEY)
        ? 'Pick a file in the explorer, press Ctrl+P to quick open, or Ctrl+Shift+F to search every file.'
        : 'Create a tool or upload a JSON package to get started.',
      action: state.tools.length ? null : { label: 'New tool', onClick: () => startNewDraft() },
    }));
  }

  function paintEditorLoading(path) {
    const tab = activeTab();
    if (!tab || tab.path !== path) return;
    const entry = state.views.get(tab.key);
    if (entry) entry.handle.setDoc(`// Loading ${path} …\n`);
  }

  // ---------------------------------------------------------------- diff

  function mountDiff(tab) {
    destroyDiff();
    const snap = state.snapshots.get(tab.toolKey);
    const original = tab.virtual === 'manifest'
      ? (snap ? snap.manifest : '')
      : (snap && snap.files[tab.path] != null ? snap.files[tab.path] : '');
    const modified = tabContent(tab);
    for (const [, entry] of state.views) entry.mountEl.hidden = true;
    diffHost.hidden = false;
    const head = el('div', { class: 'studio-diff-head' },
      el('span', { class: 'studio-diff-title', text: `Server  ↔  Draft — ${tab.path}` }),
      el('div', { class: 'studio-diff-actions' },
        button('Revert this file', { variant: 'secondary', onClick: () => revertFile(tab) }),
        button('Close diff', { variant: 'ghost', onClick: () => { state.diffMode = false; paintToolbar(); mountActive(); } }),
      ),
    );
    const body = el('div', { class: 'studio-diff-body' });
    diffHost.replaceChildren(head, body);
    if (state.editorApi && typeof state.editorApi.createDiff === 'function') {
      state.diffHandle = state.editorApi.createDiff({ parent: body, original, modified, path: tab.path });
    } else {
      body.appendChild(el('pre', { class: 'studio-diff-fallback', text: `--- server\n+++ draft\n\n${modified || '(empty)'}` }));
      state.diffHandle = { destroy() {} };
    }
  }

  function destroyDiff() {
    if (state.diffHandle) { try { state.diffHandle.destroy(); } catch {} state.diffHandle = null; }
    diffHost.hidden = true;
    diffHost.replaceChildren();
  }

  // ---------------------------------------------------------------- fallback editor

  function buildFallbackEditor({ parent, doc, readOnly, onChange, onSave, onCursor }) {
    const wrap = el('div', { class: 'studio-fallback' });
    wrap.appendChild(el('div', { class: 'studio-fallback-warn', text: 'Editor bundle missing — run npm run build:ui for highlighting, search and folding.' }));
    const box = el('div', { class: 'studio-fallback-box' });
    const gutter = el('pre', { class: 'studio-code-gutter', attrs: { 'aria-hidden': 'true' } });
    const area = el('textarea', { class: 'studio-code-area', attrs: { 'aria-label': 'Code editor', spellcheck: 'false', wrap: 'off' } });
    area.value = doc == null ? '' : String(doc);
    area.readOnly = !!readOnly;
    const paintGutter = () => {
      const count = area.value.split('\n').length;
      let out = '';
      for (let i = 1; i <= count; i += 1) out += `${i}\n`;
      gutter.textContent = out;
    };
    const reportCursor = () => {
      const upto = area.value.slice(0, area.selectionStart);
      const line = upto.split('\n').length;
      const col = upto.length - upto.lastIndexOf('\n');
      onCursor({ line, col, selected: Math.abs(area.selectionEnd - area.selectionStart) });
    };
    area.addEventListener('input', () => { paintGutter(); onChange(area.value); reportCursor(); });
    area.addEventListener('scroll', () => { gutter.scrollTop = area.scrollTop; });
    area.addEventListener('keyup', reportCursor);
    area.addEventListener('click', reportCursor);
    area.addEventListener('keydown', (e) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 's') { e.preventDefault(); onSave(); return; }
      if (e.key === 'Tab' && !area.readOnly) {
        e.preventDefault();
        const s = area.selectionStart, en = area.selectionEnd;
        if (e.shiftKey) {
          const before = area.value.slice(0, s);
          const lineStart = before.lastIndexOf('\n') + 1;
          if (area.value.slice(lineStart, lineStart + 2) === '  ') {
            area.value = area.value.slice(0, lineStart) + area.value.slice(lineStart + 2);
            area.selectionStart = area.selectionEnd = Math.max(lineStart, s - 2);
          }
        } else {
          area.value = area.value.slice(0, s) + '  ' + area.value.slice(en);
          area.selectionStart = area.selectionEnd = s + 2;
        }
        paintGutter(); onChange(area.value);
      }
    });
    paintGutter();
    box.append(gutter, area);
    wrap.appendChild(box);
    parent.appendChild(wrap);
    return {
      getDoc: () => area.value,
      setDoc(next) { const v = String(next == null ? '' : next); if (v !== area.value) { area.value = v; paintGutter(); } },
      setPath() {},
      setReadOnly(flag) { area.readOnly = !!flag; },
      focus() { area.focus(); },
      goto(line, col = 1, len = 0) {
        const lines = area.value.split('\n');
        let offset = 0;
        for (let i = 0; i < Math.min(line - 1, lines.length); i += 1) offset += lines[i].length + 1;
        const from = offset + Math.max(0, col - 1);
        area.focus();
        area.selectionStart = from;
        area.selectionEnd = from + Math.max(0, len);
        area.scrollTop = Math.max(0, (line - 8) * 21);
        reportCursor();
      },
      destroy() { wrap.remove(); },
    };
  }

  // ---------------------------------------------------------------- explorer tree

  function toolNodes(toolKey) {
    const d = state.drafts.get(toolKey);
    if (!d) return [];
    const paths = Object.keys(d.files).sort();
    const dirs = new Map();
    const files = [];
    const ensureDir = (path) => {
      if (dirs.has(path)) return dirs.get(path);
      const node = { type: 'dir', id: `dir:${toolKey}/${path}`, toolKey, path, name: path.split('/').pop(), children: [] };
      dirs.set(path, node);
      const parentPath = path.includes('/') ? path.slice(0, path.lastIndexOf('/')) : '';
      if (parentPath) ensureDir(parentPath).children.push(node);
      return node;
    };
    const roots = [];
    for (const p of paths) {
      const node = { type: 'file', id: `file:${toolKey}/${p}`, toolKey, path: p, name: p.split('/').pop() };
      files.push(node);
      const dirPath = p.includes('/') ? p.slice(0, p.lastIndexOf('/')) : '';
      if (dirPath) ensureDir(dirPath).children.push(node);
      else roots.push(node);
    }
    for (const [path, node] of dirs) {
      if (!path.includes('/')) roots.push(node);
    }
    const sortNodes = (list) => {
      list.sort((a, b) => (a.type === b.type ? a.name.localeCompare(b.name) : a.type === 'dir' ? -1 : 1));
      for (const n of list) if (n.type === 'dir') sortNodes(n.children);
    };
    sortNodes(roots);
    const manifest = { type: 'manifest', id: `manifest:${toolKey}`, toolKey, path: 'tool.json', name: 'tool.json' };
    return [manifest, ...roots];
  }

  function visibleNodes() {
    const out = [];
    const walk = (nodes, depth) => {
      for (const n of nodes) {
        out.push({ ...n, depth });
        if (n.type === 'dir' && state.expanded.has(n.id)) walk(n.children, depth + 1);
      }
    };
    for (const tool of state.tools) {
      const rootId = `tool:${tool.id}`;
      const d = ensureDraft(tool.id);
      out.push({ type: 'tool', id: rootId, toolKey: tool.id, name: (d && d.name) || tool.name || tool.id, depth: 0 });
      if (state.expanded.has(rootId)) walk(toolNodes(tool.id), 1);
    }
    if (state.drafts.has(NEW_KEY)) {
      const d = state.drafts.get(NEW_KEY);
      out.push({ type: 'tool', id: `tool:${NEW_KEY}`, toolKey: NEW_KEY, name: d.name || 'New tool (unsaved)', depth: 0 });
      if (state.expanded.has(`tool:${NEW_KEY}`)) walk(toolNodes(NEW_KEY), 1);
    }
    out.push({ type: 'serverRoot', id: 'server', name: 'Server source', depth: 0 });
    if (state.expanded.has('server')) {
      if (state.serverTreeError) out.push({ type: 'serverNote', id: 'server-note', name: state.serverTreeError, depth: 1 });
      else if (!state.serverTree) out.push({ type: 'serverNote', id: 'server-note', name: 'Loading…', depth: 1 });
      else walkServer(state.serverTree, 1, out);
    }
    return out;
  }

  function walkServer(nodes, depth, out) {
    for (const n of nodes) {
      if (n.type === 'dir') {
        out.push({ type: 'serverDir', id: `srvdir:${n.path}`, path: n.path, name: n.name, depth });
        if (state.expanded.has(`srvdir:${n.path}`)) walkServer(n.children, depth + 1, out);
      } else {
        out.push({ type: 'serverFile', id: `srvfile:${n.path}`, path: n.path, name: n.name, depth, bytes: n.bytes });
      }
    }
  }

  function buildServerTree(files) {
    const root = [];
    const dirs = new Map();
    const ensureDir = (path) => {
      if (dirs.has(path)) return dirs.get(path);
      const node = { type: 'dir', path, name: path.split('/').pop(), children: [] };
      dirs.set(path, node);
      const parent = path.includes('/') ? path.slice(0, path.lastIndexOf('/')) : '';
      if (parent) ensureDir(parent).children.push(node);
      else root.push(node);
      return node;
    };
    for (const f of files) {
      const node = { type: 'file', path: f.path, name: f.path.split('/').pop(), bytes: f.bytes };
      const dir = f.path.includes('/') ? f.path.slice(0, f.path.lastIndexOf('/')) : '';
      if (dir) ensureDir(dir).children.push(node);
      else root.push(node);
    }
    const sort = (list) => {
      list.sort((a, b) => (a.type === b.type ? a.name.localeCompare(b.name) : a.type === 'dir' ? -1 : 1));
      for (const n of list) if (n.type === 'dir') sort(n.children);
    };
    sort(root);
    return root;
  }

  async function loadServerTree() {
    if (state.serverTree || state.serverTreeError === 'loading') return;
    state.serverTreeError = 'loading';
    try {
      const res = await api.request('/source/tree');
      if (!alive) return;
      state.serverTree = buildServerTree(Array.isArray(res.files) ? res.files : []);
      state.serverTreeError = null;
    } catch (err) {
      if (!alive) return;
      state.serverTree = null;
      state.serverTreeError = err && err.status === 404
        ? 'Source API not available on this server.'
        : (err && err.message ? err.message : 'Could not list server source.');
    }
    paintExplorer();
  }

  function paintExplorer() {
    explorerHost.replaceChildren();
    explorerHost.style.width = `${state.explorerWidth}px`;
    explorerHost.hidden = state.collapsed;
    resizer.hidden = state.collapsed;

    const head = el('div', { class: 'studio-explorer-head' },
      el('span', { class: 'studio-explorer-title', text: 'Explorer' }),
      el('div', { class: 'studio-explorer-head-actions' },
        iconBtn('plus', 'New file (Ctrl+N)', () => newFileFlow()),
        iconBtn('refresh', 'Reload catalog', () => reloadCatalog()),
        iconBtn('close', 'Collapse explorer', () => { state.collapsed = true; savePrefs(); paintExplorer(); paintToolbar(); }),
      ),
    );
    explorerHost.appendChild(head);

    if (state.loading && !state.tools.length) {
      const sk = el('div', { class: 'studio-skeleton' });
      for (let i = 0; i < 9; i += 1) sk.appendChild(el('div', { class: 'studio-skeleton-row' }));
      explorerHost.appendChild(sk);
      return;
    }
    if (state.loadError && !state.tools.length) {
      explorerHost.appendChild(el('div', { class: 'studio-explorer-error' },
        el('p', { text: state.loadError }),
        button('Retry', { variant: 'secondary', onClick: () => loadCatalog() }),
      ));
      return;
    }

    const tree = el('div', { class: 'studio-tree', attrs: { role: 'tree', 'aria-label': 'Files' } });
    const nodes = visibleNodes();
    if (!nodes.some((n) => n.id === state.focusNode)) state.focusNode = nodes.length ? nodes[0].id : null;

    for (const n of nodes) {
      const row = el('div', {
        class: `studio-row studio-row-${n.type}`,
        dataset: { nodeId: n.id, depth: String(n.depth) },
        attrs: {
          role: 'treeitem',
          'aria-level': String(n.depth + 1),
          tabindex: n.id === state.focusNode ? '0' : '-1',
          ...(n.type === 'dir' || n.type === 'tool' || n.type === 'serverRoot' || n.type === 'serverDir'
            ? { 'aria-expanded': String(state.expanded.has(n.id)) } : {}),
        },
      });
      row.style.setProperty('--depth', String(n.depth));

      const twisty = el('span', { class: 'studio-twisty' });
      if (['dir', 'tool', 'serverRoot', 'serverDir'].includes(n.type)) {
        twisty.appendChild(iconSvg('chevron', 11, state.expanded.has(n.id) ? 'is-open' : ''));
      }
      row.appendChild(twisty);

      let iconName = 'file';
      if (n.type === 'tool') iconName = 'tool';
      else if (n.type === 'dir') iconName = state.expanded.has(n.id) ? 'folderOpen' : 'folder';
      else if (n.type === 'serverRoot') iconName = 'lock';
      else if (n.type === 'serverDir') iconName = state.expanded.has(n.id) ? 'folderOpen' : 'folder';
      else if (n.type === 'manifest') iconName = 'json';
      else if (n.type === 'serverFile') iconName = fileIcon(n.path);
      else if (n.type === 'file') iconName = fileIcon(n.path);
      row.appendChild(iconSvg(iconName, 14, `studio-row-icon studio-row-icon-${n.type}`));

      const label = el('span', { class: 'studio-row-name', text: n.name });
      row.appendChild(label);

      if (n.type === 'tool') {
        const d = state.drafts.get(n.toolKey);
        if (d && d.isNew) row.appendChild(badge('new', { tone: 'info' }));
        if (isToolDirty(n.toolKey)) row.appendChild(el('span', { class: 'studio-dot', attrs: { title: 'Unsaved changes' } }));
        const meta = state.tools.find((x) => x.id === n.toolKey);
        if (meta) row.appendChild(el('span', { class: 'studio-row-version', text: `v${(d && d.version) || meta.version}` }));
      }
      if ((n.type === 'file' || n.type === 'manifest') && isFileDirty(n.toolKey, n.path)) {
        row.appendChild(el('span', { class: 'studio-dot', attrs: { title: 'Unsaved changes' } }));
      }
      if (n.type === 'serverFile') row.appendChild(iconSvg('lock', 11, 'studio-lock'));
      if (n.type === 'serverNote') row.classList.add('is-note');

      const tabKey = n.type === 'serverFile' ? tabKeyFor('srv', n.path, true)
        : (n.type === 'file' || n.type === 'manifest') ? tabKeyFor(n.toolKey, n.path) : null;
      if (tabKey && tabKey === state.activeTabKey) row.classList.add('is-open');
      if (tabKey && state.tabs.some((x) => x.key === tabKey)) row.classList.add('is-active-tab');

      if (['file', 'manifest', 'tool', 'serverFile'].includes(n.type)) {
        const more = iconBtn('menu', 'Actions', (e) => { e.stopPropagation(); openRowMenu(n, e); }, { size: 13 });
        more.classList.add('studio-row-more');
        row.appendChild(more);
      }

      row.addEventListener('click', (e) => {
        if (e.target.closest('.studio-row-more')) return;
        state.focusNode = n.id;
        handleNodeActivate(n);
      });
      row.addEventListener('contextmenu', (e) => {
        e.preventDefault();
        state.focusNode = n.id;
        openRowMenu(n, e);
      });
      row.addEventListener('keydown', (e) => onTreeKey(e, n, nodes));

      if (n.type === 'file') {
        row.draggable = true;
        row.addEventListener('dragstart', (e) => {
          e.dataTransfer.setData('application/x-studio-file', JSON.stringify({ toolKey: n.toolKey, path: n.path }));
          e.dataTransfer.effectAllowed = 'move';
        });
      }
      if (['dir', 'tool', 'serverRoot'].includes(n.type) || n.type === 'serverDir') {
        row.addEventListener('dragover', (e) => {
          if (e.dataTransfer.types.includes('Files') || e.dataTransfer.types.includes('application/x-studio-file')) {
            e.preventDefault();
            row.classList.add('is-drop');
          }
        });
        row.addEventListener('dragleave', () => row.classList.remove('is-drop'));
        row.addEventListener('drop', (e) => {
          e.preventDefault();
          row.classList.remove('is-drop');
          handleDrop(n, e);
        });
      }
      tree.appendChild(row);
    }
    explorerHost.appendChild(tree);

    const foot = el('div', { class: 'studio-explorer-foot' },
      el('span', { text: `${state.tools.length} tool${state.tools.length === 1 ? '' : 's'}` }),
      el('span', { text: state.revision != null ? `rev ${state.revision}` : '' }),
    );
    explorerHost.appendChild(foot);
  }

  function handleNodeActivate(n) {
    if (n.type === 'tool' || n.type === 'dir' || n.type === 'serverDir' || n.type === 'serverRoot') {
      if (state.expanded.has(n.id)) state.expanded.delete(n.id);
      else {
        state.expanded.add(n.id);
        if (n.type === 'serverRoot' && !state.serverTree) loadServerTree();
      }
      if (n.type === 'tool') state.activeToolKey = n.toolKey;
      savePrefs();
      paintExplorer(); paintSaveBar(); paintToolbar(); paintProps();
      return;
    }
    if (n.type === 'file' || n.type === 'manifest') { openFile(n.toolKey, n.path); return; }
    if (n.type === 'serverFile') { openServerFile(n.path); }
  }

  function onTreeKey(e, n, nodes) {
    const idx = nodes.findIndex((x) => x.id === n.id);
    const focusRow = (id) => {
      state.focusNode = id;
      const row = explorerHost.querySelector(`[data-node-id="${CSS.escape(id)}"]`);
      if (row) { row.tabIndex = 0; row.focus(); }
    };
    if (e.key === 'ArrowDown' && idx < nodes.length - 1) { e.preventDefault(); focusRow(nodes[idx + 1].id); }
    else if (e.key === 'ArrowUp' && idx > 0) { e.preventDefault(); focusRow(nodes[idx - 1].id); }
    else if (e.key === 'Home') { e.preventDefault(); focusRow(nodes[0].id); }
    else if (e.key === 'End') { e.preventDefault(); focusRow(nodes[nodes.length - 1].id); }
    else if (e.key === 'ArrowRight') {
      e.preventDefault();
      if (['dir', 'tool', 'serverRoot', 'serverDir'].includes(n.type) && !state.expanded.has(n.id)) handleNodeActivate(n);
      else if (idx < nodes.length - 1 && nodes[idx + 1].depth > n.depth) focusRow(nodes[idx + 1].id);
    } else if (e.key === 'ArrowLeft') {
      e.preventDefault();
      if (['dir', 'tool', 'serverRoot', 'serverDir'].includes(n.type) && state.expanded.has(n.id)) handleNodeActivate(n);
      else {
        for (let i = idx - 1; i >= 0; i -= 1) if (nodes[i].depth < n.depth) { focusRow(nodes[i].id); break; }
      }
    } else if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); handleNodeActivate(n); }
    else if (e.key === 'F2' && (n.type === 'file' || n.type === 'manifest')) { e.preventDefault(); renameFileFlow(n.toolKey, n.path); }
    else if (e.key === 'Delete' && n.type === 'file') { e.preventDefault(); deleteFileFlow(n.toolKey, n.path); }
    else if (e.key === 'ContextMenu' || (e.shiftKey && e.key === 'F10')) {
      e.preventDefault();
      const row = explorerHost.querySelector(`[data-node-id="${CSS.escape(n.id)}"]`);
      const r = row.getBoundingClientRect();
      openRowMenu(n, { clientX: r.left + 40, clientY: r.bottom });
    }
  }

  function paintExplorerSelection() {
    for (const row of explorerHost.querySelectorAll('.studio-row')) {
      const id = row.dataset.nodeId || '';
      let tabKey = null;
      if (id.startsWith('file:')) { const rest = id.slice(5); const slash = rest.indexOf('/'); tabKey = tabKeyFor(rest.slice(0, slash), rest.slice(slash + 1)); }
      else if (id.startsWith('manifest:')) tabKey = tabKeyFor(id.slice(9), 'tool.json');
      else if (id.startsWith('srvfile:')) tabKey = tabKeyFor('srv', id.slice(8), true);
      row.classList.toggle('is-open', tabKey != null && tabKey === state.activeTabKey);
      row.classList.toggle('is-active-tab', tabKey != null && state.tabs.some((x) => x.key === tabKey));
      row.tabIndex = id === state.focusNode ? 0 : -1;
    }
  }

  function paintTreeDirty(toolKey) {
    const root = explorerHost.querySelector(`[data-node-id="tool:${CSS.escape(toolKey)}"]`);
    if (root) {
      let dot = root.querySelector('.studio-dot');
      const dirty = isToolDirty(toolKey);
      if (dirty && !dot) { dot = el('span', { class: 'studio-dot', attrs: { title: 'Unsaved changes' } }); root.insertBefore(dot, root.querySelector('.studio-row-more') || null); }
      if (!dirty && dot) dot.remove();
    }
    for (const row of explorerHost.querySelectorAll(`[data-node-id^="file:${CSS.escape(toolKey)}/"], [data-node-id="manifest:${CSS.escape(toolKey)}"]`)) {
      const id = row.dataset.nodeId;
      const path = id.startsWith('manifest:') ? 'tool.json' : id.slice(5 + toolKey.length + 1);
      let dot = row.querySelector('.studio-dot');
      const dirty = isFileDirty(toolKey, path);
      if (dirty && !dot) { dot = el('span', { class: 'studio-dot' }); row.insertBefore(dot, row.querySelector('.studio-row-more') || null); }
      if (!dirty && dot) dot.remove();
    }
  }

  // ---------------------------------------------------------------- context menu

  let menuEl = null;
  function closeMenu() {
    if (!menuEl) return;
    menuEl.remove(); menuEl = null;
    document.removeEventListener('mousedown', onMenuOutside, true);
    document.removeEventListener('keydown', onMenuKey, true);
    window.removeEventListener('scroll', closeMenu, true);
    window.removeEventListener('resize', closeMenu);
  }
  function onMenuOutside(e) { if (menuEl && !menuEl.contains(e.target)) closeMenu(); }
  function onMenuKey(e) { if (e.key === 'Escape') { e.stopPropagation(); closeMenu(); } }

  function openMenu(x, y, items) {
    closeMenu();
    menuEl = el('div', { class: 'studio-menu', attrs: { role: 'menu' } });
    for (const item of items) {
      if (item === '-') { menuEl.appendChild(el('div', { class: 'studio-menu-sep' })); continue; }
      const b = el('button', {
        class: `studio-menu-item${item.danger ? ' is-danger' : ''}`,
        attrs: { type: 'button', role: 'menuitem' },
      }, iconSvg(item.icon || 'file', 13), el('span', { text: item.label }));
      if (item.disabled) b.disabled = true;
      b.addEventListener('click', () => { closeMenu(); item.onPick(); });
      menuEl.appendChild(b);
    }
    document.body.appendChild(menuEl);
    const r = menuEl.getBoundingClientRect();
    menuEl.style.left = `${clamp(x, 8, window.innerWidth - r.width - 8)}px`;
    menuEl.style.top = `${clamp(y, 8, window.innerHeight - r.height - 8)}px`;
    const first = menuEl.querySelector('button:not(:disabled)');
    if (first) first.focus();
    document.addEventListener('mousedown', onMenuOutside, true);
    document.addEventListener('keydown', onMenuKey, true);
    window.addEventListener('scroll', closeMenu, true);
    window.addEventListener('resize', closeMenu);
  }

  function openRowMenu(n, e) {
    const x = e.clientX ?? 200, y = e.clientY ?? 120;
    if (n.type === 'tool') {
      const dirty = isToolDirty(n.toolKey);
      openMenu(x, y, [
        { label: 'Properties', icon: 'sliders', onPick: () => { state.activeToolKey = n.toolKey; state.propertiesOpen = true; paintProps(); paintToolbar(); } },
        { label: 'New file here…', icon: 'plus', onPick: () => newFileFlow(n.toolKey) },
        { label: 'Save tool (Ctrl+S)', icon: 'save', disabled: !dirty || state.saving, onPick: () => { state.activeToolKey = n.toolKey; saveActiveTool(); } },
        { label: 'Revert tool', icon: 'revert', disabled: !dirty, onPick: () => revertTool(n.toolKey) },
        '-',
        { label: 'Download JSON', icon: 'download', disabled: n.toolKey === NEW_KEY, onPick: () => downloadTool(n.toolKey) },
        { label: 'Delete tool…', icon: 'trash', danger: true, disabled: n.toolKey === NEW_KEY, onPick: () => deleteToolFlow(n.toolKey) },
      ]);
      return;
    }
    if (n.type === 'file' || n.type === 'manifest') {
      const isManifest = n.type === 'manifest';
      openMenu(x, y, [
        { label: 'Open', icon: 'file', onPick: () => openFile(n.toolKey, n.path) },
        { label: 'Copy path', icon: 'copy', onPick: () => copyText(n.path) },
        { label: 'Rename… (F2)', icon: 'rename', disabled: isManifest, onPick: () => renameFileFlow(n.toolKey, n.path) },
        { label: 'Duplicate', icon: 'copy', disabled: isManifest, onPick: () => duplicateFile(n.toolKey, n.path) },
        { label: 'Download file', icon: 'download', onPick: () => downloadFile(n.toolKey, n.path) },
        '-',
        { label: 'Delete… (Del)', icon: 'trash', danger: true, disabled: isManifest, onPick: () => deleteFileFlow(n.toolKey, n.path) },
      ]);
      return;
    }
    if (n.type === 'serverFile') {
      openMenu(x, y, [
        { label: 'Open read-only', icon: 'eye', onPick: () => openServerFile(n.path) },
        { label: 'Copy path', icon: 'copy', onPick: () => copyText(n.path) },
        { label: 'Download file', icon: 'download', onPick: async () => { await ensureServerFile(n.path); downloadText(n.path.split('/').pop(), state.serverFiles.get(n.path) || ''); } },
      ]);
      return;
    }
    if (n.type === 'dir') {
      openMenu(x, y, [
        { label: 'New file here…', icon: 'plus', onPick: () => newFileFlow(n.toolKey, n.path) },
        { label: 'Copy path', icon: 'copy', onPick: () => copyText(n.path) },
      ]);
    }
  }

  // ---------------------------------------------------------------- tabs paint

  function paintTabs() {
    tabsHost.replaceChildren();
    for (const tab of state.tabs) {
      const dirty = !tab.server && isFileDirty(tab.toolKey, tab.path);
      const node = el('div', {
        class: `studio-tab${tab.key === state.activeTabKey ? ' is-active' : ''}${tab.server ? ' is-server' : ''}`,
        dataset: { tabKey: tab.key },
        attrs: { role: 'tab', 'aria-selected': String(tab.key === state.activeTabKey), tabindex: tab.key === state.activeTabKey ? '0' : '-1', title: tab.server ? `server:${tab.path}` : `${tab.toolKey}/${tab.path}` },
      });
      node.appendChild(iconSvg(tab.server ? 'lock' : fileIcon(tab.path), 13, 'studio-tab-icon'));
      const name = el('span', { class: 'studio-tab-name', text: tab.path.split('/').pop() });
      node.appendChild(name);
      if (!tab.server && tab.toolKey !== state.activeToolKey) {
        node.appendChild(el('span', { class: 'studio-tab-tool', text: tab.toolKey }));
      }
      if (dirty) node.appendChild(el('span', { class: 'studio-dot studio-tab-dot' }));
      const close = iconBtn('close', `Close ${tab.path}`, (e) => { e.stopPropagation(); closeTab(tab.key); }, { size: 11 });
      close.classList.add('studio-tab-close');
      node.appendChild(close);
      node.addEventListener('click', () => activateTab(tab.key));
      node.addEventListener('mousedown', (e) => { if (e.button === 1) { e.preventDefault(); closeTab(tab.key); } });
      node.addEventListener('keydown', (e) => {
        const idx = state.tabs.findIndex((x) => x.key === tab.key);
        if (e.key === 'ArrowRight' && idx < state.tabs.length - 1) { e.preventDefault(); activateTab(state.tabs[idx + 1].key); focusTab(state.tabs[idx + 1].key); }
        else if (e.key === 'ArrowLeft' && idx > 0) { e.preventDefault(); activateTab(state.tabs[idx - 1].key); focusTab(state.tabs[idx - 1].key); }
        else if (e.key === 'Home') { e.preventDefault(); activateTab(state.tabs[0].key); focusTab(state.tabs[0].key); }
        else if (e.key === 'End') { e.preventDefault(); activateTab(state.tabs[state.tabs.length - 1].key); focusTab(state.tabs[state.tabs.length - 1].key); }
        else if (e.key === 'Delete' || (e.altKey && e.key.toLowerCase() === 'w')) { e.preventDefault(); closeTab(tab.key); }
        else if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); activateTab(tab.key); }
      });
      tabsHost.appendChild(node);
    }
    const active = tabsHost.querySelector('.studio-tab.is-active');
    if (active) active.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  }

  function focusTab(key) {
    const node = tabsHost.querySelector(`[data-tab-key="${CSS.escape(key)}"]`);
    if (node) node.focus();
  }

  function paintTabDirty(key) {
    const tab = state.tabs.find((x) => x.key === key);
    const node = tabsHost.querySelector(`[data-tab-key="${CSS.escape(key)}"]`);
    if (!tab || !node || tab.server) return;
    const dirty = isFileDirty(tab.toolKey, tab.path);
    let dot = node.querySelector('.studio-tab-dot');
    if (dirty && !dot) { dot = el('span', { class: 'studio-dot studio-tab-dot' }); node.insertBefore(dot, node.querySelector('.studio-tab-close')); }
    if (!dirty && dot) dot.remove();
  }

  function paintCrumbs() {
    crumbHost.replaceChildren();
    const tab = activeTab();
    if (!tab) { crumbHost.hidden = true; return; }
    crumbHost.hidden = false;
    const parts = tab.server ? ['server', ...tab.path.split('/')] : [tab.toolKey, ...tab.path.split('/')];
    parts.forEach((part, i) => {
      if (i) crumbHost.appendChild(el('span', { class: 'studio-crumb-sep', text: '›' }));
      crumbHost.appendChild(el('span', { class: `studio-crumb${i === parts.length - 1 ? ' is-last' : ''}`, text: part }));
    });
    if (tabReadOnly(tab)) crumbHost.appendChild(badge('read-only', { tone: 'neutral' }));
  }

  // ---------------------------------------------------------------- toolbar / header / status / savebar

  function paintToolbar() {
    toolbarHost.replaceChildren();
    const tab = activeTab();
    const key = activeToolKey();
    const dirty = key ? isToolDirty(key) : false;

    if (state.collapsed) toolbarHost.appendChild(iconBtn('menu', 'Show explorer', () => { state.collapsed = false; savePrefs(); paintExplorer(); paintToolbar(); }));
    toolbarHost.appendChild(button('New tool', { variant: 'primary', title: 'Create a new tool', onClick: () => startNewDraft() }));
    toolbarHost.appendChild(button('Upload JSON', { variant: 'secondary', title: 'Upload one tool, a list, or a {tools:[\u2026]} package', onClick: () => jsonInput.click() }));
    toolbarHost.appendChild(button('Upload files', { variant: 'secondary', title: 'Add text files into the active tool', onClick: () => filesInput.click() }));
    toolbarHost.appendChild(el('span', { class: 'studio-toolbar-sep' }));
    toolbarHost.appendChild(iconBtn('search', 'Quick open (Ctrl+P)', () => openQuickOpen(), { text: 'Go to file' }));
    toolbarHost.appendChild(iconBtn('search', 'Search all files (Ctrl+Shift+F)', () => openGlobalSearch(), { text: 'Search' }));
    toolbarHost.appendChild(el('span', { class: 'studio-toolbar-sep' }));
    toolbarHost.appendChild(iconBtn('plus', 'New file (Ctrl+N)', () => newFileFlow()));
    toolbarHost.appendChild(iconBtn('save', 'Save tool (Ctrl+S)', () => saveActiveTool(), { disabled: !dirty || state.saving, active: dirty }));
    toolbarHost.appendChild(iconBtn('revert', 'Revert tool', () => revertTool(key), { disabled: !dirty }));
    toolbarHost.appendChild(el('span', { class: 'studio-toolbar-sep' }));
    toolbarHost.appendChild(iconBtn('diff', 'Diff against server', () => {
      if (!tab || tab.server) return;
      state.diffMode = !state.diffMode;
      paintToolbar(); mountActive();
    }, { disabled: !tab || tab.server || (state.drafts.get(tab.toolKey) || {}).isNew, active: state.diffMode }));
    toolbarHost.appendChild(iconBtn('eye', 'Toggle read-only', () => {
      state.readOnly = !state.readOnly;
      const entry = tab && state.views.get(tab.key);
      if (entry) entry.handle.setReadOnly(tabReadOnly(tab));
      paintToolbar(); paintCrumbs();
    }, { active: state.readOnly }));
    toolbarHost.appendChild(el('span', { class: 'studio-toolbar-sep' }));
    toolbarHost.appendChild(iconBtn('sliders', 'Tool properties', () => {
      state.propertiesOpen = !state.propertiesOpen;
      paintProps(); paintToolbar();
    }, { active: state.propertiesOpen, disabled: !key }));
    toolbarHost.appendChild(iconBtn('download', 'Download tool JSON', () => downloadTool(key), { disabled: !key || key === NEW_KEY }));
    toolbarHost.appendChild(iconBtn('trash', 'Delete tool', () => deleteToolFlow(key), { disabled: !key || key === NEW_KEY }));
    toolbarHost.appendChild(el('span', { class: 'studio-toolbar-flex' }));
    if (state.fallback) toolbarHost.appendChild(badge('basic editor', { tone: 'warning' }));
    const confirmToggle = toggle({
      checked: state.confirmSaves, label: 'Confirm saves',
      onChange: (v) => { state.confirmSaves = v; savePrefs(); },
      title: 'Ask for confirmation before each save',
    });
    confirmToggle.classList.add('studio-confirm-toggle');
    toolbarHost.appendChild(confirmToggle);
    toolbarHost.appendChild(iconBtn('keyboard', 'Keyboard shortcuts', () => openShortcuts()));
  }

  function paintSaveBar() {
    const key = activeToolKey();
    const d = key ? state.drafts.get(key) : null;
    const dirty = key ? isToolDirty(key) : false;
    const df = key ? dirtyFiles(key) : null;
    const show = dirty || state.saveError || state.remoteChanged || (d && d.restored);
    saveBarHost.hidden = !show;
    if (!show) { saveBarHost.replaceChildren(); return; }
    saveBarHost.replaceChildren();
    saveBarHost.classList.toggle('is-error', !!state.saveError);

    if (state.saveError) {
      saveBarHost.appendChild(iconSvg('warn', 14, 'studio-savebar-icon'));
      saveBarHost.appendChild(el('span', { class: 'studio-savebar-text is-error', text: state.saveError }));
      saveBarHost.appendChild(button('Dismiss', { variant: 'ghost', onClick: () => { state.saveError = null; paintSaveBar(); } }));
      return;
    }
    if (d && d.restored) {
      saveBarHost.appendChild(iconSvg('revert', 14, 'studio-savebar-icon'));
      saveBarHost.appendChild(el('span', { class: 'studio-savebar-text', text: `Local draft from ${relTime(d.restoredAt)} restored.` }));
      saveBarHost.appendChild(button('Discard draft', { variant: 'ghost', onClick: () => discardDraft(key) }));
      saveBarHost.appendChild(el('span', { class: 'studio-savebar-sep', text: '·' }));
    }
    if (state.remoteChanged) {
      saveBarHost.appendChild(el('span', { class: 'studio-savebar-text', text: 'Server changed since you loaded.' }));
      saveBarHost.appendChild(button('Reload', { variant: 'secondary', onClick: () => reloadCatalog() }));
      saveBarHost.appendChild(el('span', { class: 'studio-savebar-sep', text: '·' }));
    }
    if (dirty && df) {
      const bits = [];
      const n = df.added.length + df.changed.length + df.removed.length + (df.manifest ? 1 : 0);
      if (n) bits.push(`${n} file${n === 1 ? '' : 's'} changed`);
      if (df.meta) bits.push('properties changed');
      if (d.isNew) bits.unshift('new tool');
      saveBarHost.appendChild(el('span', { class: 'studio-dot' }));
      saveBarHost.appendChild(el('span', { class: 'studio-savebar-text', text: `${d.id || 'new-tool'} — ${bits.join(' · ') || 'unsaved changes'}` }));
      saveBarHost.appendChild(button(state.saving ? 'Saving…' : 'Save (Ctrl+S)', { variant: 'primary', disabled: state.saving, onClick: () => saveActiveTool() }));
      saveBarHost.appendChild(button('Revert', { variant: 'ghost', disabled: state.saving, onClick: () => revertTool(key) }));
    }
  }

  function paintStatus() {
    statusHost.replaceChildren();
    const tab = activeTab();
    const key = activeToolKey();
    const d = key ? state.drafts.get(key) : null;
    const left = el('div', { class: 'studio-status-left' });
    const right = el('div', { class: 'studio-status-right' });
    if (tab) {
      left.appendChild(el('span', { class: 'studio-status-item', text: tab.server ? 'server source' : `${tab.toolKey}` }));
      left.appendChild(el('span', { class: 'studio-status-item is-path', text: tab.path }));
      const pos = state.cursor.get(tab.key) || { line: 1, col: 1, selected: 0 };
      right.appendChild(el('span', { class: 'studio-status-item', text: `Ln ${pos.line}, Col ${pos.col}${pos.selected ? ` · ${pos.selected} selected` : ''}` }));
      right.appendChild(el('span', { class: 'studio-status-item', text: languageLabel(tab.path) }));
      right.appendChild(el('span', { class: 'studio-status-item', text: fmtBytes(new Blob([tabContent(tab)]).size) }));
      right.appendChild(el('span', { class: 'studio-status-item', text: 'UTF-8 · Spaces: 2' }));
      if (!tab.server) {
        const dirty = isToolDirty(tab.toolKey);
        right.appendChild(el('span', { class: `studio-status-item ${dirty ? 'is-dirty' : 'is-saved'}`, text: dirty ? '● Unsaved' : '✓ Saved' }));
      } else right.appendChild(el('span', { class: 'studio-status-item', text: 'read-only' }));
    } else {
      left.appendChild(el('span', { class: 'studio-status-item', text: state.tools.length ? 'No file open' : 'No tools' }));
      if (d) left.appendChild(el('span', { class: 'studio-status-item', text: d.id }));
    }
    statusHost.append(left, right);
  }

  function languageLabel(path) {
    const n = path.toLowerCase();
    if (n.endsWith('.js') || n.endsWith('.mjs')) return 'JavaScript';
    if (n.endsWith('.json')) return 'JSON';
    if (n.endsWith('.css')) return 'CSS';
    if (n.endsWith('.html') || n.endsWith('.htm')) return 'HTML';
    if (n.endsWith('.md')) return 'Markdown';
    return 'Plain text';
  }

  function paintUndo() {
    undoHost.replaceChildren();
    undoHost.hidden = !state.undo;
    if (!state.undo) return;
    undoHost.append(
      el('span', { text: state.undo.label }),
      button('Undo', { variant: 'secondary', onClick: () => { const u = state.undo; clearUndo(); u.run(); } }),
      iconBtn('close', 'Dismiss', () => clearUndo()),
    );
  }
  function setUndo(label, run, ms = 10000) {
    clearUndo();
    state.undo = { label, run, timer: setTimeout(() => clearUndo(), ms) };
    paintUndo();
  }
  function clearUndo() {
    if (state.undo) { clearTimeout(state.undo.timer); state.undo = null; paintUndo(); }
  }

  function paintAll() {
    paintToolbar(); paintExplorer(); paintTabs(); paintCrumbs();
    mountActive(); paintSaveBar(); paintStatus(); paintProps(); paintUndo();
  }

  // ---------------------------------------------------------------- properties panel

  function paintProps() {
    propsHost.hidden = !state.propertiesOpen;
    if (!state.propertiesOpen) { propsHost.replaceChildren(); return; }
    const key = activeToolKey();
    const d = key ? ensureDraft(key) : null;
    propsHost.replaceChildren();
    if (!d) {
      propsHost.appendChild(el('p', { class: 'studio-props-empty', text: 'Select a tool to edit its properties.' }));
      return;
    }
    const head = el('div', { class: 'studio-props-head' },
      el('h2', { text: 'Properties' }),
      iconBtn('close', 'Close properties', () => { state.propertiesOpen = false; paintProps(); paintToolbar(); }),
    );
    propsHost.appendChild(head);
    const body = el('div', { class: 'studio-props-body' });
    const bind = (k) => (v) => {
      if (v && typeof v === 'object' && v.target && typeof v.target.value === 'string') v = v.target.value;
      d[k] = v;
      scheduleDraft(key); paintTreeDirty(key); paintSaveBar(); paintStatus(); paintToolbar();
      if (k === 'name' || k === 'version') paintExplorer();
    };
    const add = (label, control, hint) => {
      const f = field({ label, input: control });
      body.appendChild(f);
      if (hint) body.appendChild(el('p', { class: 'studio-props-hint', text: hint }));
    };
    add('Tool id', input({ value: d.id, mono: true, disabled: !d.isNew, placeholder: 'my-tool', onInput: bind('id'), title: d.isNew ? 'Lowercase letters, digits, _ and -' : 'Id cannot change after create.' }));
    add('Name', input({ value: d.name, placeholder: 'My Tool', onInput: bind('name') }));
    add('Short name', input({ value: d.shortName, placeholder: 'My', onInput: bind('shortName') }));
    add('Version', input({ value: d.version, mono: true, placeholder: '1.0.0', onInput: bind('version') }));
    add('Tagline', input({ value: d.tagline, placeholder: 'One-line summary', onInput: bind('tagline') }));
    const desc = el('textarea', { class: 'ui-input studio-props-textarea', attrs: { rows: '4', placeholder: 'What this tool does' } });
    desc.value = d.description;
    desc.addEventListener('input', () => bind('description')(desc.value));
    add('Description', desc);
    add('Sites', input({ value: d.sitesText, placeholder: 'dash.rtelogs.com, app.rtelogs.com', onInput: bind('sitesText') }), 'Comma-separated hosts. Matches live in tool.json.');
    const iconInput = input({ value: d.icon, placeholder: 'wrench', onInput: bind('icon') });
    iconInput.setAttribute('list', 'studio-icon-choices');
    const dl = el('datalist', { attrs: { id: 'studio-icon-choices' } });
    for (const c of ICON_CHOICES) dl.appendChild(el('option', { attrs: { value: c } }));
    add('Icon', iconInput);
    body.appendChild(dl);
    const color = el('input', { class: 'studio-color', attrs: { type: 'color', 'aria-label': 'Tool color' } });
    color.value = /^#[0-9a-f]{6}$/i.test(d.color) ? d.color : '#2f6bff';
    color.addEventListener('input', () => bind('color')(color.value));
    add('Color', color);
    add('Folder', input({ value: d.folder, mono: true, onInput: bind('folder') }));
    add('Maintenance note', input({ value: d.maintenance, placeholder: 'Shown in the hub when set', onInput: bind('maintenance') }));
    const flags = el('div', { class: 'studio-props-flags' });
    for (const [k, label, hint] of [
      ['auto', 'Auto-enable', 'Runs without the user turning it on'],
      ['optIn', 'Opt-in', 'User must enable it in the hub'],
      ['hidden', 'Hidden', 'Not listed in the hub'],
      ['builtIn', 'Built in', 'Always on; cannot be paused'],
    ]) {
      const row = el('div', { class: 'studio-props-flag' });
      row.appendChild(toggle({ checked: !!d[k], label, onChange: (v) => bind(k)(v), title: hint }));
      row.appendChild(el('div', { class: 'studio-props-flag-text' },
        el('span', { class: 'studio-props-flag-label', text: label }),
        hint ? el('span', { class: 'studio-props-flag-hint', text: hint }) : null,
      ));
      flags.appendChild(row);
    }
    body.appendChild(flags);
    propsHost.appendChild(body);
  }

  // ---------------------------------------------------------------- overlays

  const overlayStack = [];
  function openOverlay({ cls, label, build, onClose }) {
    const scrim = el('div', { class: 'studio-overlay-scrim' });
    const panel = el('div', { class: `studio-overlay ${cls || ''}`, attrs: { role: 'dialog', 'aria-modal': 'true', 'aria-label': label || 'Dialog', tabindex: '-1' } });
    scrim.appendChild(panel);
    const invoker = document.activeElement;
    const entry = { scrim, panel, close };
    function close() {
      const i = overlayStack.indexOf(entry);
      if (i >= 0) overlayStack.splice(i, 1);
      scrim.remove();
      if (onClose) onClose();
      if (invoker && invoker.focus) invoker.focus();
    }
    panel.addEventListener('keydown', (e) => {
      if (e.key === 'Escape') { e.stopPropagation(); close(); return; }
      if (e.key === 'Tab') {
        const focusables = panel.querySelectorAll('button:not(:disabled), input:not(:disabled), textarea, select, [tabindex="0"]');
        if (!focusables.length) return;
        const first = focusables[0], last = focusables[focusables.length - 1];
        if (e.shiftKey && document.activeElement === first) { e.preventDefault(); last.focus(); }
        else if (!e.shiftKey && document.activeElement === last) { e.preventDefault(); first.focus(); }
      }
    });
    scrim.addEventListener('mousedown', (e) => { if (e.target === scrim) close(); });
    document.body.appendChild(scrim);
    overlayStack.push(entry);
    build(panel, close);
    const first = panel.querySelector('input, button, [tabindex="0"]');
    (first || panel).focus();
    return entry;
  }

  function inputModal({ title, label, value = '', placeholder = '', confirmLabel = 'Create', validate, extra }) {
    return new Promise((resolve) => {
      let done = false;
      const finish = (v) => { if (!done) { done = true; resolve(v); } };
      openOverlay({
        cls: 'studio-overlay-form', label: title,
        onClose: () => finish(null),
        build(panel, close) {
          panel.appendChild(el('h2', { class: 'studio-overlay-title', text: title }));
          const inp = el('input', { class: 'ui-input studio-input', attrs: { type: 'text', placeholder, 'aria-label': label } });
          inp.value = value;
          const err = el('p', { class: 'studio-form-error', attrs: { role: 'alert' } });
          const submit = () => {
            const v = inp.value.trim();
            const problem = validate ? validate(v) : (v ? null : 'Required.');
            if (problem) { err.textContent = problem; inp.classList.add('ui-input--invalid'); inp.focus(); return; }
            finish(extra ? { value: v, extra: extra.getValue() } : v);
            close();
          };
          inp.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); submit(); } });
          panel.append(el('label', { class: 'studio-form-label', text: label }), inp);
          if (extra) panel.appendChild(extra.node);
          panel.append(err, el('div', { class: 'studio-form-actions' },
            button('Cancel', { variant: 'ghost', onClick: () => { finish(null); close(); } }),
            button(confirmLabel, { variant: 'primary', onClick: submit }),
          ));
          requestAnimationFrame(() => { inp.focus(); inp.select(); });
        },
      });
    });
  }

  // ---------------------------------------------------------------- quick open

  function allFileEntries() {
    const out = [];
    for (const [key, d] of state.drafts) {
      out.push({ toolKey: key, path: 'tool.json', label: `${key}/tool.json`, manifest: true });
      for (const p of Object.keys(d.files)) out.push({ toolKey: key, path: p, label: `${key}/${p}` });
    }
    if (state.serverTree) {
      const walk = (nodes) => { for (const n of nodes) { if (n.type === 'dir') walk(n.children); else out.push({ server: true, path: n.path, label: `server/${n.path}` }); } };
      walk(state.serverTree);
    }
    return out;
  }

  function openQuickOpen() {
    const entries = allFileEntries();
    let selected = 0;
    let results = [];
    openOverlay({
      cls: 'studio-overlay-quick', label: 'Quick open',
      build(panel, close) {
        const inp = el('input', { class: 'ui-input studio-input studio-quick-input', attrs: { type: 'text', placeholder: 'Go to file…  (fuzzy, e.g. "rev/js" or "popup")', 'aria-label': 'Go to file' } });
        const list = el('div', { class: 'studio-quick-list', attrs: { role: 'listbox' } });
        const hint = el('div', { class: 'studio-overlay-hint', text: '↑↓ move · Enter open · Esc close' });
        const render = () => {
          const q = inp.value.trim();
          if (!q) {
            const recent = state.recent
              .map((r) => entries.find((e) => (r.server ? e.server && e.path === r.path : !e.server && e.toolKey === r.toolKey && e.path === r.path)))
              .filter(Boolean);
            const rest = entries.filter((e) => !recent.includes(e)).slice(0, 40);
            results = [...recent, ...rest].slice(0, 60).map((e) => ({ entry: e, indices: [] }));
          } else {
            results = entries
              .map((e) => { const m = fuzzy(q, e.label); return m ? { entry: e, ...m } : null; })
              .filter(Boolean)
              .sort((a, b) => b.score - a.score)
              .slice(0, 60);
          }
          selected = clamp(selected, 0, Math.max(0, results.length - 1));
          list.replaceChildren();
          if (!results.length) { list.appendChild(el('p', { class: 'studio-quick-none', text: 'No matching files.' })); return; }
          results.forEach((r, i) => {
            const row = el('div', { class: `studio-quick-row${i === selected ? ' is-selected' : ''}`, attrs: { role: 'option', 'aria-selected': String(i === selected) } });
            row.appendChild(iconSvg(r.entry.server ? 'lock' : fileIcon(r.entry.path), 13));
            const name = el('span', { class: 'studio-quick-name' });
            name.appendChild(markMatches(r.entry.label, r.indices));
            row.appendChild(name);
            row.addEventListener('click', () => { pick(r.entry); });
            row.addEventListener('mousemove', () => { if (selected !== i) { selected = i; paintSel(); } });
            list.appendChild(row);
          });
        };
        const paintSel = () => {
          [...list.children].forEach((row, i) => {
            row.classList.toggle('is-selected', i === selected);
            row.setAttribute('aria-selected', String(i === selected));
            if (i === selected) row.scrollIntoView({ block: 'nearest' });
          });
        };
        const pick = (e) => { close(); if (e.server) openServerFile(e.path); else openFile(e.toolKey, e.path); };
        inp.addEventListener('input', () => { selected = 0; render(); });
        inp.addEventListener('keydown', (e) => {
          if (e.key === 'ArrowDown') { e.preventDefault(); selected = Math.min(selected + 1, results.length - 1); paintSel(); }
          else if (e.key === 'ArrowUp') { e.preventDefault(); selected = Math.max(selected - 1, 0); paintSel(); }
          else if (e.key === 'Enter') { e.preventDefault(); if (results[selected]) pick(results[selected].entry); }
        });
        panel.append(inp, list, hint);
        render();
      },
    });
  }

  // ---------------------------------------------------------------- global search

  async function ensureServerFile(path) {
    if (state.serverFiles.has(path)) return;
    try {
      const res = await api.request('/source/file', { query: { path } });
      state.serverFiles.set(path, typeof res.content === 'string' ? res.content : '');
    } catch { state.serverFiles.set(path, ''); }
  }

  async function bulkServerFiles(onProgress) {
    if (state.serverBulk) return state.serverBulk;
    state.serverBulk = (async () => {
      if (!state.serverTree) await loadServerTree();
      if (!state.serverTree) return;
      const paths = [];
      const walk = (nodes) => { for (const n of nodes) { if (n.type === 'dir') walk(n.children); else if ((n.bytes || 0) < 512 * 1024) paths.push(n.path); } };
      walk(state.serverTree);
      const capped = paths.slice(0, 400);
      let done = 0;
      for (let i = 0; i < capped.length; i += 6) {
        if (!alive) return;
        await Promise.all(capped.slice(i, i + 6).map(async (p) => { await ensureServerFile(p); done += 1; onProgress(done, capped.length); }));
      }
    })();
    return state.serverBulk;
  }

  function openGlobalSearch() {
    let includeServer = false;
    let caseSensitive = false, useRegex = false, wholeWord = false;
    let results = [];
    let searchTimer = null;
    openOverlay({
      cls: 'studio-overlay-search', label: 'Search all files',
      build(panel, close) {
        const inp = el('input', { class: 'ui-input studio-input', attrs: { type: 'text', placeholder: 'Search across every tool file…', 'aria-label': 'Search all files' } });
        const flags = el('div', { class: 'studio-search-flags' });
        const mkFlag = (label, title, get, set) => {
          const b = el('button', { class: 'studio-flag', attrs: { type: 'button', title, 'aria-pressed': String(get()) }, text: label });
          b.addEventListener('click', () => { set(!get()); b.classList.toggle('is-on', get()); b.setAttribute('aria-pressed', String(get())); run(); });
          b.classList.toggle('is-on', get());
          return b;
        };
        flags.append(
          mkFlag('Aa', 'Case sensitive', () => caseSensitive, (v) => { caseSensitive = v; }),
          mkFlag('W', 'Whole word', () => wholeWord, (v) => { wholeWord = v; }),
          mkFlag('.*', 'Regular expression', () => useRegex, (v) => { useRegex = v; }),
        );
        const serverLabel = el('label', { class: 'studio-search-server' });
        const serverCheck = el('input', { attrs: { type: 'checkbox' } });
        serverLabel.append(serverCheck, t(' Include server source'));
        const progress = el('span', { class: 'studio-search-progress' });
        serverLabel.appendChild(progress);
        flags.appendChild(serverLabel);
        const list = el('div', { class: 'studio-search-results' });
        const summary = el('div', { class: 'studio-overlay-hint' });
        const run = () => {
          clearTimeout(searchTimer);
          searchTimer = setTimeout(() => {
            const q = inp.value;
            results = [];
            list.replaceChildren();
            if (!q) { summary.textContent = 'Type to search. Enter opens the first result.'; return; }
            let pattern;
            try {
              const src = useRegex ? q : q.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
              pattern = new RegExp(wholeWord ? `\\b(?:${src})\\b` : src, caseSensitive ? 'g' : 'gi');
            } catch (err) { summary.textContent = `Bad pattern: ${err.message}`; return; }
            const sources = [];
            for (const [key, d] of state.drafts) {
              sources.push({ toolKey: key, path: 'tool.json', text: d.manifestText });
              for (const [p, text] of Object.entries(d.files)) sources.push({ toolKey: key, path: p, text });
            }
            if (includeServer) for (const [p, text] of state.serverFiles) sources.push({ server: true, path: p, text });
            let total = 0, truncated = false;
            for (const src of sources) {
              if (total >= 500) { truncated = true; break; }
              const lines = String(src.text || '').split('\n');
              const hits = [];
              for (let i = 0; i < lines.length && hits.length < 50; i += 1) {
                pattern.lastIndex = 0;
                const m = pattern.exec(lines[i]);
                if (m) hits.push({ line: i + 1, col: m.index + 1, len: m[0].length || 1, text: lines[i] });
              }
              if (!hits.length) continue;
              total += hits.length;
              const group = el('div', { class: 'studio-search-group' });
              const head = el('button', { class: 'studio-search-file', attrs: { type: 'button' } },
                iconSvg(src.server ? 'lock' : fileIcon(src.path), 13),
                el('span', { text: `${src.server ? 'server' : src.toolKey}/${src.path}` }),
                badge(String(hits.length), { tone: 'neutral' }),
              );
              head.addEventListener('click', () => openHit(src, hits[0]));
              group.appendChild(head);
              for (const h of hits) {
                const row = el('button', { class: 'studio-search-hit', attrs: { type: 'button' } });
                row.appendChild(el('span', { class: 'studio-search-ln', text: String(h.line) }));
                const snip = el('span', { class: 'studio-search-snippet' });
                const trimStart = Math.max(0, h.col - 40);
                const before = h.text.slice(trimStart, h.col - 1);
                const match = h.text.slice(h.col - 1, h.col - 1 + h.len);
                const after = h.text.slice(h.col - 1 + h.len, h.col - 1 + h.len + 80);
                snip.append(t((trimStart ? '…' : '') + before));
                const mark = document.createElement('mark'); mark.textContent = match; snip.appendChild(mark);
                snip.append(t(after));
                row.appendChild(snip);
                row.addEventListener('click', () => openHit(src, h));
                group.appendChild(row);
                results.push({ src, hit: h });
              }
              list.appendChild(group);
            }
            summary.textContent = total
              ? `${total}${truncated ? '+' : ''} match${total === 1 ? '' : 'es'} · Enter opens the first · Esc closes`
              : 'No matches.';
          }, 150);
        };
        const openHit = (src, h) => {
          close();
          const goto = { line: h.line, col: h.col, len: h.len };
          if (src.server) openServerFile(src.path, goto);
          else openFile(src.toolKey, src.path, goto);
        };
        serverCheck.addEventListener('change', async () => {
          includeServer = serverCheck.checked;
          if (includeServer && !state.serverBulk) {
            progress.textContent = ' loading server files…';
            await bulkServerFiles((done, total) => { progress.textContent = ` ${done}/${total}`; });
            progress.textContent = '';
          }
          run();
        });
        inp.addEventListener('input', run);
        inp.addEventListener('keydown', (e) => { if (e.key === 'Enter' && results.length) { e.preventDefault(); openHit(results[0].src, results[0].hit); } });
        panel.append(el('h2', { class: 'studio-overlay-title', text: 'Search all files' }), inp, flags, list, summary);
        run();
      },
    });
  }

  // ---------------------------------------------------------------- shortcuts

  function openShortcuts() {
    const rows = [
      ['Ctrl+S', 'Save the active tool'],
      ['Ctrl+P', 'Quick open file'],
      ['Ctrl+Shift+F', 'Search across all files'],
      ['Ctrl+F', 'Search in the open file'],
      ['Ctrl+G', 'Go to line'],
      ['Ctrl+D', 'Select next occurrence'],
      ['Ctrl+/', 'Toggle comment'],
      ['Alt+↑ / ↓', 'Move line up / down'],
      ['Ctrl+Shift+K', 'Delete line'],
      ['Tab / Shift+Tab', 'Indent / outdent'],
      ['Ctrl+N', 'New file in the active tool'],
      ['F2', 'Rename the focused file'],
      ['Delete', 'Delete the focused file'],
      ['Alt+W', 'Close the focused tab'],
      ['Alt+← / →', 'Previous / next tab'],
      ['Ctrl+K', 'Command palette (shell)'],
      ['Esc', 'Close the top overlay'],
    ];
    openOverlay({
      cls: 'studio-overlay-form', label: 'Keyboard shortcuts',
      build(panel, close) {
        panel.appendChild(el('h2', { class: 'studio-overlay-title', text: 'Keyboard shortcuts' }));
        const table = el('div', { class: 'studio-shortcuts' });
        for (const [keys, desc] of rows) {
          table.append(el('kbd', { text: keys }), el('span', { text: desc }));
        }
        panel.append(table, el('div', { class: 'studio-form-actions' }, button('Close', { variant: 'secondary', onClick: close })));
      },
    });
  }

  // ---------------------------------------------------------------- file actions

  function targetDirFor(toolKey) {
    const focus = state.focusNode || '';
    if (focus.startsWith(`dir:${toolKey}/`)) return focus.slice(5 + toolKey.length + 1);
    if (focus.startsWith(`file:${toolKey}/`)) {
      const p = focus.slice(5 + toolKey.length + 1);
      return p.includes('/') ? p.slice(0, p.lastIndexOf('/')) : '';
    }
    const d = state.drafts.get(toolKey);
    return (d && d.folder) || `tools/${toolKey}`;
  }

  async function newFileFlow(toolKey = null, dir = null) {
    const key = toolKey || activeToolKey();
    if (!key) { toast('Select a tool first.', { kind: 'warning' }); return; }
    const d = ensureDraft(key);
    const base = dir != null ? dir : targetDirFor(key);
    const value = await inputModal({
      title: 'New file', label: `Path inside ${d.id || 'tool'}`,
      value: base ? `${base}/` : '', placeholder: 'tools/my-tool/content.js',
      confirmLabel: 'Create file',
      validate: (v) => {
        const p = normalizePath(v);
        if (!p) return 'Enter a valid relative path.';
        if (p.endsWith('/')) return 'Enter a file path, not a folder.';
        if (d.files[p] != null) return 'That file already exists.';
        if (!TEXT_EXT.test(p)) return 'Text files only (.js, .json, .css, .html, .md, …).';
        return null;
      },
    });
    if (!value) return;
    const p = normalizePath(value);
    d.files[p] = starterFor(p);
    scheduleDraft(key);
    expandAncestors(key, p);
    state.expanded.add(`tool:${key}`);
    savePrefs();
    paintExplorer();
    openFile(key, p);
    paintSaveBar();
    toast(`Created ${p}.`, { kind: 'success' });
  }

  function manifestRefs(d, path) {
    const refs = [];
    let m;
    try { m = JSON.parse(d.manifestText || '{}'); } catch { return refs; }
    const quoted = `"${path}"`;
    if (d.manifestText.includes(quoted)) {
      if (Array.isArray(m.backgroundScripts) && m.backgroundScripts.includes(path)) refs.push('backgroundScripts');
      if (m.popup === path) refs.push('popup');
      if (m.declarativeNetRequestRules === path) refs.push('declarativeNetRequestRules');
      if (Array.isArray(m.contentScripts)) {
        m.contentScripts.forEach((cs, i) => {
          if ((cs.js || []).includes(path)) refs.push(`contentScripts[${i}].js`);
          if ((cs.css || []).includes(path)) refs.push(`contentScripts[${i}].css`);
        });
      }
      if (!refs.length) refs.push('tool.json');
    }
    return refs;
  }

  function rewriteManifestPath(d, oldPath, newPath) {
    const quotedOld = JSON.stringify(oldPath);
    const quotedNew = JSON.stringify(newPath);
    if (newPath == null) {
      try {
        const m = JSON.parse(d.manifestText || '{}');
        if (Array.isArray(m.backgroundScripts)) m.backgroundScripts = m.backgroundScripts.filter((p) => p !== oldPath);
        if (m.popup === oldPath) m.popup = null;
        if (m.declarativeNetRequestRules === oldPath) m.declarativeNetRequestRules = null;
        if (Array.isArray(m.contentScripts)) {
          for (const cs of m.contentScripts) {
            if (Array.isArray(cs.js)) cs.js = cs.js.filter((p) => p !== oldPath);
            if (Array.isArray(cs.css)) cs.css = cs.css.filter((p) => p !== oldPath);
          }
        }
        d.manifestText = JSON.stringify(m, null, 2);
      } catch {}
      return;
    }
    d.manifestText = d.manifestText.split(quotedOld).join(quotedNew);
  }

  async function renameFileFlow(toolKey, oldPath) {
    const d = state.drafts.get(toolKey);
    if (!d || d.files[oldPath] == null) return;
    const refs = manifestRefs(d, oldPath);
    let updateRefs = refs.length > 0;
    const result = await inputModal({
      title: 'Rename file', label: 'New path', value: oldPath, confirmLabel: 'Rename',
      validate: (v) => {
        const p = normalizePath(v);
        if (!p) return 'Enter a valid relative path.';
        if (p === oldPath) return 'That is the current path.';
        if (d.files[p] != null) return 'A file with that path already exists.';
        return null;
      },
      extra: refs.length ? {
        node: (() => {
          const wrap = el('label', { class: 'studio-form-check' });
          const cb = el('input', { attrs: { type: 'checkbox', checked: '' } });
          cb.checked = true;
          cb.addEventListener('change', () => { updateRefs = cb.checked; });
          wrap.append(cb, t(` Update ${refs.length} reference${refs.length === 1 ? '' : 's'} in tool.json (${refs.join(', ')})`));
          return wrap;
        })(),
        getValue: () => updateRefs,
      } : null,
    });
    if (!result) return;
    const newPath = normalizePath(result.value);
    applyRename(toolKey, oldPath, newPath, result.extra ? result.extra : updateRefs);
  }

  function applyRename(toolKey, oldPath, newPath, updateRefs) {
    const d = state.drafts.get(toolKey);
    if (!d || d.files[oldPath] == null || d.files[newPath] != null) return;
    d.files[newPath] = d.files[oldPath];
    delete d.files[oldPath];
    if (updateRefs) rewriteManifestPath(d, oldPath, newPath);
    const oldKey = tabKeyFor(toolKey, oldPath);
    const tab = state.tabs.find((x) => x.key === oldKey);
    if (tab) {
      const newKey = tabKeyFor(toolKey, newPath);
      tab.key = newKey; tab.path = newPath; tab.virtual = null;
      const view = state.views.get(oldKey);
      if (view) { state.views.delete(oldKey); state.views.set(newKey, view); view.handle.setPath(newPath); }
      const cur = state.cursor.get(oldKey);
      if (cur) { state.cursor.delete(oldKey); state.cursor.set(newKey, cur); }
      if (state.activeTabKey === oldKey) state.activeTabKey = newKey;
    }
    expandAncestors(toolKey, newPath);
    scheduleDraft(toolKey); savePrefs();
    paintExplorer(); paintTabs(); paintCrumbs(); paintSaveBar(); paintStatus();
    toast(`Renamed to ${newPath}${updateRefs ? ' — tool.json updated' : ''}.`, { kind: 'success' });
  }

  function duplicateFile(toolKey, path) {
    const d = state.drafts.get(toolKey);
    if (!d || d.files[path] == null) return;
    const dot = path.lastIndexOf('.');
    const stem = dot > path.lastIndexOf('/') ? path.slice(0, dot) : path;
    const ext = dot > path.lastIndexOf('/') ? path.slice(dot) : '';
    let next = `${stem}-copy${ext}`, i = 2;
    while (d.files[next] != null) { next = `${stem}-copy-${i}${ext}`; i += 1; }
    d.files[next] = d.files[path];
    scheduleDraft(toolKey);
    paintExplorer();
    openFile(toolKey, next);
    paintSaveBar();
    toast(`Duplicated to ${next}.`, { kind: 'success' });
  }

  async function deleteFileFlow(toolKey, path) {
    const d = state.drafts.get(toolKey);
    if (!d || d.files[path] == null) return;
    const refs = manifestRefs(d, path);
    const ok = await createConfirm({
      title: `Delete ${path}?`,
      message: refs.length
        ? `This file is referenced in tool.json (${refs.join(', ')}). Deleting removes the file and those references. You can undo for 10 seconds.`
        : 'The file is removed from the draft. You can undo for 10 seconds.',
      confirmLabel: 'Delete file', destructive: true,
    });
    if (!ok || !alive) return;
    const content = d.files[path];
    const manifestBefore = d.manifestText;
    delete d.files[path];
    if (refs.length) rewriteManifestPath(d, path, null);
    closeTab(tabKeyFor(toolKey, path));
    scheduleDraft(toolKey);
    paintExplorer(); paintSaveBar(); paintStatus();
    setUndo(`Deleted ${path}`, () => {
      const dd = state.drafts.get(toolKey);
      if (!dd) return;
      dd.files[path] = content;
      dd.manifestText = manifestBefore;
      scheduleDraft(toolKey);
      paintExplorer(); openFile(toolKey, path); paintSaveBar();
      toast(`Restored ${path}.`, { kind: 'success' });
    });
  }

  function downloadText(filename, text) {
    const blob = new Blob([text], { type: 'text/plain;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = el('a', { attrs: { href: url, download: filename } });
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 4000);
  }

  function downloadFile(toolKey, path) {
    const d = state.drafts.get(toolKey);
    if (!d) return;
    const text = path === 'tool.json' && d.files[path] == null ? d.manifestText : d.files[path];
    downloadText(path.split('/').pop(), text == null ? '' : text);
  }

  function downloadTool(toolKey) {
    const d = state.drafts.get(toolKey);
    if (!d) return;
    try {
      const payload = payloadFromDraft(d);
      downloadText(`${d.id}.tool.json`, JSON.stringify(payload, null, 2));
    } catch (err) { toast(err.message, { kind: 'danger', duration: 8000 }); }
  }

  async function copyText(text) {
    try { await navigator.clipboard.writeText(text); toast('Copied.', { kind: 'success', duration: 1600 }); }
    catch {
      const ta = el('textarea', { class: 'studio-clip-helper' });
      ta.value = text; document.body.appendChild(ta); ta.select();
      try { document.execCommand('copy'); toast('Copied.', { kind: 'success', duration: 1600 }); }
      catch { toast('Copy failed.', { kind: 'danger' }); }
      ta.remove();
    }
  }

  // ---------------------------------------------------------------- tool actions

  function startNewDraft() {
    if (state.drafts.has(NEW_KEY)) {
      state.activeToolKey = NEW_KEY;
      state.expanded.add(`tool:${NEW_KEY}`);
      paintExplorer(); paintSaveBar(); paintToolbar();
      const d = state.drafts.get(NEW_KEY);
      const first = Object.keys(d.files).sort()[0];
      if (first) openFile(NEW_KEY, first);
      state.propertiesOpen = true; paintProps(); paintToolbar();
      return;
    }
    const d = emptyDraft();
    state.drafts.set(NEW_KEY, d);
    state.activeToolKey = NEW_KEY;
    state.expanded.add(`tool:${NEW_KEY}`);
    state.propertiesOpen = true;
    paintExplorer(); paintProps(); paintToolbar(); paintSaveBar();
    openFile(NEW_KEY, Object.keys(d.files)[0]);
  }

  async function saveActiveTool() {
    const key = activeToolKey();
    const d = key ? state.drafts.get(key) : null;
    if (!d || state.saving) return;
    if (!isToolDirty(key)) { toast('No changes to save.', { kind: 'info', duration: 1800 }); return; }
    let payload;
    try { payload = payloadFromDraft(d); }
    catch (err) { state.saveError = err.message; paintSaveBar(); return; }
    if (state.confirmSaves) {
      const df = dirtyFiles(key);
      const n = df.added.length + df.changed.length + df.removed.length + (df.manifest ? 1 : 0);
      const ok = await createConfirm({
        title: d.isNew ? `Create tool "${payload.id}"?` : `Save "${payload.id}"?`,
        message: `${n ? `${n} file${n === 1 ? '' : 's'} changed. ` : ''}${df.meta ? 'Properties changed. ' : ''}The extension picks this up on its next sync. You can turn this confirmation off in the toolbar.`,
        confirmLabel: d.isNew ? 'Create tool' : 'Save',
      });
      if (!ok || !alive) return;
    }
    state.saving = true; state.saveError = null; paintSaveBar(); paintToolbar();
    try {
      const res = d.isNew ? await api.tools.create(payload) : await api.tools.update(d.id, payload);
      if (!alive) return;
      const tool = res.tool || payload;
      const savedKey = tool.id || d.id;
      state.revision = Number.isFinite(res.revision) ? res.revision : state.revision;
      if (d.isNew) {
        state.drafts.delete(NEW_KEY);
        clearDraftStorage(NEW_KEY);
        for (const tab of state.tabs.filter((x) => x.toolKey === NEW_KEY)) {
          const oldKey = tab.key;
          tab.toolKey = savedKey;
          tab.key = tabKeyFor(savedKey, tab.path);
          const view = state.views.get(oldKey);
          if (view) { state.views.delete(oldKey); state.views.set(tab.key, view); }
          if (state.activeTabKey === oldKey) state.activeTabKey = tab.key;
        }
        state.expanded.delete(`tool:${NEW_KEY}`);
        state.expanded.add(`tool:${savedKey}`);
        if (state.activeToolKey === NEW_KEY) state.activeToolKey = savedKey;
      }
      const fresh = draftFromTool(tool);
      state.drafts.set(savedKey, fresh);
      state.snapshots.set(savedKey, snapshotOf(fresh));
      clearDraftStorage(savedKey);
      if (!state.tools.some((x) => x.id === savedKey)) state.tools.push(tool);
      else state.tools = state.tools.map((x) => (x.id === savedKey ? tool : x));
      syncViewsForTool(savedKey);
      toast(`${d.isNew ? 'Created' : 'Saved'} "${savedKey}" · rev ${state.revision ?? '?'}.`, { kind: 'success' });
    } catch (err) {
      if (!alive) return;
      state.saveError = err && err.message ? err.message : 'Save failed.';
    } finally {
      if (alive) { state.saving = false; paintAll(); }
    }
  }

  async function revertTool(key) {
    if (!key) return;
    const d = state.drafts.get(key);
    if (!d || !isToolDirty(key)) return;
    const ok = await createConfirm({
      title: `Revert "${d.id || 'new tool'}"?`,
      message: d.isNew ? 'The unsaved new tool draft is discarded.' : 'All unsaved edits in this tool are discarded and the server copy is restored.',
      confirmLabel: 'Revert', destructive: true,
    });
    if (!ok || !alive) return;
    discardDraft(key);
  }

  function discardDraft(key) {
    clearDraftStorage(key);
    if (key === NEW_KEY) {
      state.drafts.delete(NEW_KEY);
      closeTabsForTool(NEW_KEY);
      state.activeToolKey = state.tools[0] ? state.tools[0].id : null;
    } else {
      const tool = state.tools.find((x) => x.id === key);
      if (tool) {
        const fresh = draftFromTool(tool);
        state.drafts.set(key, fresh);
        state.snapshots.set(key, snapshotOf(fresh));
        syncViewsForTool(key);
      }
    }
    state.saveError = null;
    paintAll();
    toast('Draft discarded.', { kind: 'info', duration: 2000 });
  }

  function revertFile(tab) {
    const d = state.drafts.get(tab.toolKey);
    const snap = state.snapshots.get(tab.toolKey);
    if (!d || !snap) return;
    if (tab.virtual === 'manifest') d.manifestText = snap.manifest;
    else if (snap.files[tab.path] != null) d.files[tab.path] = snap.files[tab.path];
    else delete d.files[tab.path];
    const entry = state.views.get(tab.key);
    if (entry) entry.handle.setDoc(tabContent(tab));
    scheduleDraft(tab.toolKey);
    state.diffMode = false;
    paintAll();
    toast(`Reverted ${tab.path}.`, { kind: 'success' });
  }

  async function deleteToolFlow(key) {
    if (!key || key === NEW_KEY) return;
    const tool = state.tools.find((x) => x.id === key);
    if (!tool) return;
    const ok = await createConfirm({
      title: `Delete tool "${key}"?`,
      message: 'The tool and all of its source files are removed from the server. The extension stops syncing it after the next refresh. You can undo for 10 seconds.',
      confirmLabel: 'Delete tool', destructive: true,
    });
    if (!ok || !alive) return;
    state.saving = true; paintSaveBar(); paintToolbar();
    try {
      const res = await api.tools.remove(key);
      if (!alive) return;
      state.revision = Number.isFinite(res.revision) ? res.revision : state.revision;
      const removed = tool;
      state.drafts.delete(key); state.snapshots.delete(key); clearDraftStorage(key);
      closeTabsForTool(key);
      state.tools = state.tools.filter((x) => x.id !== key);
      state.activeToolKey = state.tools[0] ? state.tools[0].id : null;
      toast(`Tool "${key}" deleted.`, { kind: 'success' });
      setUndo(`Deleted tool "${key}"`, async () => {
        try {
          await api.tools.create(draftFromTool(removed) && payloadFromDraft(draftFromTool(removed)));
          toast(`Restored "${key}".`, { kind: 'success' });
          await loadCatalog({ preserveSelection: false });
        } catch (err) { toast(err && err.message ? err.message : 'Restore failed.', { kind: 'danger', duration: 8000 }); }
      });
    } catch (err) {
      if (alive) toast(err && err.message ? err.message : 'Delete failed.', { kind: 'danger', duration: 8000 });
    } finally {
      if (alive) { state.saving = false; paintAll(); }
    }
  }

  async function reloadCatalog() {
    if (anyDirty()) {
      const ok = await createConfirm({
        title: 'Reload with unsaved changes?',
        message: 'Server snapshots refresh. Your local drafts stay in the editor and keep their unsaved marks.',
        confirmLabel: 'Reload',
      });
      if (!ok || !alive) return;
    }
    await loadCatalog({ preserveSelection: true });
  }

  // ---------------------------------------------------------------- uploads & drops

  const jsonInput = el('input', { class: 'studio-hidden-input', attrs: { type: 'file', accept: '.json,application/json', 'aria-hidden': 'true', tabindex: '-1' } });
  const filesInput = el('input', { class: 'studio-hidden-input', attrs: { type: 'file', multiple: '', 'aria-hidden': 'true', tabindex: '-1' } });
  root.append(jsonInput, filesInput);

  jsonInput.addEventListener('change', async () => {
    const file = jsonInput.files && jsonInput.files[0];
    jsonInput.value = '';
    if (!file) return;
    let parsed;
    try { parsed = JSON.parse(await file.text()); }
    catch { toast('That file is not valid JSON.', { kind: 'danger' }); return; }
    if (anyDirty()) {
      const ok = await createConfirm({
        title: 'Upload and replace?',
        message: 'Uploading replaces matching tools on the server. Unsaved drafts for those tools are discarded.',
        confirmLabel: 'Upload and replace', destructive: true,
      });
      if (!ok || !alive) return;
    }
    try {
      const res = await api.tools.import(parsed);
      if (!alive) return;
      const ids = Array.isArray(res.imported) ? res.imported : (Array.isArray(res.tools) ? res.tools.map((x) => x.id) : []);
      state.revision = Number.isFinite(res.revision) ? res.revision : state.revision;
      for (const id of ids) { state.drafts.delete(id); state.snapshots.delete(id); clearDraftStorage(id); }
      toast(ids.length === 1 ? `Imported "${ids[0]}".` : `Imported ${ids.length} tools.`, { kind: 'success' });
      await loadCatalog({ preserveSelection: false });
      if (ids[0]) {
        const d = ensureDraft(ids[0]);
        const first = d && Object.keys(d.files).sort()[0];
        if (first) openFile(ids[0], first);
      }
    } catch (err) { toast(err && err.message ? err.message : 'Upload failed.', { kind: 'danger', duration: 8000 }); }
  });

  async function ingestFiles(fileList, toolKey, dir) {
    const d = ensureDraft(toolKey);
    if (!d) { toast('Select a tool first.', { kind: 'warning' }); return; }
    let added = 0, skipped = 0;
    for (const file of [...fileList]) {
      const rel = normalizePath(file.webkitRelativePath || file.name);
      if (!rel || !TEXT_EXT.test(rel) || file.size > MAX_UPLOAD_BYTES) { skipped += 1; continue; }
      const target = normalizePath(dir ? `${dir}/${rel}` : rel);
      if (!target) { skipped += 1; continue; }
      let text;
      try { text = await file.text(); } catch { skipped += 1; continue; }
      if (text.includes('\u0000')) { skipped += 1; continue; }
      d.files[target] = text;
      expandAncestors(toolKey, target);
      added += 1;
    }
    if (added) {
      state.expanded.add(`tool:${toolKey}`);
      scheduleDraft(toolKey); savePrefs();
      paintExplorer(); paintSaveBar();
      toast(`Added ${added} file${added === 1 ? '' : 's'}${skipped ? ` · ${skipped} skipped (type/size)` : ''}.`, { kind: 'success' });
    } else toast('No usable text files in that drop.', { kind: 'warning' });
  }

  filesInput.addEventListener('change', async () => {
    const list = filesInput.files;
    const key = activeToolKey();
    filesInput.value = '';
    if (!list || !list.length) return;
    if (!key) { toast('Select a tool first.', { kind: 'warning' }); return; }
    await ingestFiles(list, key, targetDirFor(key));
  });

  function handleDrop(n, e) {
    const internal = e.dataTransfer.getData('application/x-studio-file');
    if (internal) {
      let payload;
      try { payload = JSON.parse(internal); } catch { return; }
      if (n.type === 'tool' && payload.toolKey === n.toolKey) return;
      if (n.type === 'dir' || n.type === 'tool') {
        if (payload.toolKey !== (n.toolKey || null)) { toast('Move files within the same tool.', { kind: 'warning' }); return; }
        const dir = n.type === 'dir' ? n.path : '';
        const newPath = normalizePath(dir ? `${dir}/${payload.path.split('/').pop()}` : payload.path.split('/').pop());
        if (!newPath || newPath === payload.path) return;
        const d = state.drafts.get(payload.toolKey);
        if (d.files[newPath] != null) { toast('A file with that name already exists there.', { kind: 'danger' }); return; }
        const refs = manifestRefs(d, payload.path);
        applyRename(payload.toolKey, payload.path, newPath, refs.length > 0);
      }
      return;
    }
    if (e.dataTransfer.files && e.dataTransfer.files.length) {
      if (n.type === 'serverRoot') { toast('Server source is read-only.', { kind: 'warning' }); return; }
      const key = n.toolKey || activeToolKey();
      if (!key) { toast('Select a tool first.', { kind: 'warning' }); return; }
      const dir = n.type === 'dir' ? n.path : targetDirFor(key);
      ingestFiles(e.dataTransfer.files, key, dir);
    }
  }

  // ---------------------------------------------------------------- resizer

  let drag = null;
  resizer.addEventListener('mousedown', (e) => {
    drag = { x: e.clientX, w: state.explorerWidth };
    e.preventDefault();
    document.body.classList.add('studio-resizing');
  });
  resizer.addEventListener('keydown', (e) => {
    if (e.key === 'ArrowLeft') { state.explorerWidth = clamp(state.explorerWidth - 16, 200, 480); paintExplorer(); savePrefs(); }
    if (e.key === 'ArrowRight') { state.explorerWidth = clamp(state.explorerWidth + 16, 200, 480); paintExplorer(); savePrefs(); }
  });
  const onResizeMove = (e) => {
    if (!drag) return;
    state.explorerWidth = clamp(drag.w + (e.clientX - drag.x), 200, 480);
    explorerHost.style.width = `${state.explorerWidth}px`;
  };
  const onResizeUp = () => {
    if (!drag) return;
    drag = null;
    document.body.classList.remove('studio-resizing');
    savePrefs();
  };
  document.addEventListener('mousemove', onResizeMove);
  document.addEventListener('mouseup', onResizeUp);

  // ---------------------------------------------------------------- global keys / lifecycle

  const onKey = (e) => {
    if (!alive) return;
    if (overlayStack.length) return;
    const mod = e.ctrlKey || e.metaKey;
    const k = e.key.toLowerCase();
    if (mod && k === 's') { e.preventDefault(); e.stopPropagation(); saveActiveTool(); return; }
    if (mod && e.shiftKey && k === 'f') { e.preventDefault(); e.stopPropagation(); openGlobalSearch(); return; }
    if (mod && k === 'p') { e.preventDefault(); e.stopPropagation(); openQuickOpen(); return; }
    if (mod && k === 'n' && !e.shiftKey) {
      const tag = (e.target.tagName || '').toLowerCase();
      if (tag === 'input' || tag === 'textarea') return;
      e.preventDefault(); e.stopPropagation(); newFileFlow(); return;
    }
    if (e.altKey && k === 'arrowright') {
      const idx = state.tabs.findIndex((x) => x.key === state.activeTabKey);
      if (idx >= 0 && idx < state.tabs.length - 1) { e.preventDefault(); activateTab(state.tabs[idx + 1].key); }
      return;
    }
    if (e.altKey && k === 'arrowleft') {
      const idx = state.tabs.findIndex((x) => x.key === state.activeTabKey);
      if (idx > 0) { e.preventDefault(); activateTab(state.tabs[idx - 1].key); }
      return;
    }
    if (e.altKey && k === 'w') {
      if (state.activeTabKey) { e.preventDefault(); closeTab(state.activeTabKey); }
    }
  };
  document.addEventListener('keydown', onKey, true);

  const beforeUnload = (e) => {
    if (!anyDirty()) return;
    flushAllDrafts();
    e.preventDefault();
    e.returnValue = '';
  };
  window.addEventListener('beforeunload', beforeUnload);

  function cleanup() {
    if (!alive) return;
    flushAllDrafts();
    alive = false;
    document.removeEventListener('keydown', onKey, true);
    document.removeEventListener('mousemove', onResizeMove);
    document.removeEventListener('mouseup', onResizeUp);
    window.removeEventListener('beforeunload', beforeUnload);
    closeMenu();
    clearUndo();
    destroyDiff();
    for (const key of [...state.views.keys()]) destroyView(key);
    for (const entry of overlayStack.slice()) entry.close();
  }

  // ---------------------------------------------------------------- init

  (async () => {
    paintToolbar(); paintExplorer(); paintEditorEmpty(); paintStatus();
    try {
      const mod = await import('/ui/vendor/editor.bundle.js');
      if (mod && typeof mod.createEditor === 'function') state.editorApi = mod;
      else state.fallback = true;
    } catch { state.fallback = true; }
    if (!alive) return;
    await loadCatalog();
  })();

  const handle = {
    el: root,
    canLeave: async () => {
      if (!anyDirty()) return true;
      flushAllDrafts();
      return createConfirm({
        title: 'Leave Code Studio?',
        message: 'You have unsaved edits. They are kept as local drafts and restored when you come back.',
        confirmLabel: 'Leave',
      });
    },
    onEvent: (event) => {
      if (!alive || !event || event.type !== 'tools.changed') return;
      if (!anyDirty() && !state.saving) loadCatalog({ preserveSelection: true });
      else { state.remoteChanged = true; paintSaveBar(); }
    },
    unmount: cleanup,
    destroy: cleanup,
    dispose: cleanup,
  };
  return handle;
}

export default { mount };