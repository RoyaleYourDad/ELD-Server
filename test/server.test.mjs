// npm test. Runs a real server on a spare port with a temporary folder.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test, { after, before } from 'node:test';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';
import { GOOD, startPortal, state as portal } from './fake-portal.mjs';
import { KEY, NO_RIGHTS, office, startOffice } from './fake-office.mjs';
import { unzip, zip } from '../src/zip.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const PORT = 8841;
const URL_ = `http://127.0.0.1:${PORT}`;
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'eld-test-'));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let child;
let fake;
let fakeOffice;
let cookie = '';
let output = '';

const call = async (method, route, body, headers = {}) => {
  const res = await fetch(URL_ + route, { method, redirect: 'manual', headers: { ...(body ? { 'content-type': 'application/json' } : {}), cookie, 'x-eld-admin': '1', ...headers }, body: body && JSON.stringify(body) });
  const text = await res.text();
  let json = null;
  try { json = JSON.parse(text); } catch {}
  return { status: res.status, headers: res.headers, json, text };
};
const good = async (...args) => {
  const r = await call(...args);
  assert.equal(r.status, 200, `${args[0]} ${args[1]}: ${r.text.slice(0, 200)}`);
  return r.json;
};
const until = async (check, ms = 8000) => {
  for (const end = Date.now() + ms; ;) {
    const value = await check();
    if (value) return value;
    assert.ok(Date.now() < end, `waited too long for ${check}`);
    await sleep(60);
  }
};
const start = async () => {
  child = spawn(process.execPath, ['--disable-warning=ExperimentalWarning', 'server.js'], { cwd: ROOT, env: { ...process.env, PORT, ELD_DATA_DIR: dir, ELD_ENV_FILE: path.join(dir, 'none'), ELD_PORTAL_URL: 'http://127.0.0.1:8842' } });
  child.stdout.on('data', (d) => { output += d; });
  child.stderr.on('data', (d) => { output += d; });
  await until(() => fetch(`${URL_}/api/health`).then((r) => r.ok, () => false));
};

before(async () => {
  fake = await startPortal(8842);
  fakeOffice = await startOffice(8843);
  await start();
});
after(async () => {
  child.kill();
  fake.close();
  fakeOffice.close();
  await sleep(300);
  fs.rmSync(dir, { recursive: true, force: true });
});

const ANA = { 'x-lr-email': 'ana@test.example', 'x-lr-token': GOOD };
const HOUR = 36e5;
const finding = (code, at, more = {}) => ({ code, severity: 'high', title: code, message: `${code} happened`, at, ...more });
const checkOf = (findings, from = Date.now() - 7 * 24 * HOUR, to = Date.now()) => ({ driver: { uid: 'c1-d0', firstName: 'First0', lastName: 'Last-c1' }, from, to, tz: 'America/Chicago', truck: '9', duty: [[from, to, 'off']], findings });

test('first run: password, sign-in, sign-out', async () => {
  assert.equal((await call('GET', '/api/admin/overview')).status, 401);
  assert.equal((await call('POST', '/api/admin/setup', { password: 'short' })).status, 400);
  const made = await call('POST', '/api/admin/setup', { password: 'a long test password' });
  cookie = made.headers.get('set-cookie').split(';')[0];
  assert.match(made.headers.get('set-cookie'), /HttpOnly; SameSite=Strict/);
  assert.equal((await call('POST', '/api/admin/setup', { password: 'another long password' })).status, 409);
  await good('GET', '/api/admin/overview');
  assert.equal((await call('POST', '/api/admin/people', { name: 'X' }, { 'x-eld-admin': '' })).status, 403);
  assert.equal((await call('GET', '/api/admin/overview', undefined, { cookie: `admin_token=${'0'.repeat(64)}` })).status, 401);
});

test('a signed-in browser is saved without the names of other programs', async () => {
  const agent = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) SomeApp/2.1 Chrome/143.0.0.0 Safari/537.36 Edg/143.0.0.0';
  const { token } = (await call('POST', '/api/admin/extension-token', { password: 'a long test password' }, { cookie: '', 'user-agent': agent })).json;
  const { sessions } = (await call('GET', '/api/admin/server', undefined, { cookie: '', 'x-admin-token': token })).json;
  assert.equal(sessions.find((s) => s.current).agent, 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) (KHTML, like Gecko) Chrome/143.0.0.0 Safari/537.36 Edg/143.0.0.0');
  await call('POST', '/api/admin/logout', undefined, { cookie: '', 'x-admin-token': token });
});

test('a sign-in ends after 4 hours, also when it is in use', async () => {
  const { token } = (await call('POST', '/api/admin/extension-token', { password: 'a long test password' }, { cookie: '' })).json;
  const mine = { cookie: '', 'x-admin-token': token };
  const age = (ms) => {
    const db = new DatabaseSync(path.join(dir, 'eld.db'));
    db.prepare('UPDATE admin_sessions SET created_at = ?, seen_at = ? WHERE id = ?').run(Date.now() - ms, Date.now(), createHash('sha256').update(token).digest('hex'));
    db.close();
  };
  age(4 * HOUR - 60000);
  await good('GET', '/api/admin/overview', undefined, mine);
  age(4 * HOUR + 1000); // two programs' clocks can differ by a few ms
  const ended = await call('GET', '/api/admin/overview', undefined, mine);
  assert.deepEqual([ended.status, ended.json.code], [401, 'signin']);
  await good('GET', '/api/admin/overview'); // other sign-ins go on
});

test('five wrong passwords lock that address for a while', async () => {
  for (let i = 0; i < 5; i += 1) assert.equal((await call('POST', '/api/admin/login', { password: 'wrong wrong wrong' })).status, 401);
  const locked = await call('POST', '/api/admin/login', { password: 'a long test password' });
  assert.equal(locked.status, 429);
  assert.ok(Number(locked.headers.get('retry-after')) > 0);
});

test('people: rules, config for the extension, undo', async () => {
  const before = await call('GET', '/api/config');
  const { id } = await good('POST', '/api/admin/people', { name: 'Ana', operatorId: '101', email: 'ANA@test.example' });
  assert.equal((await call('POST', '/api/admin/people', { name: 'Bob', email: 'ana@test.example' })).status, 409);
  assert.equal((await call('POST', '/api/admin/people', { name: 'Bob', email: 'nope' })).status, 400);
  assert.equal((await call('POST', '/api/admin/people', { rows: [{ name: 'Bob' }, { name: '' }] })).status, 400);
  assert.equal((await good('GET', '/api/admin/team')).people.length, 1, 'a bad row must add nobody');
  await good('POST', '/api/admin/people', { rows: [{ name: 'Bob', email: 'bob@test.example' }, { name: 'Cy', zmsEmail: 'cy@test.example' }] });
  const config = await call('GET', '/api/config');
  assert.notEqual(config.headers.get('etag'), before.headers.get('etag'));
  assert.deepEqual(config.json.employees[0], { name: 'Ana', operatorId: '101', internalId: null, email: 'ana@test.example', zmsEmail: null });
  assert.equal((await call('GET', '/api/config', undefined, { 'if-none-match': config.headers.get('etag') })).status, 304);

  await good('PATCH', `/api/admin/people/${id}`, { operatorId: '102' });
  await good('PATCH', `/api/admin/people/${id}`, { internalId: '7' });
  let { log } = await good('GET', '/api/admin/log');
  const change = log.find((l) => l.detail.includes('101 → 102'));
  await good('POST', `/api/admin/log/${change.id}/undo`);
  const ana = (await good('GET', '/api/admin/team')).people.find((p) => p.name === 'Ana');
  assert.equal(ana.operatorId, '101');
  assert.equal(ana.internalId, '7', 'undo must keep the later change');
  assert.equal((await call('POST', `/api/admin/log/${change.id}/undo`)).status, 409);
  await good('DELETE', `/api/admin/people/${id}`);
  ({ log } = await good('GET', '/api/admin/log'));
  await good('POST', `/api/admin/log/${log[0].id}/undo`);
  assert.equal((await good('GET', '/api/config')).employees.find((p) => p.name === 'Ana').internalId, '7');
});

test('sign-in handoff and the driver list', async () => {
  const hand = (body) => call('POST', '/api/registry/handoff', body, { cookie: '' });
  assert.equal((await hand({ email: 'x', token: GOOD })).status, 400);
  assert.equal((await hand({ email: 'ana@test.example', token: 'short' })).status, 400);
  assert.equal((await hand({ email: 'who@test.example', token: GOOD })).status, 404);
  assert.equal((await hand({ email: 'ana@test.example', token: 'bad-token-0123456789' })).status, 400);
  assert.equal((await call('GET', '/api/drivers-index')).status, 404);
  assert.deepEqual((await hand({ email: 'ana@test.example', token: GOOD, host: 'dash' })).json, { ok: true });
  assert.deepEqual((await hand({ email: 'ana@test.example', token: GOOD })).json, { ok: true, deduped: true });
  assert.equal((await hand({ email: 'bob@test.example', token: GOOD })).status, 409);
  const list = await until(async () => { const r = await call('GET', '/api/drivers-index'); return r.status === 200 && r; });
  assert.equal(list.json.index.companies.length, 5);
  assert.deepEqual(list.json.index.companies[1].dr[0], ['c1-d0', 'First0', 'Last-c1', 'c1.0', 'c10', null]);
  assert.equal((await call('GET', '/api/drivers-index', undefined, { 'if-none-match': list.headers.get('etag') })).status, 304);
  // A failed build keeps the list.
  await until(async () => !(await good('GET', '/api/rtelogs-index/progress')).running);
  portal.break = true;
  await good('POST', '/api/admin/list');
  await until(async () => (await good('GET', '/api/rtelogs-index/progress')).phase === 'error');
  portal.break = false;
  assert.equal((await call('GET', '/api/drivers-index')).json.index.companies.length, 5);
});

test('testing a login: companies, expired, Rtelogs down', async () => {
  const email = 'ana@test.example';
  const run = async () => (await good('POST', '/api/admin/login-test', { email })).test;
  const row = async () => (await good('GET', '/api/admin/server')).signIns.find((s) => s.email === email);
  assert.equal((await call('POST', '/api/admin/login-test', { email }, { cookie: '' })).status, 401);
  assert.equal((await call('POST', '/api/admin/login-test', { email: 'who@test.example' })).status, 404);
  assert.equal((await row()).test, null);
  assert.equal((await run()).companies, 5);
  assert.equal((await row()).test.companies, 5);
  portal.break = true;
  const down = await run();
  portal.break = false;
  assert.equal(down.companies, null);
  assert.match(down.error, /500/);
  assert.equal((await row()).expired_at, null); // an outage is not an expired login
  portal.expired.add(GOOD);
  assert.equal((await run()).error, 'Login expired');
  assert.ok((await row()).expired_at);
  portal.expired.delete(GOOD);
  assert.equal((await run()).companies, 5);
  assert.equal((await row()).expired_at, null);
  assert.ok(!JSON.stringify(await good('GET', '/api/admin/server')).includes(GOOD));
});

test('marks: who may, conflicts, rules', async () => {
  assert.equal((await call('GET', '/api/lr/marks')).status, 400);
  assert.equal((await call('GET', '/api/lr/marks', undefined, { ...ANA, 'x-lr-token': 'other-token-0123456789' })).status, 403);
  assert.equal((await call('GET', '/api/lr/marks', undefined, { ...ANA, 'x-lr-email': 'bob@test.example' })).status, 404);
  assert.deepEqual((await good('GET', '/api/lr/marks', undefined, ANA)).marks, {});
  const marks = { 'c1-d0': { __meta: { at: 1, markKey: 'c1-d0' }, 'pickup:1:0': { s: 'ok', t: '1:00', ms: Date.now() }, 'shift:2:0': 'alarm' } };
  assert.equal((await good('PUT', '/api/lr/marks', { marks, baseRevision: 0 }, ANA)).revision, 1);
  assert.equal((await call('PUT', '/api/lr/marks', { marks }, ANA)).status, 409);
  const stale = await call('PUT', '/api/lr/marks', { marks, baseRevision: 0 }, ANA);
  assert.equal(stale.status, 409);
  assert.equal(stale.json.serverRevision, 1);
  assert.equal((await call('PUT', '/api/lr/marks', { marks: { d: { x: 'maybe' } }, baseRevision: 1 }, ANA)).status, 400);
  const again = await call('GET', '/api/lr/marks', undefined, ANA);
  assert.deepEqual(again.json.marks, marks);
  assert.equal((await call('GET', '/api/lr/marks', undefined, { ...ANA, 'if-none-match': again.headers.get('etag') })).status, 304);
  const { feed } = await good('GET', '/api/admin/overview');
  assert.deepEqual([feed[0].who, feed[0].kind, feed[0].n, feed[0].alarms, feed[0].driver], ['Ana', 'mark', 2, 1, 'First0 Last-c1']);
});

test('ZMS is its own app: proof, separate marks, names, counts', async () => {
  const zms = 'zoe.zms@test.example';
  const { people } = await good('GET', '/api/admin/team');
  const ana = people.find((p) => p.name === 'Ana');
  const ZMS = { 'x-lr-email': zms, 'x-lr-source': 'zms', 'x-lr-token': 'a-zms-token-nobody-can-check' };
  assert.equal((await call('GET', '/api/lr/marks', undefined, ZMS)).status, 404, 'not on the team list');
  await good('PATCH', `/api/admin/people/${ana.id}`, { zmsEmail: zms });
  assert.equal((await call('GET', '/api/lr/marks', undefined, ZMS)).status, 403, 'no proof');
  assert.equal((await call('GET', '/api/lr/marks', undefined, { ...ZMS, 'x-rtelogs-token': 'wrong-token-0123456789' })).status, 403);
  // Proof for one person does not open another person's marks.
  assert.equal((await call('GET', '/api/lr/marks', undefined, { ...ZMS, 'x-lr-email': 'cy@test.example', 'x-rtelogs-token': GOOD })).status, 403);
  const PROVEN = { ...ZMS, 'x-rtelogs-token': GOOD };
  assert.deepEqual((await good('GET', '/api/lr/marks', undefined, PROVEN)).marks, {}, 'Rtelogs marks are not mixed in');
  const marks = { 'zms:12:345': { __meta: { at: 1, markKey: 'zms:12:345' }, 'pickup:1:0': { s: 'ok', ms: Date.now() }, 'shift:2:0': { s: 'alarm', ms: Date.now() } }, 'zms:12:346': { 'pickup:1:0': { s: 'ok', ms: Date.now() } } };
  await good('PUT', '/api/lr/marks', { marks, baseRevision: 0, names: { 'zms:12:345': ['Omar', 'Farouk'], 'zms:9:999': ['Not', 'Reviewed'] } }, PROVEN);
  const now = (await good('GET', '/api/admin/team')).people.find((p) => p.name === 'Ana');
  assert.deepEqual([now.apps.zms.drivers, now.apps.zms.marks, now.apps.rtelogs.drivers, now.apps.rtelogs.marks], [2, 3, 1, 2]);
  const { feed, status } = await good('GET', '/api/admin/overview');
  assert.deepEqual(feed.filter((w) => w.source === 'zms').map((w) => w.driver).sort(), ['Omar Farouk', 'ZMS driver 346']);
  assert.equal(feed.filter((w) => w.source === 'rtelogs').length, 1);
  assert.deepEqual([status.zms.people, status.zms.drivers, status.zms.last > 0], [2, 2, true]);
  const { drivers } = await good('GET', '/api/admin/fleet');
  assert.deepEqual(drivers.filter((d) => d.source === 'zms').map((d) => [d.name, d.company]).sort(), [['Omar Farouk', '12'], ['ZMS driver 346', '12']]);
  await good('PATCH', `/api/admin/people/${ana.id}`, { zmsEmail: '' });
});

test('checks become problems, and fix themselves', async () => {
  const at = new Date(Date.now() - 30 * HOUR).toISOString();
  const at2 = new Date(Date.now() - 20 * HOUR).toISOString();
  assert.equal((await call('POST', '/api/work/checks', checkOf([finding('EH-001', at)]))).status, 400, 'needs a person');
  assert.equal((await call('POST', '/api/work/checks', { ...checkOf([]), findings: [{ code: '<b>', severity: 'high' }] }, ANA)).status, 400);
  let r = await good('POST', '/api/work/checks', checkOf([finding('EH-001', at), finding('ODO-001', at2), finding('ODO-001', at2)]), ANA);
  assert.deepEqual([r.found, r.added, r.fixed], [3, 3, 0]);
  let { drivers, summary } = await good('GET', '/api/admin/overview');
  assert.equal(drivers.length, 1);
  assert.equal(drivers[0].problems.length, 3);
  assert.equal(summary.checked, 1);

  const [first, second] = drivers[0].problems;
  await good('PATCH', `/api/admin/problems/${second.id}`, { state: 'ignored' });
  await good('PATCH', `/api/work/problems/${first.id}`, { take: true }, ANA);
  r = await good('POST', '/api/work/checks', checkOf([finding('EH-001', at), finding('ODO-001', at2)]), ANA);
  assert.deepEqual([r.added, r.fixed], [0, 1], 'the third is gone, the ignored one stays ignored');
  ({ drivers } = await good('GET', '/api/admin/overview'));
  assert.deepEqual(drivers[0].problems.map((p) => p.code), ['EH-001']);
  assert.ok(drivers[0].problems[0].takenBy);
  // A window that does not cover the problem says nothing about it.
  r = await good('POST', '/api/work/checks', checkOf([], Date.now() - 5 * HOUR), ANA);
  assert.equal(r.fixed, 0);
  r = await good('POST', '/api/work/checks', checkOf([]), ANA);
  assert.equal(r.fixed, 1);
  assert.equal((await good('GET', '/api/admin/overview')).drivers.length, 0);
  r = await good('POST', '/api/work/checks', checkOf([finding('EH-001', at)]), ANA);
  assert.equal(r.added, 1, 'it came back');
  const { driver } = await good('GET', '/api/admin/drivers/c1-d0');
  assert.equal(driver.problems.filter((p) => p.state === 'open').length, 1);
  assert.equal(driver.checks.length, 5);
});

test('many problems change at once, all or nothing', async () => {
  const at = new Date(Date.now() - 30 * HOUR).toISOString();
  const at2 = new Date(Date.now() - 20 * HOUR).toISOString();
  await good('POST', '/api/work/checks', checkOf([finding('EH-001', at), finding('SPD-001', at2)]), ANA);
  const list = async (state) => (await good('GET', `/api/admin/problems?state=${state}`)).problems;
  const open = await list('open');
  assert.deepEqual(open.map((p) => p.code).sort(), ['EH-001', 'SPD-001']);
  assert.ok(open.every((p) => p.driver && p.source === 'rtelogs'));
  assert.equal((await good('GET', '/api/admin/nav')).problems, 2);
  assert.equal((await good('GET', '/api/admin/overview')).apps.rtelogs.problems, 2);
  assert.equal((await call('POST', '/api/admin/problems', { ids: [], state: 'fixed' })).status, 400);
  assert.equal((await call('POST', '/api/admin/problems', { ids: [open[0].id, 999999], state: 'fixed' })).status, 404);
  assert.equal((await list('open')).length, 2, 'all or nothing');
  const { people } = await good('GET', '/api/admin/problems');
  await good('POST', '/api/admin/problems', { ids: open.map((p) => p.id), personId: people[0].id });
  assert.ok((await list('open')).every((p) => p.takenBy === people[0].id));
  await good('POST', '/api/admin/problems', { ids: open.map((p) => p.id), state: 'fixed' });
  assert.equal((await list('open')).length, 0);
  await good('POST', '/api/admin/problems', { ids: [open.find((p) => p.code === 'EH-001').id], state: 'open' });
  const { feed } = await good('GET', '/api/admin/activity?from=1');
  assert.ok(feed.some((w) => w.kind === 'fixed') && feed.some((w) => w.kind === 'check' && w.who === 'Ana'));
});

test('notes are shared, and undo brings one back', async () => {
  const r = await good('POST', '/api/work/drivers/c1-d0/notes', { body: ' Speaks little English ' }, ANA);
  assert.deepEqual([r.notes[0].by, r.notes[0].body], ['Ana', 'Speaks little English']);
  assert.equal((await call('POST', '/api/work/drivers/nobody/notes', { body: 'x' }, ANA)).status, 404);
  await good('DELETE', `/api/admin/notes/${r.notes[0].id}`);
  assert.equal((await good('GET', '/api/work/drivers/c1-d0', undefined, ANA)).notes.length, 0);
  const { log } = await good('GET', '/api/admin/log');
  await good('POST', `/api/admin/log/${log[0].id}/undo`);
  assert.equal((await good('GET', '/api/work/drivers/c1-d0', undefined, ANA)).notes.length, 1);
});

test('the server checks drivers itself with the real rules', async () => {
  const { sampleLog } = await import('../src/sample-log.js');
  portal.logs = () => {
    const log = sampleLog();
    const n = log.logs.findIndex((l, i) => i > 6 && l.status === 'on');
    for (const l of log.logs.slice(n)) l.engine_hours -= 100;
    return log;
  };
  await good('POST', '/api/admin/checks', { drivers: ['c2-d0', 'c2-d1'] });
  await until(async () => (await good('GET', '/api/admin/fleet')).queue.done === 2);
  const { driver } = await good('GET', '/api/admin/drivers/c2-d0');
  assert.ok(driver.problems.some((p) => p.code === 'EH-001'), JSON.stringify(driver.problems.map((p) => p.code)));
  assert.ok(driver.problems.some((p) => p.code === 'CERT-001'));
  assert.ok(driver.duty.length > 20);
  // The same log without the mistake: the engine-hours problem closes.
  portal.logs = null;
  await good('POST', '/api/admin/checks', { drivers: ['c2-d0'] });
  await until(async () => (await good('GET', '/api/admin/fleet')).queue.done === 1);
  const after_ = (await good('GET', '/api/admin/drivers/c2-d0')).driver.problems.filter((p) => p.code === 'EH-001');
  assert.ok(after_.length && after_.every((p) => p.state === 'fixed'));
});

test('copy templates: preview with the tool\'s own engine, rules, undo', async () => {
  const p = await good('POST', '/api/admin/copy/preview', { body: 'Hi {{operator.fullName}} #{{vehicle.truckNumber}}', names: true });
  assert.equal(p.text, 'Hi Sam Carter #207');
  assert.ok(p.names.length > 50);
  const { id } = await good('POST', '/api/admin/copy/templates', { name: 'T', body: 'one' });
  let c = await good('GET', '/api/admin/copy');
  assert.equal(c.buttons.at(-1).templateId, id, 'a new template gets a button');
  assert.equal((await call('DELETE', `/api/admin/copy/templates/${id}`)).status, 409);
  assert.equal((await call('PATCH', `/api/admin/copy/templates/${id}`, { body: 'two', baseBody: 'stale' })).status, 409);
  await good('PATCH', `/api/admin/copy/templates/${id}`, { body: 'two', baseBody: 'one' });
  await good('PUT', '/api/admin/copy/buttons', { ids: c.buttons.map((b) => b.id).reverse() });
  await good('PUT', '/api/admin/copy/formats', { main: id });
  const config = await good('GET', '/api/config');
  assert.equal(config.templates.mainCopyTemplateId, id);
  assert.equal(config.templates.dropdownButtons[0].templateId, id);
  assert.equal((await call('PUT', '/api/admin/copy/formats', { timezone: { defaultTimeZone: 'Mars/Base' } })).status, 400);
  const { log } = await good('GET', '/api/admin/log');
  await good('POST', `/api/admin/log/${log[0].id}/undo`);
  c = await good('GET', '/api/admin/copy');
  assert.equal(c.main, 'driver-info');
});

test('tools: publish, conflict, roll back, pause', async () => {
  const { tools } = await good('GET', '/api/admin/tools');
  const review = tools.find((t) => t.id === 'review');
  const { files, meta } = await good('GET', `/api/admin/tools/review/versions/${review.version}`);
  const tool = { ...meta, files: { ...files, 'tools/review/review.js': `${files['tools/review/review.js']}\n// changed` } };
  const check = async () => (await good('GET', '/api/tools/meta')).check;
  const before_ = await check();
  const broken = await call('POST', '/api/admin/tools', { tool: { ...meta, files: { ...files, 'tools/review/review.js': 'let a = ;' } }, base: review.version });
  assert.equal(broken.status, 422);
  assert.match(broken.json.error, /review\.js line 1/);
  assert.equal((await good('POST', '/api/admin/tools', { tool, base: review.version, message: 'Test' })).version, review.version + 1);
  assert.notEqual(await check(), before_);
  assert.equal((await call('POST', '/api/admin/tools', { tool, base: review.version })).status, 409);
  assert.match((await good('GET', '/api/tools/review')).tool.files['tools/review/review.js'], /\/\/ changed$/);
  await good('POST', '/api/admin/tools/review/live', { version: review.version });
  assert.doesNotMatch((await good('GET', '/api/tools/review')).tool.files['tools/review/review.js'], /\/\/ changed$/);
  await good('POST', '/api/admin/tools/review/pause', { paused: true });
  assert.deepEqual((await good('GET', '/api/tools/review')).tool.contentScripts, []);
  assert.equal((await call('GET', '/api/tools/review/background-bundle')).text, '/* no background scripts */');
  await good('POST', '/api/admin/tools/review/pause', { paused: false });
  const bundle = await call('GET', '/api/tools/review/background-bundle');
  assert.ok(bundle.text.length > 50000);
  assert.match((await call('GET', '/api/tools/review/popup-bundle')).text, /__ELD_TOOL_ID__="review"/);
  assert.equal((await call('GET', '/tool-files/review/tools/review/review.css')).status, 200);
  assert.equal((await call('GET', '/tool-files/review/__proto__')).status, 404);
});

test('an expired sign-in is noticed, and data survives a restart', async () => {
  portal.expired.add(GOOD);
  await good('POST', '/api/admin/list');
  await until(async () => (await good('GET', '/api/admin/team')).people.find((p) => p.name === 'Ana').portal.expired);
  assert.equal((await call('POST', '/api/admin/checks', { everyone: true })).status, 409);
  child.kill();
  await sleep(400);
  await start();
  assert.equal((await good('GET', '/api/admin/team')).people.length, 3);
  assert.equal((await good('GET', '/api/admin/server')).backups.length, 1);
  assert.equal((await good('GET', '/api/work/drivers/c1-d0', undefined, ANA)).notes.length, 1);
  assert.ok(!/Error|at .*\.js:/.test(output), output);
});

test('the office sync adds new employees and changes nothing else', async () => {
  const url = 'http://127.0.0.1:8843';
  const team = async () => (await good('GET', '/api/admin/team')).people;
  const state = async () => (await good('GET', '/api/admin/server')).office;
  const byName = async (name) => (await team()).find((p) => p.name === name);
  const { id: handId } = await good('POST', '/api/admin/people', { name: 'Hand Added', email: 'hand@test.example' });
  await good('POST', '/api/admin/people', { name: 'My Own Name', operatorId: '801', internalId: 'emp-own', email: 'own@test.example' });
  await good('POST', '/api/admin/people', { name: 'Other Person', operatorId: '802', internalId: 'emp-other' });
  const before = (await team()).length;
  office.employees = [
    { id: 'emp-hand', first: 'Added', last: 'Hand', eid: '800' }, { id: 'emp-own', first: 'Office', last: 'Name', eid: '801' },
    { id: 'emp-clash', first: 'Same', last: 'Number', eid: '802' }, { id: 'emp-broken', first: '', last: '', eid: '803' },
    ...Array.from({ length: 240 }, (_, i) => ({ id: `emp-${i}`, first: `First${i}`, last: `Second${i}`, eid: String(1000 + i) })),
  ];

  assert.equal((await call('PUT', '/api/admin/office', { url: 'http://office.example', key: KEY })).status, 400, 'the key needs https');
  assert.match((await call('PUT', '/api/admin/office', { url, key: 'some-wrong-key-0123456789' })).json.error, /did not accept/);
  assert.match((await call('PUT', '/api/admin/office', { url, key: NO_RIGHTS })).json.error, /may not see/);
  assert.equal((await state()).connected, false);
  assert.equal((await call('POST', '/api/admin/office/sync')).status, 409);
  office.cut = 5;
  assert.match((await call('PUT', '/api/admin/office', { url, key: KEY })).json.error, /only 238 of 243/);
  assert.equal((await team()).length, before, 'half a list changes nothing');
  office.cut = 0;

  const first = await good('PUT', '/api/admin/office', { url: `${url}/employees`, key: `Bearer ${KEY}` });
  assert.deepEqual([first.found, first.added, first.filled], [243, 241, 1]);
  const fresh = await byName('First7 Second7');
  assert.deepEqual([fresh.operatorId, fresh.internalId, fresh.email, fresh.zmsEmail, fresh.isNew], ['1007', 'emp-7', null, null, true]);
  const hand = (await team()).find((p) => p.id === handId);
  assert.deepEqual([hand.name, hand.operatorId, hand.internalId, hand.email, hand.isNew], ['Hand Added', '800', 'emp-hand', 'hand@test.example', false]);
  assert.equal((await byName('My Own Name')).email, 'own@test.example', 'not renamed');
  assert.equal((await byName('Same Number')).operatorId, null);
  const now = await state();
  assert.equal(now.waiting, 241);
  assert.match(now.differs.join(), /Same Number has operator ID 802/);
  assert.ok(!JSON.stringify(await good('GET', '/api/admin/server')).includes(KEY), 'the key is never sent out');
  assert.equal((await call('GET', '/api/config')).status, 200);

  // A second run adds nobody. An email takes someone off the new list.
  assert.equal((await good('POST', '/api/admin/office/sync')).added, 0);
  await good('PATCH', `/api/admin/people/${fresh.id}`, { email: 'seven@test.example' });
  assert.equal((await byName('First7 Second7')).isNew, false);

  // Removed here: stays away until allowed again.
  await good('DELETE', `/api/admin/people/${fresh.id}`);
  assert.equal((await good('POST', '/api/admin/office/sync')).added, 0);
  assert.equal((await state()).skipped, 1);
  assert.equal((await good('DELETE', '/api/admin/office/skipped')).added, 1);

  // Left the office: stays on the team, and is marked.
  office.employees = office.employees.filter((e) => e.id !== 'emp-8');
  await good('POST', '/api/admin/office/sync');
  assert.equal((await byName('First8 Second8')).inOffice, false);
  assert.equal((await byName('First9 Second9')).inOffice, true);

  office.down = true;
  assert.equal((await call('POST', '/api/admin/office/sync')).status, 502);
  assert.deepEqual([(await state()).blocked, Boolean((await state()).error)], [false, true]);
  office.down = false;
  await good('POST', '/api/admin/office/sync');
  assert.equal((await state()).error, null);
  await good('DELETE', '/api/admin/office');
  assert.equal((await state()).connected, false);
});

test('people remove only the notes they wrote', async () => {
  const headers = { 'x-lr-email': 'ana@test.example', 'x-lr-token': GOOD, cookie: '', 'x-eld-admin': '' };
  const { drivers } = await good('GET', '/api/admin/fleet');
  const uid = encodeURIComponent(drivers[0].uid);
  const mine = await good('POST', `/api/work/drivers/${uid}/notes`, { body: 'mine to remove' }, headers);
  const { id: theirs } = await good('POST', `/api/admin/drivers/${uid}/notes`, { body: 'from the admin' });
  const id = mine.notes.find((n) => n.body === 'mine to remove').id;
  assert.equal((await call('DELETE', `/api/work/notes/${theirs}`, null, headers)).status, 403);
  assert.equal((await call('DELETE', `/api/work/notes/${id}`, null, { ...headers, 'x-lr-token': 'x'.repeat(20) })).status >= 400, true);
  const after = await good('DELETE', `/api/work/notes/${id}`, null, headers);
  assert.deepEqual([after.notes.some((n) => n.id === id), after.notes.some((n) => n.id === theirs)], [false, true]);
  assert.equal((await call('DELETE', `/api/work/notes/${id}`, null, headers)).status, 404);

  // Both are in the history, with the text and who did it, newest first.
  const lines = async () => (await good('GET', '/api/admin/log?search=mine%20to%20remove')).log;
  let log = await lines();
  assert.deepEqual(log.map((l) => l.what), ['Removed a note on', 'Added a note on']);
  assert.ok(log.every((l) => l.detail === '"mine to remove"' && l.who === mine.name && l.target));
  // The admin removes someone else's note, and undo brings it back.
  const again = await good('POST', `/api/work/drivers/${uid}/notes`, { body: 'second' }, headers);
  const second = again.notes.find((n) => n.body === 'second').id;
  assert.ok(second > id, 'an ID is never used twice');
  await good('DELETE', `/api/admin/notes/${second}`);
  [log] = (await good('GET', '/api/admin/log?search=second')).log;
  assert.equal(log.detail, `"second", written by ${mine.name}`);
  await good('POST', `/api/admin/log/${log.id}/undo`);
  assert.ok((await good('GET', `/api/work/drivers/${uid}`, null, headers)).notes.some((n) => n.body === 'second'));
});

test('PCs: who was signed in, when, and what they did there', async () => {
  const PC = 'a'.repeat(32);
  const on = (key) => ({ ...ANA, cookie: '', 'x-eld-admin': '', 'x-eld-pc': key, 'user-agent': 'Mozilla/5.0 (Windows NT 10.0) Chrome/143.0.0.0 Safari/537.36' });
  assert.equal((await good('GET', '/api/admin/pcs')).pcs.length, 0, 'older copies of the tools send no PC');
  assert.equal((await good('GET', '/api/work', null, on(PC))).pc, 'PC 1');
  await good('GET', '/api/work', null, on('wrong'));
  await good('GET', '/api/work', null, { ...on(PC), 'x-lr-token': 'x'.repeat(20) }).then(() => assert.fail(), () => {});
  portal.expired.delete(GOOD);
  await good('POST', '/api/registry/handoff', { email: 'ana@test.example', token: GOOD, host: '' }, on('b'.repeat(32)));
  await good('POST', '/api/work/checks', checkOf([finding('EH-001', Date.now() - HOUR)]), on(PC));
  await good('POST', '/api/work/drivers/c1-d0/notes', { body: 'from PC one' }, on(PC));
  const { problems } = await good('GET', '/api/work/drivers/c1-d0', null, on(PC));
  await good('PATCH', `/api/work/problems/${problems.at(-1).id}`, { take: true }, on(PC));
  await good('POST', '/api/admin/drivers/c1-d0/notes', { body: 'from the admin' });

  const list = await good('GET', '/api/admin/pcs');
  assert.deepEqual(list.pcs.map((p) => [p.name, p.system, p.inUse, p.checks]), [['PC 1', 'Windows, Chrome 143', true, 1], ['PC 2', 'Windows, Chrome 143', true, 0]]);
  assert.equal(list.sessions.length, 2);
  assert.ok(list.work.some((w) => w.kind === 'check' && w.pcId === list.pcs[0].id));
  const page = await good('GET', `/api/admin/pcs/${list.pcs[0].id}`);
  assert.deepEqual([page.sessions.length, page.sessions[0].checks, page.sessions[0].drivers, page.sessions[0].changes], [1, 1, 1, 2]);
  const { actions } = await good('GET', `/api/admin/pc-sessions/${page.sessions[0].id}`);
  assert.deepEqual(actions.map((a) => a.kind), ['check', 'fixed', 'change', 'change']);
  assert.match(actions[0].driver, /First0/);
  assert.match(actions[2].text, /^Added a note on .*"from PC one"$/);
  assert.match(actions[3].text, /^Will fix a problem on /);
  assert.equal((await call('GET', '/api/admin/pc-sessions/999')).status, 404);

  await good('PATCH', `/api/admin/pcs/${list.pcs[0].id}`, { name: ' Front  desk ' });
  assert.equal((await call('PATCH', `/api/admin/pcs/${list.pcs[1].id}`, { name: 'front desk' })).status, 409);
  assert.equal((await call('PATCH', '/api/admin/pcs/999', { name: 'x' })).status, 404);
  assert.equal((await good('GET', '/api/work', null, on(PC))).pc, 'Front desk');
  assert.ok((await good('GET', '/api/admin/activity')).feed.some((w) => w.pc === 'Front desk'));
});

test('how often the driver list updates', async () => {
  const every = async () => (await good('GET', '/api/admin/server')).listEvery;
  assert.equal(await every(), 360);
  for (const minutes of [5, -1, '60', null]) assert.equal((await call('PUT', '/api/admin/list-every', { minutes })).status, 400);
  await good('PUT', '/api/admin/list-every', { minutes: 60 });
  assert.equal(await every(), 60);
  await good('PUT', '/api/admin/list-every', { minutes: 0 });
  assert.equal(await every(), 0);
  assert.deepEqual((await good('GET', '/api/admin/log?search=driver%20list%20update')).log.map((l) => l.detail), ['Only by hand', 'Every hour']);
});

test('saving marks again does not count old work again', async () => {
  const headers = { ...ANA, cookie: '', 'x-eld-admin': '' };
  const now = Date.now();
  const mark = (days, s = 'ok') => ({ s, t: '10:00', ms: now - days * 24 * HOUR });
  const stops = async () => (await good('GET', '/api/admin/team')).people.find((p) => p.email === 'ana@test.example').marks;
  const put = async (marks) => {
    const { revision } = await good('GET', '/api/lr/marks', null, headers);
    return good('PUT', '/api/lr/marks', { marks, baseRevision: revision }, headers);
  };
  const sent = { 'c1-d0': { __meta: { at: now }, a: mark(1), b: mark(12) }, 'c1-d1': { __meta: { at: now }, old: mark(20) } };
  const before = await stops();
  const first = await put(sent);
  assert.equal(await stops(), before + 1, 'only the mark on a recent log counts');
  assert.deepEqual(Object.keys((await good('GET', '/api/lr/marks', null, headers)).marks), ['c1-d0']);
  for (let i = 0; i < 3; i += 1) assert.equal((await put({ ...sent, 'c1-d0': { ...sent['c1-d0'], __meta: { at: now + i } } })).revision, first.revision, 'nothing new, nothing saved');
  assert.equal(await stops(), before + 1);
  assert.ok((await put({ ...sent, 'c1-d0': { ...sent['c1-d0'], c: mark(2, 'alarm') } })).revision > first.revision);
  assert.equal(await stops(), before + 2);
  await put({ 'c1-d0': { c: mark(2, 'alarm') } });
  assert.deepEqual(Object.keys((await good('GET', '/api/lr/marks', null, headers)).marks['c1-d0']), ['c'], 'a cleared mark is cleared');
});

test('marks: only the drivers that changed are sent', async () => {
  // The server and the Review tool must give the same marks the same ID.
  const code = (text) => /export function groupId\(group\) (\{[\s\S]*?\n\})/.exec(text.replaceAll('\r\n', '\n'))[1];
  const review = JSON.parse(fs.readFileSync(path.join(ROOT, 'seed', 'tools.json'), 'utf8')).tools.find((t) => t.id === 'review');
  const source = code(fs.readFileSync(path.join(ROOT, 'src', 'marks.js'), 'utf8'));
  assert.equal(code(review.files['shared/marks-background.js']), source);
  const groupId = new Function('group', source);
  const idsOf = (marks) => Object.fromEntries(Object.entries(marks).map(([driver, group]) => [driver, groupId(group)]));

  const headers = { ...ANA, cookie: '', 'x-eld-admin': '' };
  const mark = (s = 'ok') => ({ s, t: '10:00', ms: Date.now() - HOUR });
  const now = await good('GET', '/api/lr/marks', null, headers);
  const marks = { d1: { __meta: { at: 1 }, a: mark() }, d2: { a: mark('alarm') }, d3: { a: 'ok' } };
  let { revision } = await good('PUT', '/api/lr/marks', { marks, baseRevision: now.revision }, headers);

  const save = (changed, base = revision) => call('POST', '/api/lr/marks/save', { marks: changed, ids: idsOf(marks), baseRevision: base }, headers);
  marks.d2 = { ...marks.d2, b: mark() };
  delete marks.d3;
  const saved = await save({ d2: marks.d2 });
  assert.equal(saved.status, 200, saved.text);
  assert.equal(saved.json.revision, revision + 1);
  const all = await call('GET', '/api/lr/marks', undefined, headers);
  assert.deepEqual(all.json.marks, marks, 'one driver sent, one removed, one untouched');
  assert.equal(all.headers.get('etag'), saved.json.etag);

  assert.equal((await save({}, revision)).json.serverRevision, revision + 1, 'saved by another PC since');
  revision += 1;
  marks.d1 = { ...marks.d1, c: mark() };
  const missed = await save({});
  assert.deepEqual([missed.status, missed.json.code], [409, 'send-all'], 'a change that was not sent is found');
  assert.equal((await save({ d1: { x: 'maybe' } })).status, 400);

  const load = (ids, more = {}) => call('POST', '/api/lr/marks/load', { ids }, { ...headers, ...more });
  const part = (await load({ ...idsOf(all.json.marks), d2: 'other' })).json;
  assert.deepEqual([Object.keys(part.marks), Object.keys(part.ids), part.revision], [['d2'], ['d1', 'd2'], revision]);
  assert.deepEqual((await load({})).json.marks, all.json.marks);
  assert.equal((await load({}, { 'if-none-match': saved.json.etag })).status, 304);
  assert.equal((await call('POST', '/api/lr/marks/load', { ids: {} }, { ...headers, 'x-lr-token': 'other-token-0123456789' })).status, 403);
});

test('the staff list is only for admins', async () => {
  const out = { cookie: '', 'x-eld-admin': '' };
  const { people } = await good('GET', '/api/admin/team');
  assert.ok(people.length > 1);
  assert.equal((await good('GET', '/api/config')).employees.length, people.length);
  for (const headers of [out, { ...out, 'x-lr-email': 'ana@test.example' }, { ...out, ...ANA, 'x-lr-token': 'other-token-0123456789' }, { ...out, 'x-lr-email': 'bob@test.example', 'x-lr-token': GOOD }]) {
    const r = await call('GET', '/api/config', undefined, headers);
    assert.equal(r.status, 401);
    assert.ok(!r.text.includes('@test.example'));
  }
  const mine = await call('GET', '/api/config', undefined, { ...out, ...ANA });
  assert.deepEqual(mine.json.employees.map((p) => p.email), ['ana@test.example'], 'only the person signed in');
  const menu = await call('GET', '/api/config/menu', undefined, { ...out, 'if-none-match': mine.headers.get('etag') });
  assert.equal(menu.status, 200);
  assert.deepEqual(menu.json.employees, []);
  assert.deepEqual(menu.json.templates, mine.json.templates);
});

test('all tools as a zip: download, edit, check, upload', async () => {
  const get = async (query = '') => {
    const res = await fetch(URL_ + '/api/admin/tools-zip' + query, { headers: { cookie } });
    assert.equal(res.status, 200);
    return Object.fromEntries([...unzip(Buffer.from(await res.arrayBuffer()))].map(([name, body]) => [name, body.toString()]));
  };
  const send = async (files, query = '', data = null) => {
    const res = await fetch(URL_ + '/api/admin/tools-zip' + query, { method: 'POST', headers: { cookie, 'x-eld-admin': '1', 'content-type': 'application/zip' }, body: data || zip(files) });
    return { status: res.status, ...(await res.json()) };
  };
  const row = ({ plan }, id) => plan.find((t) => t.id === id);
  const meta = async () => (await good('GET', '/api/tools/meta')).check;
  assert.equal((await fetch(URL_ + '/api/admin/tools-zip')).status, 401);
  assert.equal((await fetch(URL_ + '/api/admin/tools-zip', { method: 'POST', body: 'x' })).status, 401);

  const files = await get();
  assert.ok(files['HOW TO EDIT.txt'] && files['versions.json'] && files['copy-info/tool.json']);
  assert.deepEqual(Object.keys(await get('?tool=review')).filter((n) => n.endsWith('tool.json')), ['review/tool.json']);
  const other = await get(); // someone else's copy
  const before = await meta();
  assert.ok((await send(files)).plan.every((t) => t.state === 'same'), 'an untouched copy changes nothing');
  const windows = Object.fromEntries(Object.entries(files).map(([name, text]) => ['my folder/' + name, '\uFEFF' + text.replace(/\r?\n/g, '\r\n')]));
  assert.ok((await send({ ...windows, 'my folder/desktop.ini': 'x' })).plan.every((t) => t.state === 'same'), 'other line ends are no change');

  // An edit and the example from the guide.
  const css = 'review/tools/review/review.css';
  const guide = fs.readFileSync(path.join(ROOT, 'TOOLS-GUIDE.md'), 'utf8').replace(/\r\n/g, '\n').split('\x60hello/');
  const hello = Object.fromEntries(['tool.json', 'content.js', 'style.css'].map((name) => ['hello/' + name, guide.find((part) => part.startsWith(name + '\x60')).split('\x60\x60\x60')[1].replace(/^\w+\n/, '')]));
  const edited = { ...files, [css]: files[css] + '\n/* mine */', ...hello };
  const checked = await send(edited);
  assert.deepEqual(row(checked, 'review').files, [{ file: 'tools/review/review.css', kind: 'changed' }]);
  assert.equal(row(checked, 'hello').state, 'new', row(checked, 'hello').problem);
  assert.equal(row(checked, 'copy-info').state, 'same');
  assert.equal(await meta(), before, 'checking publishes nothing');

  // One mistake stops everything, with the file and line.
  const script = 'review/tools/review/review.js';
  const broken = { ...edited, [script]: files[script] + '\nlet a = ;' };
  assert.match(row(await send(broken), 'review').problem, /review\.js line \d+/);
  assert.equal((await send(broken, '?publish=1')).status, 400);
  assert.match(row(await send({ ...files, 'review/tool.json': '{ "id": "review",, }' }), 'review').problem, /typing mistake/);
  const { 'review/tool.json': _, ...noSettings } = files;
  assert.match(row(await send(noSettings), 'review').problem, /no tool\.json/);
  assert.ok((await send({ ...hello, 'copy/tool.json': hello['hello/tool.json'], 'copy/content.js': '1', 'copy/style.css': '' })).plan.some((t) => /Two folders/.test(t.problem)));
  assert.match(row(await send({ ...files, 'review/photo.png': Buffer.from([0x89, 0x50, 0xff, 0xfe]) }), 'review').problem, /not a text file/);
  for (const data of ['hello', zip(files).subarray(0, 5000), zip({ 'a.txt': 'x' })]) assert.equal((await send(null, '', data)).status, 400);
  assert.equal(await meta(), before);

  const done = await send(edited, '?publish=1&message=My%20change');
  assert.deepEqual(done.published.map((t) => t.id).sort(), ['hello', 'review']);
  assert.match((await good('GET', '/api/tools/review')).tool.files['tools/review/review.css'], /\/\* mine \*\/$/);
  assert.equal((await good('GET', '/api/admin/tools/review/versions')).versions[0].note, 'My change');
  // The same folder can be edited further. Someone else's older copy cannot overwrite it.
  assert.equal(row(await send({ ...edited, [css]: 'body{}' }), 'review').state, 'changed');
  assert.equal(row(await send(other), 'review').state, 'same');
  assert.match(row(await send({ ...other, [css]: 'body{}' }), 'review').problem, /Someone published version/);

  // Test mode: only the Chrome with the code gets the edit.
  const state = async () => (await good('GET', '/api/admin/tools')).test;
  const { code } = await state();
  const mine = { cookie: '', 'x-eld-admin': '', 'x-access-key': code };
  const team = { ...mine, 'x-access-key': 'test-000000000000000000000000' };
  const cssFor = async (headers) => (await good('GET', '/api/tools/review', undefined, headers)).tool.files['tools/review/review.css'];
  const live = await meta();
  const save = (all) => good('POST', '/api/admin/tools-test', { files: all });
  const third = { ...edited, [css]: '/* third */', 'extra/tool.json': hello['hello/tool.json'].replace('"hello"', '"extra"'), 'extra/content.js': '1;', 'extra/style.css': '' };
  assert.deepEqual((await save(third)).test.tools.map((t) => [t.id, t.arrived]).sort(), [['extra', false], ['review', false]]);
  assert.equal((await state()).connected, false);
  const mineNow = (await good('GET', '/api/tools/meta', undefined, mine)).check;
  assert.match(mineNow, /extra@/);
  assert.notEqual(mineNow, live);
  assert.equal((await good('GET', '/api/tools/meta', undefined, team)).check, live, 'the team notices nothing');
  assert.equal(await cssFor(mine), '/* third */');
  assert.match(await cssFor(team), /mine/);
  assert.equal((await call('GET', '/api/tools/extra', undefined, team)).status, 404);
  assert.equal((await call('GET', '/api/tools/review/background-bundle', undefined, mine)).status, 200);
  assert.deepEqual([(await state()).connected, (await state()).tools.find((t) => t.id === 'review').arrived], [true, true]);
  await save(third);
  assert.equal((await good('GET', '/api/tools/meta', undefined, mine)).check, mineNow, 'saving the same again downloads nothing');
  assert.match(row(await save({ ...third, [script]: 'let a = ;' }), 'review').problem, /line 1/);
  assert.match(row(await save({ ...third, 'review/photo.png': null }), 'review').problem, /not a text file/);
  assert.equal(await cssFor(mine), '/* third */', 'a mistake keeps the last good copy');
  await good('DELETE', '/api/admin/tools-test');
  assert.equal((await good('GET', '/api/tools/meta', undefined, mine)).check, live);
  await save(third);
  assert.equal((await good('POST', '/api/admin/tools-test/publish', { message: 'Tried it' })).published.length, 2);
  assert.equal(await cssFor(team), '/* third */');
  assert.deepEqual((await state()).tools, []);
  assert.equal(row(await save({ ...third, [css]: '/* fourth */' }), 'review').state, 'changed', 'the folder can be edited further');
  await good('DELETE', '/api/admin/tools-test');
  assert.equal((await call('POST', '/api/admin/tools-test', { files: third }, { cookie: '' })).status, 401);

  // A new code: the old one gets the normal tools, the new one gets the test.
  await save({ ...third, [css]: '/* fifth */' });
  assert.equal(await cssFor(mine), '/* fifth */');
  assert.equal((await call('POST', '/api/admin/tools-test/code', undefined, { cookie: '' })).status, 401);
  const next = (await good('POST', '/api/admin/tools-test/code')).test;
  assert.notEqual(next.code, code);
  assert.equal(next.connected, false);
  assert.ok(next.codeUntil > Date.now() + 6 * 86400000);
  assert.equal(await cssFor(mine), '/* third */');
  assert.equal(await cssFor({ ...mine, 'x-access-key': next.code }), '/* fifth */');
  // Turned off, the code does nothing. Turned on again, the edits are still there.
  const withNext = { ...mine, 'x-access-key': next.code };
  assert.equal((await call('PUT', '/api/admin/tools-test/code', { on: false }, { cookie: '' })).status, 401);
  assert.equal((await call('PUT', '/api/admin/tools-test/code', { on: 'no' })).status, 400);
  assert.equal((await good('PUT', '/api/admin/tools-test/code', { on: false })).test.on, false);
  assert.equal(await cssFor(withNext), '/* third */');
  await good('PUT', '/api/admin/tools-test/code', { on: true });
  assert.equal(await cssFor(withNext), '/* fifth */');
  await good('DELETE', '/api/admin/tools-test');
  for (const id of ['hello', 'extra']) await good('DELETE', `/api/admin/tools/${id}`);
});

test('a backup can be uploaded and put back', async () => {
  const send = async (data, go = '', headers = {}) => {
    const res = await fetch(`${URL_}/api/admin/restore${go}`, { method: 'POST', headers: { cookie, 'x-eld-admin': '1', 'content-type': 'application/zip', ...headers }, body: data });
    return { status: res.status, json: await res.json() };
  };
  const folder = path.join(dir, 'backups');
  const names = async () => (await good('GET', '/api/admin/team')).people.map((p) => p.name).sort();
  const { name } = await good('POST', '/api/admin/backups');
  const file = fs.readFileSync(path.join(folder, name));
  const before = await names();
  const config = (await good('GET', '/api/health')).revision;
  const code = (await good('GET', '/api/admin/tools')).test.code;
  await sleep(1100); // backups are named by the second
  await good('POST', '/api/admin/people', { name: 'Later Person', email: 'later@test.example' });
  const css = JSON.parse(JSON.stringify(await good('GET', '/api/admin/tools'))).tools?.length;

  assert.equal((await send(file, '?go=1', { cookie: '' })).status, 401);
  assert.equal((await send(Buffer.from('{"old":"json"}'), '?go=1')).status, 400);
  assert.equal((await send(Buffer.alloc(0), '?go=1')).status, 400);
  assert.equal((await send(Buffer.alloc(3e6, 'x'))).status, 400);
  const [one, two] = await Promise.all([send(file), send(file)]);
  assert.ok([one, two].every((r) => [200, 409].includes(r.status)) && [one, two].some((r) => r.status === 200), 'two uploads at once do not mix');
  const broken = Buffer.from(file);
  broken.fill(7, 4096);
  assert.equal((await send(broken, '?go=1')).status, 400);
  const strange = path.join(dir, 'strange.db');
  const other = new DatabaseSync(strange);
  other.exec('CREATE TABLE x (a); PRAGMA user_version = 6;');
  other.close();
  assert.equal((await send(fs.readFileSync(strange), '?go=1')).status, 400);
  // Reads as a backup, but a value in it cannot be used: everything is taken back.
  const halfway = path.join(dir, 'halfway.db');
  fs.writeFileSync(halfway, file);
  const edit = new DatabaseSync(halfway);
  edit.exec("INSERT INTO meta VALUES ('odd', '{')");
  edit.close();
  assert.equal((await send(fs.readFileSync(halfway), '?go=1')).status, 400);
  assert.ok((await names()).includes('Later Person'));

  const look = await send(file);
  assert.equal(look.json.found.people, before.length);
  assert.equal(look.json.now.people, before.length + 1);
  assert.ok((await names()).includes('Later Person'), 'looking changes nothing');
  const done = await send(file, '?go=1');
  assert.equal(done.status, 200, JSON.stringify(done.json));
  assert.deepEqual(await names(), before);
  assert.ok((await good('GET', '/api/health')).revision > config, 'extensions notice the change');
  const after = await good('GET', '/api/admin/tools');
  assert.equal(after.test.code, code);
  assert.equal(after.tools?.length, css);
  assert.ok((await good('GET', '/api/admin/log')).log.some((l) => l.what === 'Restored a backup'));
  assert.deepEqual(fs.readdirSync(dir).filter((f) => f.startsWith('uploaded-')), []);
  // The data from before is kept and can be put back the same way.
  assert.equal((await send(fs.readFileSync(path.join(folder, done.json.saved)), '?go=1')).status, 200);
  assert.ok((await names()).includes('Later Person'));
});
