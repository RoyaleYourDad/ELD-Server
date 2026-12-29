// The tools, with every published version kept so a bad one can be rolled back.
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { all, get, meta, run, setMeta, tx } from './db.js';
import { Oops, need } from './errors.js';
import { note } from './log.js';
import { tell } from './live.js';
import { ROOT } from './settings.js';

const KEEP_VERSIONS = 40;
const pack = (files) => zlib.deflateRawSync(JSON.stringify(files));
const unpack = (blob) => JSON.parse(zlib.inflateRawSync(blob).toString());

// ---- Checking a tool before it goes out ----------------------------------------

const list = (value, field, max = 250) => {
  if (value === undefined || value === null) return [];
  need(Array.isArray(value) && value.length <= max && value.every((v) => typeof v === 'string'), `${field} must be a list of texts.`);
  return [...new Set(value.map((v) => v.trim()).filter(Boolean))];
};
const text = (value, max) => String(value ?? '').trim().slice(0, max);

function filePath(value, field) {
  const clean = String(value).trim().replace(/\\/g, '/').replace(/^\.\//, '');
  need(clean.length <= 300 && /^[\w.@/-]+$/.test(clean) && clean.split('/').every((part) => part && part !== '.' && part !== '..'), `${field}: "${value}" is not a valid file path.`);
  return clean;
}

export function checkTool(input) {
  need(input && typeof input === 'object' && !Array.isArray(input), 'A tool must be an object.');
  const id = text(input.id, 64);
  need(/^[a-z0-9][a-z0-9_-]*$/.test(id), 'The tool ID can only have small letters, digits, - and _.');
  const name = text(input.name, 120);
  need(name, 'Give the tool a name.');

  need(input.files && typeof input.files === 'object' && Object.keys(input.files).length, 'The tool has no files.');
  const files = {};
  let size = 0;
  for (const [file, body] of Object.entries(input.files)) {
    need(typeof body === 'string', `${file} is not text.`);
    size += body.length;
    files[filePath(file, 'File')] = body;
  }
  need(Object.keys(files).length <= 250 && size <= 3e6, 'The tool is too large (250 files or 3 MB at most).');
  const known = (file, field) => {
    const clean = filePath(file, field);
    need(clean in files, `${field} needs ${clean}, but the tool has no such file.`);
    return clean;
  };

  const sites = list(input.sites, 'Sites', 40).map((site) => site.toLowerCase());
  for (const site of sites) need(/^(\*\.)?[a-z0-9]([a-z0-9.-]*[a-z0-9])?$/.test(site), `${site} is not a site name. Example: dash.rtelogs.com`);
  const patterns = (value, field) => list(value, field, 80).map((pattern) => {
    need(/^(https?|\*):\/\/[^/\s]+(\/.*)?$/.test(pattern), `${pattern} is not a page pattern. Example: https://dash.rtelogs.com/*`);
    return pattern;
  });
  const sitePatterns = sites.map((site) => `https://${site}/*`);
  const matches = patterns(input.matches, 'Pages');

  const contentScripts = (Array.isArray(input.contentScripts) ? input.contentScripts : []).map((script, i) => {
    const field = `Page script ${i + 1}`;
    const own = patterns(script?.matches, field);
    const js = list(script?.js, field).map((file) => known(file, field));
    const css = list(script?.css, field).map((file) => known(file, field));
    need(js.length || css.length, `${field} has no files.`);
    need(own.length || sitePatterns.length, `${field} has no pages to run on.`);
    return {
      matches: own.length ? own : sitePatterns, js, css,
      runAt: ['document_start', 'document_end'].includes(script.runAt) ? script.runAt : 'document_idle',
      world: script.world === 'MAIN' ? 'MAIN' : 'USER_SCRIPT',
    };
  });
  const backgroundScripts = list(input.backgroundScripts, 'Background', 20).map((file) => known(file, 'Background'));
  const popup = input.popup ? known(input.popup, 'Screen') : null;
  need(contentScripts.length || backgroundScripts.length || popup, 'The tool does nothing yet: add a page script, a background script or a screen.');
  let rules = null;
  if (input.declarativeNetRequestRules) {
    rules = known(input.declarativeNetRequestRules, 'Header rules');
    try {
      need(Array.isArray(JSON.parse(files[rules])), '');
    } catch {
      throw new Oops(400, `${rules} must be a JSON list.`);
    }
  }
  return {
    files,
    meta: {
      id, name, shortName: text(input.shortName, 40) || name.slice(0, 40), tagline: text(input.tagline, 300) || name, description: text(input.description, 6000),
      sites, matches: matches.length ? matches : sitePatterns,
      icon: /^[a-z0-9-]{1,40}$/i.test(input.icon || '') ? input.icon : 'wrench', color: /^#[0-9a-f]{3,8}$/i.test(input.color || '') ? input.color : '#00704f',
      auto: input.auto !== false, optIn: input.optIn === true, hidden: input.hidden === true, builtIn: input.builtIn === true, maintenance: text(input.maintenance, 40) || null,
      folder: input.folder ? filePath(input.folder, 'Folder') : null, popup, version: text(input.version, 40), runtime: 'remote',
      contentScripts, backgroundScripts, declarativeNetRequestRules: rules,
    },
  };
}

// ---- Reading ---------------------------------------------------------------------

const cache = new Map(); // `${id}:${version}` -> { meta, files }
export const forgetVersions = () => cache.clear();
export function versionOf(id, version) {
  const key = `${id}:${version}`;
  if (!cache.has(key)) {
    const row = get('SELECT meta, files FROM tool_versions WHERE tool_id = ? AND version = ?', id, version);
    if (!row) return null;
    if (cache.size > 24) cache.delete(cache.keys().next().value);
    cache.set(key, { meta: JSON.parse(row.meta), files: unpack(row.files) });
  }
  return cache.get(key);
}

// The live version of a tool, as the extensions see it. A paused tool has
// nothing to run, which stops it in every version of the extension.
function forExtensions(row) {
  const { meta: info, files } = versionOf(row.id, row.version);
  const paused = row.paused ? { contentScripts: [], backgroundScripts: [], popup: null, declarativeNetRequestRules: null, paused: true } : {};
  return { ...info, ...paused, files, updatedAt: row.stamp };
}
export const liveTools = () => all('SELECT * FROM tools ORDER BY position').map(forExtensions);
export function liveTool(id) {
  const row = get('SELECT * FROM tools WHERE id = ?', id);
  return row ? forExtensions(row) : null;
}
export const toolsState = () => meta('tools', { revision: 0, updatedAt: null });
export const stamps = () => all('SELECT id, stamp FROM tools ORDER BY position');

export function toolList() {
  return all(`SELECT t.id, t.version, t.paused, t.stamp, v.at, v.by, v.note, v.meta, (SELECT COUNT(*) FROM tool_versions WHERE tool_id = t.id) AS versions
    FROM tools t JOIN tool_versions v ON v.tool_id = t.id AND v.version = t.version ORDER BY t.position`)
    .map(({ meta: info, paused, ...row }) => ({ ...row, paused: paused === 1, meta: JSON.parse(info) }));
}
export const versions = (id) => all('SELECT version, at, by, note, changed, json_extract(meta, \'$.version\') AS label FROM tool_versions WHERE tool_id = ? ORDER BY version DESC', id)
  .map((row) => ({ ...row, changed: JSON.parse(row.changed) }));

// ---- Changing ----------------------------------------------------------------------

let lastStamp = 0;
function touched(id) {
  lastStamp = Math.max(Date.now(), lastStamp + 1); // extensions compare stamps, so no two may be equal
  const at = new Date(lastStamp).toISOString();
  run('UPDATE tools SET stamp = ? WHERE id = ?', at, id);
  setMeta('tools', { revision: toolsState().revision + 1, updatedAt: at });
}

export function changesBetween(before, after) {
  const names = new Set([...Object.keys(before.files), ...Object.keys(after.files)]);
  const out = [...names].filter((name) => before.files[name] !== after.files[name])
    .map((name) => ({ file: name, kind: !(name in before.files) ? 'added' : !(name in after.files) ? 'removed' : 'changed' }));
  if (JSON.stringify(before.meta) !== JSON.stringify(after.meta)) out.push({ file: 'settings', kind: 'changed' });
  return out;
}

// base: the version the editor started from, so two people cannot overwrite each other.
export function publish(input, { who, message = '', base = null, quiet = false } = {}) {
  const checked = checkTool(input);
  const { id, name } = checked.meta;
  const now = get('SELECT * FROM tools WHERE id = ?', id);
  if (now && base !== null && base !== now.version) throw new Oops(409, `${name} changed while you were editing (now version ${now.version}). Reload it first.`);
  const before = now ? versionOf(id, now.version) : { files: {}, meta: {} };
  const changed = changesBetween(before, checked);
  if (now && !changed.length) return { id, version: now.version, unchanged: true };
  const version = (get('SELECT MAX(version) AS n FROM tool_versions WHERE tool_id = ?', id).n || 0) + 1;
  tx(() => {
    run('INSERT INTO tool_versions VALUES (?, ?, ?, ?, ?, ?, ?, ?)', id, version, JSON.stringify(checked.meta), pack(checked.files), text(message, 300), JSON.stringify(now ? changed.slice(0, 60) : []), Date.now(), who);
    if (now) run('UPDATE tools SET version = ? WHERE id = ?', version, id);
    else run('INSERT INTO tools VALUES (?, ?, 0, (SELECT COALESCE(MAX(position), 0) + 1 FROM tools), ?)', id, version, '');
    run('DELETE FROM tool_versions WHERE tool_id = ? AND version <= ? AND version <> ?', id, version - KEEP_VERSIONS, version);
    touched(id);
    if (!quiet) note(who, now ? 'Published' : 'Added tool', name, `Version ${version}${message ? `: ${text(message, 300)}` : ''}`);
  });
  tell('tools', { id });
  return { id, version };
}

export function goLive(id, version, who) {
  const now = get('SELECT * FROM tools WHERE id = ?', id);
  const wanted = versionOf(id, version);
  if (!now || !wanted) throw new Oops(404, 'That version is gone.');
  if (now.version === version) return;
  tx(() => {
    run('UPDATE tools SET version = ? WHERE id = ?', version, id);
    touched(id);
    note(who, version < now.version ? 'Rolled back' : 'Made live', wanted.meta.name, `Version ${now.version} → ${version}`);
  });
  tell('tools', { id });
}

export function pause(id, paused, who) {
  const now = get('SELECT * FROM tools WHERE id = ?', id);
  if (!now) throw new Oops(404, 'This tool was removed.');
  if (Boolean(now.paused) === paused) return;
  tx(() => {
    run('UPDATE tools SET paused = ? WHERE id = ?', paused ? 1 : 0, id);
    touched(id);
    note(who, paused ? 'Turned off for everyone:' : 'Turned on for everyone:', versionOf(id, now.version).meta.name);
  });
  tell('tools', { id });
}

export function removeTool(id, who) {
  const now = get('SELECT * FROM tools WHERE id = ?', id);
  if (!now) throw new Oops(404, 'This tool was already removed.');
  const { name } = versionOf(id, now.version).meta;
  tx(() => {
    run('DELETE FROM tools WHERE id = ?', id);
    setMeta('tools', { revision: toolsState().revision + 1, updatedAt: new Date().toISOString() });
    note(who, 'Removed tool', name);
  });
  for (const key of cache.keys()) if (key.startsWith(`${id}:`)) cache.delete(key);
  tell('tools', { id });
}

export const seedTools = () => JSON.parse(fs.readFileSync(path.join(ROOT, 'seed', 'tools.json'), 'utf8')).tools;
