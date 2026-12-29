// Copy Info: templates, the buttons that use them, and formats.
import crypto from 'node:crypto';
import { all, get, meta, run, setMeta } from './db.js';
import { Oops, need } from './errors.js';
import { undoable } from './log.js';
import { tell } from './live.js';

export const DEFAULTS = {
  main: null,
  engine: { fallbackText: 'N/A', includeTimezone: true, includeWarnings: false, dateFormat: 'medium', timeFormat: 'medium', durationFormat: 'h+m', coordinateFormat: 'd5' },
  timezone: { mode: 'coordinate', defaultTimeZone: 'America/New_York', coordinateLookupEnabled: true, fallbackTimeZone: 'UTC' },
};
const copy = () => meta('copy', DEFAULTS);

// The extensions ask with an ETag, so every change needs a new revision.
export function bumpConfig() {
  setMeta('config', { revision: (meta('config')?.revision || 0) + 1, at: Date.now() });
}

function save(who, what, target, table, work) {
  const result = undoable(table, who, what, target, work);
  bumpConfig();
  tell('copy');
  return result;
}

export function copySettings() {
  return {
    ...copy(),
    templates: all('SELECT id, name, description, body, enabled FROM templates ORDER BY position, name').map((t) => ({ ...t, enabled: t.enabled === 1 })),
    buttons: all('SELECT id, label, action, template_id AS templateId, selector, enabled FROM buttons ORDER BY position').map((b) => ({ ...b, enabled: b.enabled === 1 })),
  };
}

const nextPosition = (table) => get(`SELECT COALESCE(MAX(position), 0) + 1 AS n FROM ${table}`).n;
const newId = () => crypto.randomBytes(5).toString('hex');

function cleanTemplate(input) {
  const name = String(input.name ?? '').trim().slice(0, 200);
  const body = String(input.body ?? '');
  need(name, 'Give the message a name.');
  need(body.trim(), 'The message is empty.');
  need(body.length <= 200000, 'The message is too long.');
  return { name, body, description: String(input.description ?? '').trim().slice(0, 1000), enabled: input.enabled === false ? 0 : 1 };
}

// New templates get a button, because without one nobody can use them.
export function addTemplate(input, who) {
  const t = cleanTemplate(input);
  const id = newId();
  save(who, 'Added copy message', t.name, 'templates', () => run('INSERT INTO templates VALUES (?, ?, ?, ?, ?, ?)', id, t.name, t.description, t.body, t.enabled, nextPosition('templates')));
  if (input.button !== false) addButton({ label: t.name, templateId: id }, who);
  return id;
}

export function changeTemplate(id, input, who) {
  const now = get('SELECT * FROM templates WHERE id = ?', id);
  if (!now) throw new Oops(404, 'This message was removed.');
  if (input.baseBody !== undefined && input.baseBody !== now.body) throw new Oops(409, 'Someone else changed this message. Copy your text, then reload.');
  const t = cleanTemplate({ ...now, enabled: now.enabled === 1, ...input });
  save(who, 'Changed copy message', t.name, 'templates', () => run('UPDATE templates SET name = ?, description = ?, body = ?, enabled = ? WHERE id = ?', t.name, t.description, t.body, t.enabled, id));
}

export function removeTemplate(id, who) {
  const now = get('SELECT * FROM templates WHERE id = ?', id);
  if (!now) throw new Oops(404, 'This message was already removed.');
  const uses = all('SELECT label FROM buttons WHERE template_id = ?', id).map((b) => b.label);
  need(!uses.length, `Remove the button that uses it first: ${uses.join(', ')}.`, 409);
  save(who, 'Removed copy message', now.name, 'templates', () => {
    run('DELETE FROM templates WHERE id = ?', id);
    if (copy().main === id) setMeta('copy', { ...copy(), main: null });
  });
}

function cleanButton(input) {
  const label = String(input.label ?? '').trim().slice(0, 200);
  need(label, 'Give the button a name.');
  const selector = String(input.selector ?? '').trim().slice(0, 500);
  if (input.templateId) {
    need(get('SELECT 1 FROM templates WHERE id = ?', input.templateId), 'Pick a message for the button.');
    return { label, action: 'template-export', templateId: input.templateId, selector: null, enabled: input.enabled === false ? 0 : 1 };
  }
  need(selector, 'Pick what the button copies.');
  return { label, action: 'dom-copy', templateId: null, selector, enabled: input.enabled === false ? 0 : 1 };
}

export function addButton(input, who) {
  const b = cleanButton(input);
  const id = newId();
  save(who, 'Added to the Copy menu', b.label, 'buttons', () => run('INSERT INTO buttons VALUES (?, ?, ?, ?, ?, ?, ?)', id, b.label, b.action, b.templateId, b.selector, b.enabled, nextPosition('buttons')));
  return id;
}

export function changeButton(id, input, who) {
  const now = get('SELECT * FROM buttons WHERE id = ?', id);
  if (!now) throw new Oops(404, 'This button was removed.');
  const b = cleanButton({ label: now.label, templateId: now.template_id, selector: now.selector, enabled: now.enabled === 1, ...input });
  save(who, 'Changed in the Copy menu', b.label, 'buttons', () => run('UPDATE buttons SET label = ?, action = ?, template_id = ?, selector = ?, enabled = ? WHERE id = ?', b.label, b.action, b.templateId, b.selector, b.enabled, id));
}

export function removeButton(id, who) {
  const now = get('SELECT * FROM buttons WHERE id = ?', id);
  if (!now) throw new Oops(404, 'This button was already removed.');
  save(who, 'Removed from the Copy menu', now.label, 'buttons', () => run('DELETE FROM buttons WHERE id = ?', id));
}

export function orderButtons(ids, who) {
  need(Array.isArray(ids) && ids.length === get('SELECT COUNT(*) AS n FROM buttons').n, 'The buttons changed. Reload and try again.', 409);
  save(who, 'Reordered', 'the copy messages', 'buttons', () => ids.forEach((id, i) => run('UPDATE buttons SET position = ? WHERE id = ?', i + 1, id)));
}

export function changeFormats(input, who) {
  const now = copy();
  const pick = (from, defaults) => Object.fromEntries(Object.entries(defaults).map(([key, value]) => {
    const next = from?.[key] ?? value;
    need(typeof next === typeof value && String(next).length <= 100, `${key} has a wrong value.`);
    return [key, next];
  }));
  const main = input.main === undefined ? now.main : input.main;
  need(main === null || get('SELECT 1 FROM templates WHERE id = ?', main), 'Pick a message that exists.');
  const next = { main, engine: pick(input.engine, now.engine), timezone: pick(input.timezone, now.timezone) };
  for (const zone of [next.timezone.defaultTimeZone, next.timezone.fallbackTimeZone]) {
    try {
      new Intl.DateTimeFormat('en-US', { timeZone: zone });
    } catch {
      throw new Oops(400, `${zone} is not a time zone.`);
    }
  }
  save(who, 'Changed', input.main !== undefined && !input.engine ? 'what the Copy button does' : 'how copy messages write times', 'templates', () => setMeta('copy', next));
}

// What the extensions download. The shape is fixed: older versions read it too.
// What the extension gets: the Copy menu, and only the people passed in here.
export function configForExtensions(people = [], who = 'menu') {
  const { main, engine, timezone, templates, buttons } = copySettings();
  const { revision, at } = meta('config', { revision: 0, at: Date.now() });
  return {
    etag: `"${revision}-${at}-${who}"`,
    body: {
      ok: true, schema: 1, revision, updatedAt: new Date(at).toISOString(),
      employees: people.map((p) => ({ name: p.name, operatorId: p.operator_id, internalId: p.internal_id, email: p.email, zmsEmail: p.zms_email })),
      templates: {
        dropdownButtons: buttons.map((b, i) => ({ id: b.id, label: b.label, enabled: b.enabled, order: i + 1, actionType: b.action, domSelector: b.selector, templateId: b.templateId })),
        templates: templates.map((t) => ({ ...t, builtin: false })),
        mainCopyTemplateId: main, engine, timezone,
      },
    },
  };
}
