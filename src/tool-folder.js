// All tools as a folder people can edit on their own PC, and back again.
// tool-id/tool.json holds the settings, the other files are the code.
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { get, meta as saved, setMeta, tx } from './db.js';
import { Oops, need } from './errors.js';
import { ROOT } from './settings.js';
import * as tools from './tools.js';
import { unzip, zip } from './zip.js';

const SETTINGS = 'tool.json';
const VERSIONS = 'versions.json';
const JUNK = /(^|\/)(__MACOSX|\.git|\.vscode|\.idea|node_modules)\/|(^|\/)(\.DS_Store|Thumbs\.db|desktop\.ini|\._[^/]*)$/i;

// After going back to an older version, the newest one is not the one in use.
const newestOf = (id) => get('SELECT MAX(version) AS n FROM tool_versions WHERE tool_id = ?', id).n;

export function toolsZip(only = null) {
  const list = tools.toolList().filter((t) => !only || t.id === only);
  if (!list.length) throw new Oops(404, 'This tool was removed.');
  const out = { 'HOW TO EDIT.txt': fs.readFileSync(path.join(ROOT, 'TOOLS-GUIDE.md'), 'utf8').replace(/\r?\n/g, '\r\n') };
  for (const { id, version } of list) {
    const { meta, files } = tools.versionOf(id, version);
    const { runtime, maintenance, ...settings } = meta;
    out[`${id}/${SETTINGS}`] = `${JSON.stringify({ ...settings, ...(maintenance ? { maintenance } : {}) }, null, 2)}\n`;
    for (const [name, code] of Object.entries(files)) out[`${id}/${name}`] = code;
  }
  out[VERSIONS] = `${JSON.stringify({ about: 'Do not change this file. It tells the server which versions you started from.', copy: crypto.randomBytes(9).toString('hex'), versions: Object.fromEntries(list.map((t) => [t.id, t.version])), newest: Object.fromEntries(list.map((t) => [t.id, newestOf(t.id)])) }, null, 2)}\n`;
  return zip(out);
}

function readText(body, name) {
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(body); // also drops the mark Notepad may add
  } catch {
    throw new Oops(400, `${name} is not a text file. Tools can only have text files: js, css, html, json, svg.`);
  }
}

// A folder sent by the admin page: { path: text }. null means the file is not text.
const fromPage = (files) => {
  need(files && typeof files === 'object' && !Array.isArray(files), 'Send the files of the folder.');
  return Object.entries(files).map(([name, text]) => [name, text === null ? Buffer.from([0xff]) : Buffer.from(String(text))]);
};

// Finds the tool folders, also when they are inside one more folder.
function foldersIn(data) {
  const files = [...(Buffer.isBuffer(data) ? unzip(data) : fromPage(data))].filter(([name]) => !JUNK.test(name));
  const roots = files.filter(([name]) => name.split('/').pop() === SETTINGS).map(([name]) => name.slice(0, -SETTINGS.length))
    .sort((a, b) => a.length - b.length).filter((dir, i, dirs) => !dirs.slice(0, i).some((outer) => dir.startsWith(outer)));
  need(roots.length, 'There are no tools here. Pick the folder you got from Download all. Every tool folder in it needs its tool.json file.');
  const parent = roots[0] ? roots[0].split('/').slice(0, -2).map((part) => `${part}/`).join('') : '';
  const folders = roots.map((dir) => ({ dir, name: dir.split('/').at(-2) || 'tool', files: files.filter(([name]) => name.startsWith(dir)).map(([name, body]) => [name.slice(dir.length), body]) }));
  // A folder without tool.json would be skipped without a word otherwise.
  const lost = new Set(files.map(([name]) => name).filter((name) => name.startsWith(parent) && !roots.some((dir) => name.startsWith(dir)) && name.slice(parent.length).includes('/')).map((name) => name.slice(parent.length).split('/')[0]));
  let versions = {};
  let newest = {};
  let copy = null;
  try {
    ({ versions = {}, newest = versions, copy = null } = JSON.parse(readText(new Map(files).get(`${parent}${VERSIONS}`), VERSIONS)));
  } catch {} // a folder made by hand has none
  copy = /^[0-9a-f]{18}$/.test(copy) ? copy : null;
  const mine = saved('toolCopies', {})[copy];
  return { folders, lost: [...lost], versions: { ...versions, ...mine }, newest: { ...newest, ...mine }, copy };
}

function toolFrom(folder) {
  const all = Object.fromEntries(folder.files.map(([name, body]) => [name, readText(body, name)]));
  const { [SETTINGS]: text, ...files } = all;
  let settings;
  try {
    settings = JSON.parse(text);
  } catch (err) {
    throw new Oops(400, `tool.json has a typing mistake, often a missing comma or quote: ${err.message}`);
  }
  need(settings && typeof settings === 'object' && !Array.isArray(settings), 'tool.json must start with { and end with }.');
  return { ...settings, files };
}

// Windows editors like to change the line ends. That is not an edit.
function keepLineEnds(files, before) {
  const plain = (text) => text.replace(/\r\n/g, '\n');
  for (const [name, code] of Object.entries(files)) {
    const old = before[name];
    if (old === undefined || old === code || !code.includes('\r\n')) continue;
    files[name] = plain(old) === plain(code) ? old : old.includes('\r\n') ? code : plain(code);
  }
}

// After publishing, the same folder on that PC counts as up to date and can be edited further.
export function published(copy, { id, version }) {
  if (!copy) return;
  const { [copy]: mine, ...others } = saved('toolCopies', {});
  setMeta('toolCopies', Object.fromEntries([...Object.entries(others).slice(-49), [copy, { ...mine, [id]: version }]]));
}

// What publishing this folder would do. Nothing is saved here.
export async function planFolder(data, verify) {
  const { folders, lost, versions, newest: known, copy } = foldersIn(data);
  const seen = new Set();
  const plan = [];
  for (const folder of folders) {
    const row = { id: folder.name, name: folder.name, state: 'problem', files: [] };
    plan.push(row);
    try {
      const input = toolFrom(folder);
      const id = String(input.id ?? '').trim();
      const live = get('SELECT version FROM tools WHERE id = ?', id);
      const before = live && tools.versionOf(id, live.version);
      const newest = live && newestOf(id);
      const outdated = live && Number.isInteger(known[id]) && known[id] < newest;
      if (before) keepLineEnds(input.files, before.files);
      const checked = tools.checkTool(input);
      Object.assign(row, { id, name: checked.meta.name });
      need(!seen.has(id), `Two folders have the same id "${id}" in tool.json. Every tool needs its own id.`);
      seen.add(id);
      if (before) {
        row.files = tools.changesBetween(before, checked).map((c) => ({ ...c, file: c.file === 'settings' ? SETTINGS : c.file }));
        const own = outdated && tools.versionOf(id, versions[id]);
        if (own) keepLineEnds(checked.files, own.files);
        if (!row.files.length || (own && !tools.changesBetween(own, checked).length)) {
          Object.assign(row, { state: 'same', files: [] });
          continue;
        }
      }
      need(!outdated, `Someone published version ${newest} after you downloaded version ${versions[id]}. Download the tools again and put your change in the new copy.`);
      await verify(checked);
      Object.assign(row, { state: live ? 'changed' : 'new', input, base: live?.version ?? null });
      if (!live) row.files = Object.keys(checked.files).map((file) => ({ file, kind: 'added' }));
    } catch (err) {
      if (!(err instanceof Oops)) throw err;
      row.problem = err.message;
    }
  }
  for (const name of lost) plan.push({ id: name, name, state: 'problem', files: [], problem: 'This folder has no tool.json, so it is not a tool. Add one or take the folder out.' });
  return { plan, copy };
}

// All or nothing: one mistake and no tool is changed.
export function publishPlan({ plan, copy }, who, message) {
  const wrong = plan.find((row) => row.problem);
  if (wrong) throw new Oops(400, `${wrong.name}: ${wrong.problem}`);
  return tx(() => plan.filter((row) => row.input).map((row) => {
    const result = tools.publish(row.input, { who, message, base: row.base });
    published(copy, result);
    return result;
  }));
}
export const planForPage = (plan) => plan.map(({ input, base, ...row }) => row);
