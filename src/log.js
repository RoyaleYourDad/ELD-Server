// The change log, and undo.
import { all, currentPc, get, meta, run, setMeta, tx } from './db.js';
import { Oops } from './errors.js';
import { tell } from './live.js';

const UNDOABLE = {
  people: ['id', 'people', 'team'],
  templates: ['id', 'copy buttons', 'copy'],
  buttons: ['id', 'copy buttons', 'copy'],
  notes: ['id', 'notes', 'fleet'],
};

// The newest change that can be undone, for the reply to the request that made it.
let lastUndo = null;
export function takeUndo() {
  const id = lastUndo;
  lastUndo = null;
  return id;
}

export function note(who, what, target = '', detail = '', undo = null) {
  const { pc = null, email = null, source = null } = currentPc();
  const { lastInsertRowid } = run('INSERT INTO log (at, who, what, target, detail, undo, pc_id, email, source) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)',
    Date.now(), who, what, target, detail, undo ? JSON.stringify(undo) : null, pc, email, source);
  if (undo) lastUndo = Number(lastInsertRowid);
  tell('server');
}

// Runs a change to one table and remembers the rows it changed.
export function undoable(table, who, what, target, work, detail = '') {
  const before = new Map(all(`SELECT * FROM ${table}`).map((row) => [row.id, row]));
  const settingsBefore = table === 'people' ? undefined : meta('copy');
  return tx(() => {
    const result = work();
    const after = new Map(all(`SELECT * FROM ${table}`).map((row) => [row.id, row]));
    const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
    const rows = [];
    for (const [id, row] of before) if (!same(row, after.get(id))) rows.push({ id, before: row, after: after.get(id) || null });
    for (const id of after.keys()) if (!before.has(id)) rows.push({ id, before: null, after: after.get(id) });
    const copyChanged = settingsBefore !== undefined && !same(settingsBefore, meta('copy'));
    if (rows.length || copyChanged) note(who, what, target, detail, { table, rows, ...(copyChanged ? { copy: { before: settingsBefore, after: meta('copy') } } : {}) });
    return result;
  });
}

export function undo(id, who) {
  const entry = get('SELECT * FROM log WHERE id = ?', id);
  if (!entry || !entry.undo) throw new Oops(404, 'This change cannot be undone.');
  if (entry.undone_at) throw new Oops(409, 'This was already undone.');
  const { table, rows, copy } = JSON.parse(entry.undo);
  const [, , topic] = UNDOABLE[table];
  try {
    undoable(table, who, 'Undid', entry.target, () => {
      for (const { id: rowId, before, after } of rows) {
        if (!before) {
          run(`DELETE FROM ${table} WHERE id = ?`, rowId);
        } else if (!after) {
          // An old note may share its ID with a newer one: it comes back under a new ID.
          const taken = table === 'notes' && get('SELECT 1 FROM notes WHERE id = ?', rowId);
          if (taken) delete before.id;
          const columns = Object.keys(before);
          run(`INSERT INTO ${table} (${columns.join(', ')}) VALUES (${columns.map(() => '?').join(', ')})`, ...Object.values(before));
        } else {
          // Only what this change touched, so later changes to the same row stay.
          const columns = Object.keys(before).filter((column) => before[column] !== after[column]);
          const { changes } = run(`UPDATE ${table} SET ${columns.map((column) => `${column} = ?`).join(', ')} WHERE id = ?`, ...columns.map((column) => before[column]), rowId);
          if (!changes) throw new Oops(409, 'It was removed since. Undo that first.');
        }
      }
      if (copy) {
        if (JSON.stringify(meta('copy')) !== JSON.stringify(copy.after)) throw new Oops(409, 'These settings changed again since. Undo the newer change first.');
        setMeta('copy', copy.before);
      }
      run('UPDATE log SET undone_at = ? WHERE id = ?', Date.now(), id);
    }, `${entry.what[0].toLowerCase()}${entry.what.slice(1)}`);
  } catch (err) {
    if (/constraint/i.test(err.message)) throw new Oops(409, 'Something newer uses the same ID or email. Change that first.');
    throw err;
  }
  return topic;
}

export function recentLog({ before = null, search = '' } = {}) {
  const like = `%${search}%`;
  return all(`SELECT id, at, who, what, target, detail, undo IS NOT NULL AS can_undo, undone_at FROM log
    WHERE (? IS NULL OR (at, id) < (SELECT at, id FROM log WHERE id = ?)) AND (? = '' OR what LIKE ? OR target LIKE ? OR who LIKE ? OR detail LIKE ?) ORDER BY at DESC, id DESC LIMIT 60`,
  before || null, before || null, search, like, like, like, like);
}
