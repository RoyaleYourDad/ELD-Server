// Trying tools before the team gets them. The extension sends its access key with every
// request; a Chrome with the test code there gets the edited tools, everyone else the live ones.
import crypto from 'node:crypto';
import { all, get, meta, run, setMeta, tx } from './db.js';
import { need } from './errors.js';
import { tell } from './live.js';
import { sameText } from './auth.js';
import * as tools from './tools.js';

const AWAY_MS = 3 * 60000; // the extension asks every minute

const CODE_MS = 7 * 86400000;

const rows = () => all('SELECT * FROM tool_tests ORDER BY rowid');

// An old code gets the normal tools again.
export function newCode() {
  tx(() => {
    setMeta('testCode', `test-${crypto.randomBytes(12).toString('hex')}`);
    setMeta('testCodeAt', Date.now());
  });
  seenAt = 0;
  fetched.clear();
  tell('tooltest');
}
// Changes by itself every week, but not in the middle of a test.
export function testCode() {
  if (!meta('testCode')) newCode();
  else if (!meta('testCodeAt')) setMeta('testCodeAt', Date.now());
  else if (Date.now() - meta('testCodeAt') > CODE_MS && !rows().length) newCode();
  return meta('testCode');
}
const codeOn = () => meta('testCodeOn', true);
// Off: every Chrome gets the normal tools. The edits stay here, waiting.
export function setCodeOn(on) {
  setMeta('testCodeOn', on);
  seenAt = 0;
  fetched.clear();
  tell('tooltest');
}
export const isTest = (req) => codeOn() && /^test-/.test(req.get('x-access-key') || '') && sameText(req.get('x-access-key'), testCode());
const asTool = (row) => ({ ...JSON.parse(row.meta), files: JSON.parse(row.files), updatedAt: row.stamp });

// ---- What the test Chrome gets -------------------------------------------------------

let seenAt = 0;
const fetched = new Map(); // tool id -> the stamp the test Chrome downloaded
export function stamps() {
  const was = seenAt;
  seenAt = Date.now();
  if (seenAt - was > AWAY_MS) tell('tooltest');
  const mine = rows();
  const list = tools.stamps().map((t) => ({ id: t.id, stamp: mine.find((m) => m.tool_id === t.id)?.stamp || t.stamp }));
  return [...list, ...mine.filter((m) => !list.some((t) => t.id === m.tool_id)).map((m) => ({ id: m.tool_id, stamp: m.stamp }))];
}
export function testTool(id) {
  const row = get('SELECT * FROM tool_tests WHERE tool_id = ?', id);
  if (!row) return tools.liveTool(id);
  if (fetched.get(id) !== row.stamp) {
    fetched.set(id, row.stamp);
    tell('tooltest');
  }
  return asTool(row);
}
export const testTools = () => stamps().map((t) => testTool(t.id));

// ---- For the admin page ----------------------------------------------------------------

export function testState() {
  return {
    code: testCode(), on: codeOn(), codeUntil: meta('testCodeAt') + CODE_MS, seenAt, connected: Date.now() - seenAt < AWAY_MS,
    tools: rows().map((row) => ({ id: row.tool_id, name: JSON.parse(row.meta).name, at: Date.parse(row.stamp), arrived: fetched.get(row.tool_id) === row.stamp, files: JSON.parse(row.changed) })),
  };
}

let last = 0;
// Exactly these tools are being tried from now on. An unchanged one keeps its stamp.
export function setTest(plan, copy) {
  const wanted = plan.filter((row) => row.input);
  tx(() => {
    for (const old of rows()) if (!wanted.some((row) => row.id === old.tool_id)) run('DELETE FROM tool_tests WHERE tool_id = ?', old.tool_id);
    for (const row of wanted) {
      const { meta: info, files } = tools.checkTool(row.input);
      const [metaText, filesText] = [JSON.stringify(info), JSON.stringify(files)];
      const old = get('SELECT * FROM tool_tests WHERE tool_id = ?', row.id);
      last = Math.max(Date.now(), last + 1);
      const stamp = old && old.meta === metaText && old.files === filesText ? old.stamp : new Date(last).toISOString();
      run('INSERT OR REPLACE INTO tool_tests VALUES (?, ?, ?, ?, ?, ?, ?)', row.id, metaText, filesText, JSON.stringify(row.files.slice(0, 60)), row.base, stamp, copy);
    }
  });
  tell('tooltest');
}
export function stopTest() {
  run('DELETE FROM tool_tests');
  tell('tooltest');
}

// The team gets exactly what was tried.
export function publishTest(who, message, published) {
  const mine = rows();
  need(mine.length, 'There is nothing to publish.');
  const done = tx(() => mine.map((row) => {
    const result = tools.publish(asTool(row), { who, message, base: row.base });
    published(row.copy, result);
    run('DELETE FROM tool_tests WHERE tool_id = ?', row.tool_id);
    return result;
  }));
  tell('tooltest');
  return done;
}
