import fs from 'node:fs';
import path from 'node:path';
import express from 'express';
import { DB_FILE, db, all, get, meta, onPc, run, setMeta } from './db.js';
import { Oops, need } from './errors.js';
import { ROOT, settings } from './settings.js';
import * as auth from './auth.js';
import * as checks from './checks.js';
import * as copy from './copy.js';
import * as office from './office.js';
import * as pcs from './pcs.js';
import * as people from './people.js';
import * as portal from './portal.js';
import * as tools from './tools.js';
import { planFolder, planForPage, publishPlan, published, toolsZip } from './tool-folder.js';
import * as test from './tool-test.js';
import { backgroundCode, screenHtml } from './bundle.js';
import { checkScript } from './check-script.js';
import { renderPreview } from './engine.js';
import { subscribe, tell } from './live.js';
import { note, recentLog, takeUndo, undo } from './log.js';
import { changedMarks, marksOf, saveChanges, saveMarks } from './marks.js';
import { restore } from './restore.js';
import { keyIsRight, signedInPerson, staff } from './staff.js';

const WHO = 'Admin';
export const app = express();
app.disable('x-powered-by');
app.set('etag', false);
if (settings.trustProxy) app.set('trust proxy', /^\d+$/.test(settings.trustProxy) ? Number(settings.trustProxy) : settings.trustProxy.split(',').map((s) => s.trim()));

// ---- Limits and headers ----------------------------------------------------------------

function limit(perMinute, keyOf) {
  let counts = new Map();
  setInterval(() => { counts = new Map(); }, 60000).unref();
  return (req, res, next) => {
    const key = keyOf(req);
    counts.set(key, (counts.get(key) || 0) + 1);
    if (counts.get(key) > perMinute) throw new Oops(429, 'Too many requests. Wait a minute.');
    next();
  };
}
const byIp = (req) => req.ip || 'unknown';

app.use((req, res, next) => {
  res.set({ 'x-content-type-options': 'nosniff', 'referrer-policy': 'no-referrer', 'x-frame-options': 'DENY', 'cache-control': 'no-store', 'content-security-policy': "default-src 'none'; frame-ancestors 'none'" });
  next();
});
app.use('/api', limit(300, byIp));
app.use(['/api', '/tool-files'], (req, res, next) => {
  const open = req.originalUrl.startsWith('/api/health') || req.originalUrl.startsWith('/api/admin/');
  if (!settings.accessKey || open || keyIsRight(req) || test.isTest(req) || auth.sessionOf(req)) return next();
  throw new Oops(401, 'Access key required.', { code: 'access-key' });
});
const body = (size) => express.json({ limit: size });
const id = (req) => Number(req.params.id);

// ---- For the extension ---------------------------------------------------------------------
// Installed extensions rely on these addresses and reply formats.

const startedAt = Date.now();
app.get('/api/health', (req, res) => {
  const { revision, at } = meta('config');
  res.json({ ok: true, service: 'eld-tools-config-server', version: '2.0.0', revision, updatedAt: new Date(at).toISOString(), serverTime: new Date().toISOString() });
});

// Only a signed-in admin gets the whole staff list. The extension gets the menu and
// the details of the person signed in on that PC.
const sendConfig = (req, res, list, who) => {
  const { etag, body: config } = copy.configForExtensions(list, who);
  res.set('etag', etag);
  if (req.get('if-none-match') === etag) return res.status(304).end();
  res.json(config);
};
app.get('/api/config', (req, res) => {
  if (auth.sessionOf(req)) return sendConfig(req, res, all('SELECT * FROM people ORDER BY id'), 'all');
  const me = signedInPerson(req);
  if (!me) throw new Oops(401, 'Sign in to Rtelogs first.', { code: 'sign-in' });
  sendConfig(req, res, [me], me.id);
});
app.get('/api/config/menu', (req, res) => sendConfig(req, res, [], 'menu'));

app.get('/api/drivers-index', (req, res) => {
  const list = portal.listForExtensions();
  if (!list.built) throw new Oops(404, 'Index not built yet.');
  const etag = `"${list.hash}"`;
  res.set('etag', etag);
  if (req.get('if-none-match') === etag) return res.status(304).end();
  res.json({
    ok: true,
    index: { v: 1, fetchedAt: list.builtAt, incomplete: [], companies: list.companies, truncated: list.cut },
    meta: { builtAt: new Date(list.builtAt).toISOString(), source: 'server', revision: list.revision, hash: list.hash },
  });
});
app.get('/api/rtelogs-index/progress', (req, res) => res.json({ ok: true, ...portal.progress, serverTime: new Date().toISOString() }));

app.get('/api/tools/meta', (req, res) => {
  const list = test.isTest(req) ? test.stamps() : tools.stamps();
  res.json({ ok: true, ...tools.toolsState(), count: list.length, check: list.map((t) => `${t.id}@${t.stamp}`).join('|') });
});
app.get('/api/tools', (req, res) => res.json({ ok: true, schema: 2, ...tools.toolsState(), count: tools.stamps().length, tools: test.isTest(req) ? test.testTools() : tools.liveTools() }));
const toolOf = (req) => {
  const tool = test.isTest(req) ? test.testTool(req.params.id) : tools.liveTool(req.params.id);
  if (!tool) throw new Oops(404, 'Tool not found.');
  return tool;
};
app.get(['/api/tools/:id', '/api/tools/:id/source'], (req, res) => res.json({ ok: true, ...tools.toolsState(), tool: toolOf(req) }));
app.get('/api/tools/:id/background-bundle', async (req, res) => res.type('application/javascript').send(await backgroundCode(toolOf(req))));
app.get('/api/tools/:id/popup-bundle', async (req, res) => {
  const html = await screenHtml(toolOf(req));
  res.removeHeader('x-frame-options');
  res.set('content-security-policy', 'frame-ancestors *').type('html').send(html);
});
app.get('/tool-files/_runtime/bridge.js', (req, res) => res.set('content-security-policy', '').type('js').sendFile(path.join(ROOT, 'runtime', 'bridge.js')));
app.get('/tool-files/:id/*file', (req, res) => {
  const name = req.params.file.join('/');
  const { files } = toolOf(req);
  if (!Object.hasOwn(files, name)) throw new Oops(404, 'File not found.');
  res.removeHeader('x-frame-options');
  res.set('content-security-policy', 'frame-ancestors *').type(path.extname(name) || 'txt').send(files[name]);
});

const REUSE_MS = 9 * 60000;
const RECHECK_MS = 864e5;
app.post('/api/registry/handoff', limit(30, byIp), body('64kb'), async (req, res) => {
  if (settings.handoffSecret && !auth.sameText(req.get('x-handoff-secret'), settings.handoffSecret)) throw new Oops(403, 'Forbidden.');
  const email = String(req.body?.email ?? '').trim().toLowerCase();
  const token = String(req.body?.token ?? '').trim();
  const host = String(req.body?.host ?? '').trim();
  need(people.isEmail(email), 'Invalid email.');
  need(token.length >= 16 && token.length <= 512, 'Invalid token length.');
  need(host.length <= 100, 'Host too long.');
  if (!people.findByAnyEmail(email)) throw new Oops(404, 'Unknown employee email.');
  const checkOwner = () => {
    if (get('SELECT 1 FROM portal_sessions WHERE token = ? AND email <> ?', token, email)) throw new Oops(409, 'This portal token is already registered to another employee.');
  };
  checkOwner();
  const now = Date.now();
  const saved = portal.session(email);
  const same = saved && saved.token === token && !saved.expired_at;
  people.pulse(email, 'rtelogs');
  if (same && now - saved.updated_at < REUSE_MS) {
    pcs.seen(req, email, 'rtelogs');
    return res.json({ ok: true, deduped: true });
  }
  const recheck = !same || now - saved.checked_at > RECHECK_MS;
  if (recheck && !settings.handoffTrust && !(await portal.tokenWorks(token))) throw new Oops(400, 'token rejected');
  checkOwner(); // someone else may have signed in while Rtelogs was asked
  const first = !portal.hasSignIn();
  run(`INSERT INTO portal_sessions VALUES (?, ?, ?, ?, ?, NULL) ON CONFLICT (email) DO UPDATE SET token = excluded.token, host = excluded.host,
    updated_at = excluded.updated_at, checked_at = excluded.checked_at, expired_at = NULL`, email, token, host, now, recheck ? now : saved.checked_at);
  pcs.seen(req, email, 'rtelogs');
  tell('team');
  res.json({ ok: true });
  if (first) portal.buildList();
});

const byPerson = limit(120, (req) => `${byIp(req)}|${req.get('x-lr-email') || ''}`);
// Who is asking and on which PC. What the work saves is tied to that PC.
const fromTeam = (work) => (req, res) => {
  const person = staff(req);
  const pc = pcs.seen(req, person.email, person.source);
  return onPc({ ...person, pc }, () => work(req, res, { ...person, pc }));
};
app.get('/api/lr/marks', byPerson, fromTeam((req, res, { email, source }) => {
  const { etag, body: marks } = marksOf(email, source);
  res.set('etag', etag);
  if (req.get('if-none-match') === etag) return res.status(304).end();
  res.json(marks);
}));
app.put('/api/lr/marks', byPerson, body('2mb'), fromTeam((req, res, { email, source }) => {
  res.json(saveMarks(email, source, req.body || {}));
}));

// The same, but only for the drivers that changed.
app.post('/api/lr/marks/save', byPerson, body('2mb'), fromTeam((req, res, { email, source }) => {
  res.json(saveChanges(email, source, req.body || {}));
}));
app.post('/api/lr/marks/load', byPerson, body('512kb'), fromTeam((req, res, { email, source }) => {
  const { etag, body: marks } = changedMarks(email, source, req.body || {});
  res.set('etag', etag);
  if (req.get('if-none-match') === etag) return res.status(304).end();
  res.json(marks);
}));

// New in this server: shared checks, problems and notes.
app.post('/api/work/checks', byPerson, body('1mb'), fromTeam((req, res, { email, source }) => {
  const result = checks.saveCheck({ ...req.body, source }, email);
  res.json({ ...checks.driverForTool(String(req.body.driver.uid).trim(), email), ...result });
}));
app.get('/api/work', byPerson, fromTeam((req, res, { email, pc }) => res.json({ ...checks.workFor(email), pc: pcs.nameOfPc(pc) })));
app.get('/api/work/drivers/:uid', byPerson, fromTeam((req, res, { email }) => res.json(checks.driverForTool(req.params.uid, email))));
app.post('/api/work/drivers/:uid/notes', byPerson, body('16kb'), fromTeam((req, res, { email }) => {
  checks.addNote(req.params.uid, req.body?.body, people.findByAnyEmail(email)?.name || email);
  takeUndo(); // the admin page must not offer to undo this
  res.json(checks.driverForTool(req.params.uid, email));
}));
app.delete('/api/work/notes/:id', byPerson, fromTeam((req, res, { email }) => {
  const name = people.findByAnyEmail(email)?.name || email;
  const row = get('SELECT driver_uid FROM notes WHERE id = ?', id(req));
  checks.removeNote(id(req), name, name);
  takeUndo();
  res.json(checks.driverForTool(row.driver_uid, email));
}));
app.patch('/api/work/problems/:id', byPerson, body('4kb'), fromTeam((req, res, { email }) => {
  const me = people.findByAnyEmail(email);
  const { state, take } = req.body || {};
  checks.changeProblem(id(req), { state, takenBy: take === undefined ? undefined : take ? me?.id : null }, { email, who: me?.name || email });
  checks.noteProblemChange(id(req), { state, take }, me?.name || email);
  res.json({ ok: true });
}));

// ---- Signing in to the admin -------------------------------------------------------------------

app.get('/api/admin/status', (req, res) => res.json({ ok: true, configured: auth.hasPassword(), authed: Boolean(auth.sessionOf(req)) }));
app.post('/api/admin/setup', limit(20, byIp), body('4kb'), async (req, res) => { await auth.setUp(req, res); res.json({ ok: true }); });
app.post('/api/admin/login', limit(40, byIp), body('4kb'), async (req, res) => { await auth.signIn(req, res); note(WHO, 'Signed in'); res.json({ ok: true }); });
app.post('/api/admin/extension-token', limit(40, byIp), body('4kb'), async (req, res) => res.json({ ok: true, token: await auth.signIn(req, res) }));
app.post('/api/admin/logout', (req, res) => { auth.signOut(req, res); res.json({ ok: true }); });

// ---- Admin ----------------------------------------------------------------------------------------

const admin = express.Router();
admin.use(auth.requireAdmin);
const ok = (res, extra = {}) => {
  const undoId = takeUndo();
  res.json({ ok: true, ...(undoId ? { undo: undoId } : {}), ...extra });
};

// Is everything the team depends on working?
const signIns = () => all('SELECT s.email, s.updated_at, s.expired_at, p.name FROM portal_sessions s LEFT JOIN people p ON p.email = s.email ORDER BY s.expired_at IS NOT NULL, s.updated_at DESC');
function status() {
  const chosen = meta('portalAccount');
  const working = signIns().filter((s) => !s.expired_at);
  const used = working.find((s) => s.email === chosen) || working[0];
  return {
    login: used ? { name: used.name || used.email, at: used.updated_at } : null, list: meta('list'), build: portal.progress,
    listError: get('SELECT error FROM list_builds ORDER BY at DESC LIMIT 1')?.error || null,
    tools: tools.toolList().map((t) => ({ id: t.id, name: t.meta.name, paused: t.paused })), autoCheck: checks.autoCheck(), zms: checks.zmsState(), office: office.officeState(), backupAt: backups()[0]?.at || null,
  };
}

admin.get('/live', (req, res) => subscribe(req, res, () => auth.stillSignedIn(req.admin)));
const everyone = () => all('SELECT id, name, email, zms_email FROM people ORDER BY name COLLATE NOCASE');
const period = (req) => ({ from: Number(req.query.from) || Date.now() - 864e5, to: Number(req.query.to) || Date.now() + 1000 });

// The numbers and states beside the menu.
admin.get('/nav', (req, res) => {
  const { drivers } = checks.summary(0);
  const { login, zms, office: site } = status();
  ok(res, { drivers: drivers + zms.drivers, companies: get('SELECT COUNT(*) AS n FROM companies WHERE active = 1').n, people: get('SELECT COUNT(*) AS n FROM people').n, problems: get("SELECT COUNT(*) AS n FROM problems WHERE state = 'open'").n, rtelogs: login, zms, office: site.connected ? site : null, queue: checks.queueState() });
});
admin.get('/overview', (req, res) => {
  const { from, to } = period(req);
  const team = people.team({ from, to });
  ok(res, {
    apps: checks.byApp(from), summary: checks.summary(from), status: status(), signIn: portal.hasSignIn(), queue: checks.queueState(), feed: checks.feed(Date.now() - 14 * 864e5, 12),
    drivers: checks.board().drivers.slice(0, 8).map(({ duty, ...d }) => d),
    active: team.filter((p) => p.slots.length || p.drivers || p.checks).map(({ id: person, name, apps, lastSeen }) => ({ id: person, name, apps, lastSeen })),
    neverSeen: team.filter((p) => !p.lastSeen).length, noZms: team.filter((p) => !p.zmsEmail).length, team: team.length,
  });
});
admin.get('/activity', (req, res) => { const { from, to } = period(req); ok(res, { feed: checks.feed(from, 5000, to) }); });
admin.get('/problems', (req, res) => ok(res, { problems: checks.problemList(String(req.query.state || 'open')), summary: checks.summary(0), signIn: portal.hasSignIn(), queue: checks.queueState(), people: everyone() }));
admin.post('/problems', body('256kb'), (req, res) => { checks.changeProblems(req.body?.ids, req.body || {}, WHO); ok(res); });
admin.get('/fleet', (req, res) => ok(res, { ...checks.fleet(), signIn: portal.hasSignIn(), queue: checks.queueState() }));
admin.get('/drivers/:uid', (req, res) => ok(res, { driver: checks.driverPage(req.params.uid), signIn: portal.hasSignIn(), people: everyone() }));
admin.post('/drivers/:uid/notes', body('16kb'), (req, res) => ok(res, { id: checks.addNote(req.params.uid, req.body?.body, WHO) }));
admin.put('/drivers/:uid/assign', body('4kb'), (req, res) => { checks.assignDriver(req.params.uid, req.body?.personId ?? null); ok(res); });
admin.delete('/notes/:id', (req, res) => { checks.removeNote(id(req), WHO); ok(res); });
admin.patch('/problems/:id', body('4kb'), (req, res) => { checks.changeProblem(id(req), req.body || {}, { who: WHO }); ok(res); });
admin.post('/checks', body('256kb'), (req, res) => {
  if (!portal.hasSignIn()) throw new Oops(409, 'Nobody is signed in to Rtelogs. Someone on the team has to open Rtelogs with the extension once.');
  const { drivers, company, everyone } = req.body || {};
  const list = everyone ? checks.allDrivers() : company ? checks.allDrivers(String(company)) : Array.isArray(drivers) ? drivers.map(String) : [];
  need(list.length, 'There is nobody to check.');
  ok(res, { queue: checks.checkDrivers(list) });
});
admin.delete('/checks', (req, res) => { checks.stopChecks(); ok(res); });

admin.get('/team', (req, res) => {
  ok(res, { zms: checks.zmsState(), office: office.officeState(), people: people.team(period(req)), portalAccount: meta('portalAccount') });
});
admin.get('/pcs', (req, res) => ok(res, pcs.pcList(period(req))));
admin.get('/pcs/:id', (req, res) => ok(res, { pc: pcs.onePc(id(req)), sessions: pcs.sessions({ ...period(req), pc: id(req) }) }));
admin.get('/pc-sessions/:id', (req, res) => ok(res, { actions: pcs.actionsOf(id(req)) }));
admin.patch('/pcs/:id', body('4kb'), (req, res) => { pcs.renamePc(id(req), req.body?.name, WHO); ok(res); });
admin.get('/people/:id/work', (req, res) => ok(res, { work: people.personDays(id(req), Date.now() - 14 * 864e5) }));
admin.post('/people', body('256kb'), (req, res) => (Array.isArray(req.body?.rows) ? ok(res, people.addMany(req.body.rows, WHO)) : ok(res, { id: people.addPerson(req.body || {}, WHO) })));
admin.patch('/people/:id', body('16kb'), (req, res) => { people.changePerson(id(req), req.body || {}, WHO); ok(res); });
admin.delete('/people/:id', (req, res) => { people.removePerson(id(req), WHO); ok(res); });

admin.get('/copy', (req, res) => ok(res, copy.copySettings()));
admin.post('/copy/preview', body('512kb'), async (req, res) => {
  const { engine, timezone } = copy.copySettings();
  ok(res, await renderPreview(String(req.body?.body ?? ''), { engine: { ...engine, ...req.body?.engine, operatorId: '#S123' }, timezone }, req.body?.names === true));
});
admin.post('/copy/templates', body('512kb'), (req, res) => ok(res, { id: copy.addTemplate(req.body || {}, WHO) }));
admin.patch('/copy/templates/:id', body('512kb'), (req, res) => { copy.changeTemplate(req.params.id, req.body || {}, WHO); ok(res); });
admin.delete('/copy/templates/:id', (req, res) => { copy.removeTemplate(req.params.id, WHO); ok(res); });
admin.post('/copy/buttons', body('16kb'), (req, res) => ok(res, { id: copy.addButton(req.body || {}, WHO) }));
admin.put('/copy/buttons', body('16kb'), (req, res) => { copy.orderButtons(req.body?.ids, WHO); ok(res); });
admin.patch('/copy/buttons/:id', body('16kb'), (req, res) => { copy.changeButton(req.params.id, req.body || {}, WHO); ok(res); });
admin.delete('/copy/buttons/:id', (req, res) => { copy.removeButton(req.params.id, WHO); ok(res); });
admin.put('/copy/formats', body('16kb'), (req, res) => { copy.changeFormats(req.body || {}, WHO); ok(res); });

admin.get('/tools', (req, res) => ok(res, { tools: tools.toolList(), test: test.testState() }));
// The tools as a folder: download it, edit it, upload it again.
admin.get('/tools-zip', (req, res) => {
  const only = req.query.tool ? String(req.query.tool) : null;
  const data = toolsZip(only);
  res.attachment(`${only || 'eld-tools'}-${new Date().toISOString().slice(0, 10)}.zip`).type('zip').send(data);
});
admin.post('/tools-zip', express.raw({ type: () => true, limit: '16mb' }), async (req, res) => {
  const found = await planFolder(req.body, verifyTool);
  if (req.query.publish !== '1') return ok(res, { plan: planForPage(found.plan) });
  ok(res, { published: publishPlan(found, WHO, String(req.query.message || 'Uploaded as a zip')) });
});

// Trying the edited tools in one Chrome first. A folder comes as { files }, or as a zip.
admin.post('/tools-test', express.json({ limit: '24mb' }), express.raw({ type: 'application/zip', limit: '16mb' }), async (req, res) => {
  const found = await planFolder(Buffer.isBuffer(req.body) ? req.body : req.body?.files, verifyTool);
  // With a mistake in it, the test Chrome keeps the last good copy.
  if (!found.plan.some((row) => row.problem)) test.setTest(found.plan, found.copy);
  ok(res, { plan: planForPage(found.plan), test: test.testState() });
});
admin.post('/tools-test/publish', body('4kb'), (req, res) => ok(res, { published: test.publishTest(WHO, String(req.body?.message || ''), published) }));
admin.post('/tools-test/code', (req, res) => { test.newCode(); ok(res, { test: test.testState() }); });
admin.put('/tools-test/code', body('1kb'), (req, res) => {
  need(typeof req.body?.on === 'boolean', 'Say if the test code is on or off.');
  test.setCodeOn(req.body.on);
  ok(res, { test: test.testState() });
});
admin.delete('/tools-test', (req, res) => { test.stopTest(); ok(res); });
admin.get('/tools/:id/versions', (req, res) => ok(res, { versions: tools.versions(req.params.id) }));
admin.get('/tools/:id/versions/:version', (req, res) => {
  const found = tools.versionOf(req.params.id, Number(req.params.version));
  if (!found) throw new Oops(404, 'That version is gone.');
  ok(res, found);
});
const verifyTool = async (checked) => {
  // Bundling catches syntax errors and missing files before anyone gets them.
  const trial = { ...checked.meta, files: checked.files, updatedAt: `trial-${Date.now()}` };
  await backgroundCode(trial);
  if (trial.popup) await screenHtml(trial);
  for (const [name, code] of Object.entries(checked.files)) {
    if (trial.contentScripts.some((script) => script.js.includes(name))) checkScript(name, code);
  }
};
const publishOne = async (input, req) => {
  await verifyTool(tools.checkTool(input));
  return tools.publish(input, { who: WHO, message: req.body?.message, base: req.body?.base ?? null });
};
admin.post('/tools', body('8mb'), async (req, res) => ok(res, await publishOne(req.body?.tool, req)));
admin.post('/tools/:id/live', body('4kb'), (req, res) => { tools.goLive(req.params.id, Number(req.body?.version), WHO); ok(res); });
admin.post('/tools/:id/pause', body('4kb'), (req, res) => { tools.pause(req.params.id, req.body?.paused === true, WHO); ok(res); });
admin.delete('/tools/:id', (req, res) => { tools.removeTool(req.params.id, WHO); ok(res); });

const BACKUPS = path.join(settings.dataDir, 'backups');
export function backUp() {
  fs.mkdirSync(BACKUPS, { recursive: true });
  const name = `eld-${new Date().toISOString().slice(0, 19).replace(/[:T]/g, '-')}.db`;
  if (!fs.existsSync(path.join(BACKUPS, name))) db.prepare('VACUUM INTO ?').run(path.join(BACKUPS, name));
  const old = fs.readdirSync(BACKUPS).filter((file) => /^eld-[\d-]+\.db$/.test(file)).sort().reverse().slice(14);
  for (const file of old) fs.rmSync(path.join(BACKUPS, file));
  return name;
}
const backups = () => (fs.existsSync(BACKUPS) ? fs.readdirSync(BACKUPS).filter((name) => /^eld-[\d-]+\.db$/.test(name)).sort().reverse().map((name) => {
  const { size, mtimeMs } = fs.statSync(path.join(BACKUPS, name));
  return { name, size, at: mtimeMs };
}) : []);

admin.get('/server', (req, res) => ok(res, {
  startedAt, dbSize: ['', '-wal'].reduce((sum, end) => sum + (fs.existsSync(DB_FILE + end) ? fs.statSync(DB_FILE + end).size : 0), 0), backups: backups(), builds: all('SELECT * FROM list_builds ORDER BY at DESC LIMIT 20'), list: meta('list'), build: portal.progress,
  autoCheck: checks.autoCheck(), listEvery: portal.listEvery(), office: office.officeState(), sessions: auth.listSessions(req.admin), signIns: signIns().map((s) => ({ ...s, test: portal.loginTests()[s.email] || null })), portalAccount: meta('portalAccount'),
  accessKey: Boolean(settings.accessKey), https: Boolean(settings.tlsCert), node: process.version,
}));
admin.put('/office', body('16kb'), async (req, res) => ok(res, await office.connectOffice(req.body || {}, WHO)));
admin.delete('/office', (req, res) => { office.disconnectOffice(WHO); ok(res); });
admin.post('/office/sync', async (req, res) => ok(res, await office.syncOffice()));
admin.delete('/office/skipped', async (req, res) => { office.forgetSkipped(WHO); ok(res, office.officeState().connected ? await office.syncOffice() : {}); });
admin.get('/log', (req, res) => ok(res, { log: recentLog({ before: Number(req.query.before) || null, search: String(req.query.search || '') }) }));
admin.post('/log/:id/undo', (req, res) => { const topic = undo(id(req), WHO); copy.bumpConfig(); tell(topic); ok(res); });
admin.post('/list', (req, res) => {
  if (!portal.hasSignIn()) throw new Oops(409, 'Nobody is signed in to Rtelogs. Someone on the team has to open Rtelogs with the extension once.');
  portal.buildList();
  ok(res);
});
admin.put('/portal-account', body('4kb'), (req, res) => {
  const email = req.body?.email || null;
  need(email === null || portal.session(email), 'This person has not signed in to Rtelogs yet.');
  setMeta('portalAccount', email);
  note(WHO, 'Changed', 'whose Rtelogs login the server uses', email || 'the newest login');
  ok(res);
});
admin.post('/login-test', body('4kb'), async (req, res) => ok(res, { test: await portal.testLogin(String(req.body?.email || '')) }));
admin.put('/list-every', body('4kb'), (req, res) => { portal.setListEvery(req.body?.minutes, WHO); ok(res); });
admin.put('/auto-check', body('4kb'), (req, res) => { checks.setAutoCheck(req.body || {}, WHO); ok(res); });
admin.post('/backups', (req, res) => { const name = backUp(); note(WHO, 'Made a backup', name); ok(res, { name }); });
admin.post('/restore', async (req, res) => ok(res, await restore(req, { go: req.query.go === '1', who: WHO, backUp })));
admin.get('/backups/:name', (req, res) => {
  const found = backups().find((b) => b.name === req.params.name);
  if (!found) throw new Oops(404, 'That backup is gone.');
  res.download(path.join(BACKUPS, found.name));
});
admin.post('/password', body('4kb'), async (req, res) => { await auth.changePassword(req, res); note(WHO, 'Changed', 'the admin password'); ok(res); });
admin.delete('/sessions/:id', (req, res) => { need(auth.endSession(req.params.id), 'That browser is already signed out.', 404); note(WHO, 'Signed out', 'another browser'); ok(res); });

app.use('/api/admin', admin);

// The command-line script and older tooling publish here.
app.put(['/api/tools/:id', '/api/tools/:id/source'], auth.requireAdmin, body('8mb'), async (req, res) => {
  const now = tools.liveTool(req.params.id);
  const given = req.body?.tool || req.body?.meta || req.body || {};
  if (!now && !given.files && !req.body?.files) throw new Oops(404, 'Tool not found.');
  const row = now && tools.versionOf(req.params.id, get('SELECT version FROM tools WHERE id = ?', req.params.id).version);
  const { files, message, base, ...info } = given;
  await publishOne({ ...row?.meta, ...info, id: req.params.id, files: req.body?.files || files || row?.files }, req);
  ok(res, { ...tools.toolsState(), tool: tools.liveTool(req.params.id) });
});

// ---- The admin page itself -------------------------------------------------------------------------

app.use('/api', () => { throw new Oops(404, 'There is nothing at this address.'); });
app.use('/tool-files', () => { throw new Oops(404, 'File not found.'); });
const PUBLIC = path.join(ROOT, 'public');
app.use((req, res, next) => {
  res.set('content-security-policy', "default-src 'none'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; connect-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'");
  if (settings.tlsCert) res.set('strict-transport-security', 'max-age=15552000');
  next();
});
app.get(/^\/ui(\/.*)?$/, (req, res) => res.redirect('/')); // where the old admin was
app.use(express.static(PUBLIC, { index: false, cacheControl: false }));
app.get(/^\/[^.]*$/, (req, res) => res.sendFile(path.join(PUBLIC, 'index.html')));
app.use((req, res) => res.status(404).type('text').send('Not found'));

app.use((err, req, res, next) => {
  if (res.headersSent) return next(err);
  const known = err instanceof Oops;
  const status = known ? err.status : err.status >= 400 && err.status < 500 ? err.status : 500;
  if (status === 500) console.error(`[${new Date().toISOString()}] ${req.method} ${req.path}`, err);
  const message = known ? err.message : err.type === 'entity.too.large' ? 'That is too large.' : err.type === 'entity.parse.failed' ? 'The request is not valid JSON.' : status === 500 ? 'Something went wrong on the server. The details are in its log.' : 'Bad request.';
  if (known && err.extra.retryAfter) res.set('retry-after', String(err.extra.retryAfter));
  res.status(status).json({ ok: false, error: message, ...(known ? err.extra : {}) });
});
