// Fills a new database: from the files of the old server if there are any,
// otherwise from the tools that ship with it. The old files are only read.
import fs from 'node:fs';
import path from 'node:path';
import { all, get, isNew, meta, run, setMeta, tx } from './db.js';
import { DEFAULTS } from './copy.js';
import { pulse } from './people.js';
import { saveList } from './portal.js';
import { workFromMarks } from './marks.js';
import { publish, seedTools } from './tools.js';
import { settings } from './settings.js';

const file = (...name) => path.join(settings.dataDir, ...name);
const json = (...name) => (fs.existsSync(file(...name)) ? JSON.parse(fs.readFileSync(file(...name), 'utf8')) : null);
const lines = (name) => (fs.existsSync(file(name)) ? fs.readFileSync(file(name), 'utf8').split('\n').filter(Boolean).flatMap((line) => {
  try {
    return [JSON.parse(line)];
  } catch {
    return []; // a line cut off by a power loss
  }
}) : []);
const ms = (value) => Date.parse(value) || null;
const lower = (value) => (value ? String(value).trim().toLowerCase() : null);

function convert() {
  const config = json('config.json');
  for (const e of config?.employees || []) {
    run('INSERT INTO people (name, operator_id, internal_id, email, zms_email, created_at) VALUES (?, ?, ?, ?, ?, ?)', e.name || e.email || e.operatorId, e.operatorId || null, e.internalId || null, lower(e.email), lower(e.zmsEmail), Date.now());
  }
  const old = config?.templates || {};
  (old.templates || []).forEach((t, i) => run('INSERT INTO templates VALUES (?, ?, ?, ?, ?, ?)', t.id, t.name, t.description || '', t.body, t.enabled === false ? 0 : 1, i + 1));
  const known = new Set((old.templates || []).map((t) => t.id));
  [...(old.dropdownButtons || [])].sort((a, b) => (a.order || 0) - (b.order || 0)).forEach((b, i) =>
    run('INSERT INTO buttons VALUES (?, ?, ?, ?, ?, ?, ?)', b.id, b.label, b.actionType, known.has(b.templateId) ? b.templateId : null, b.domSelector || null, b.enabled === false ? 0 : 1, i + 1));
  setMeta('copy', { main: known.has(old.mainCopyTemplateId) ? old.mainCopyTemplateId : null, engine: { ...DEFAULTS.engine, ...old.engine }, timezone: { ...DEFAULTS.timezone, ...old.timezone } });
  setMeta('config', { revision: config?.revision || 1, at: ms(config?.updatedAt) || Date.now() });

  const admin = json('admin.json');
  if (admin?.hashHex) {
    setMeta('password', { salt: admin.saltHex, hash: admin.hashHex, iterations: admin.iterations });
    if (admin.tokenHashing === 2) for (const t of admin.tokens || []) run('INSERT OR IGNORE INTO admin_sessions VALUES (?, ?, ?, ?, ?)', t.token, ms(t.createdAt) || Date.now(), ms(t.lastSeenAt) || ms(t.createdAt) || Date.now(), t.ip || '', t.userAgent || '');
  }

  const registry = json('token-registry.json');
  for (const [email, t] of Object.entries(registry?.tokens || {})) {
    const at = ms(t.updatedAt) || Date.now();
    run('INSERT INTO portal_sessions VALUES (?, ?, ?, ?, ?, ?)', lower(email), t.token, t.host || '', at, at, ms(t.staleAt));
  }
  if (registry?.preferredEmail) setMeta('portalAccount', lower(registry.preferredEmail));

  const list = json('drivers-index.json');
  if (list) {
    const index = list.index || list;
    const cut = new Set(index.truncated || []);
    saveList(index.companies.map((c) => ({ uid: c.u, name: c.n, usdot: c.d, publicId: c.p, tz: c.t, trucks: c.k, drivers: c.dr, cut: cut.has(c.u) })));
    const info = list.meta || {};
    setMeta('list', { builtAt: ms(info.builtAt) || Number(info.builtAt) || index.fetchedAt || Date.now(), revision: info.revision || 1 });
  }
  for (const b of lines('crawl-history.jsonl')) {
    const at = ms(b.startedAt || b.at || b.finishedAt);
    if (at) run('INSERT OR IGNORE INTO list_builds VALUES (?, ?, ?, ?, ?, ?, ?, NULL, ?)', at, b.durationMs || b.ms || 0, b.ok === false || b.error ? 0 : 1, b.companies || 0, b.drivers || 0, 0, b.changed ? 1 : 0, b.error ? String(b.error) : null);
  }

  if (fs.existsSync(file('location-marks'))) {
    for (const name of fs.readdirSync(file('location-marks')).filter((n) => n.endsWith('.json') && !n.startsWith('_'))) {
      const bucket = json('location-marks', name);
      if (!bucket?.key) continue;
      const zms = bucket.key.startsWith('zms:');
      const owner = lower(bucket.key.replace(/^zms:/, ''));
      run('INSERT INTO marks VALUES (?, ?, ?, ?, ?)', owner, zms ? 'zms' : 'rtelogs', bucket.revision || 0, bucket.updatedAt || new Date().toISOString(), JSON.stringify(bucket.marks || {}));
      workFromMarks(owner, zms ? 'zms' : 'rtelogs', bucket.marks || {});
    }
  }
  const WORDS = { 'config.update': 'Changed the settings', 'employees.create': 'Added a person', 'employees.update': 'Changed a person', 'employees.delete': 'Removed a person', 'tools.update': 'Changed tool', 'tools.create': 'Added tool', 'tools.delete': 'Removed tool', 'tools.import': 'Imported tools' };
  for (const a of lines('audit.jsonl')) {
    const at = ms(a.at);
    if (!at) continue;
    if (['marks.push', 'registry.handoff'].includes(a.action) && a.target && a.outcome !== 'rejected') pulse(lower(a.target).replace(/^zms:/, ''), /^zms:/i.test(a.target) ? 'zms' : 'rtelogs', 0, at);
    else if (WORDS[a.action]) run("INSERT INTO log (at, who, what, target, detail) VALUES (?, 'Admin', ?, ?, 'From the old server')", at, WORDS[a.action], String(a.target || ''));
  }

  const tools = json('tools.json');
  for (const tool of tools?.tools || []) {
    publish(tool, { who: 'Admin', message: 'From the old server', quiet: true });
    if (tool.updatedAt) run('UPDATE tools SET stamp = ? WHERE id = ?', tool.updatedAt, tool.id); // so nobody downloads them again
  }
  if (tools) setMeta('tools', { revision: tools.revision, updatedAt: tools.updatedAt });
  return Boolean(config || admin || tools);
}

function copyOldFiles() {
  const target = file('old-server-files');
  if (fs.existsSync(target)) return;
  const names = fs.readdirSync(settings.dataDir).filter((name) => name !== 'backups' && !name.startsWith('eld.db') && name !== 'old-server-files');
  if (!names.length) return;
  fs.mkdirSync(target);
  for (const name of names) fs.cpSync(file(name), path.join(target, name), { recursive: true });
}

const STARTER = `Driver: {{operator.fullName}}
Truck: {{vehicle.truckNumber}}
Status: {{current.status}} since {{current.statusSinceDateTime}}
Location: {{current.location}}`;

export function fillDatabase() {
  if (meta('importedAt')) return null;
  const fresh = isNew || !get('SELECT 1 FROM tools');
  if (fresh) copyOldFiles();
  const converted = tx(() => {
    const found = convert();
    if (!get('SELECT 1 FROM tools')) for (const tool of seedTools()) publish(tool, { who: 'Setup', message: 'Came with the server', quiet: true });
    if (!found) {
      run("INSERT INTO templates VALUES ('driver-info', 'Driver info', '', ?, 1, 1)", STARTER);
      run("INSERT INTO buttons VALUES ('driver-info', 'Driver info', 'template-export', 'driver-info', NULL, 1, 1)");
      setMeta('copy', { ...DEFAULTS, main: 'driver-info' });
    }
    setMeta('importedAt', Date.now());
    return found;
  });
  const n = (table) => all(`SELECT COUNT(*) AS n FROM ${table}`)[0].n;
  return { converted, people: n('people'), drivers: n('drivers'), tools: n('tools'), templates: n('templates') };
}
