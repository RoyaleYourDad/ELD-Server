// The admin password and signed-in browsers.
import crypto from 'node:crypto';
import { promisify } from 'node:util';
import { all, get, meta, run, setMeta } from './db.js';
import { Oops, need } from './errors.js';
import { settings } from './settings.js';

const pbkdf2 = promisify(crypto.pbkdf2);
const ITERATIONS = 250000;
const MAX_AGE_MS = 4 * 36e5; // counted from signing in, also while someone is working
const COOKIE = 'admin_token';
const TRIES = 5;
const LOCK_MS = 30000;

const sha = (value) => crypto.createHash('sha256').update(String(value)).digest('hex');
export const sameText = (a, b) => typeof a === 'string' && typeof b === 'string' && a !== ''
  && crypto.timingSafeEqual(Buffer.from(sha(a)), Buffer.from(sha(b)));

export const hasPassword = () => Boolean(meta('password'));

async function matches(password) {
  const saved = meta('password');
  if (!saved || typeof password !== 'string') return false;
  const hash = await pbkdf2(password, Buffer.from(saved.salt, 'hex'), saved.iterations, 32, 'sha256');
  return crypto.timingSafeEqual(hash, Buffer.from(saved.hash, 'hex'));
}

async function savePassword(password) {
  need(typeof password === 'string' && password.length >= 12, 'Use at least 12 characters.');
  need(password.length <= 200, 'That password is too long.');
  const salt = crypto.randomBytes(16);
  const hash = await pbkdf2(password, salt, ITERATIONS, 32, 'sha256');
  setMeta('password', { salt: salt.toString('hex'), hash: hash.toString('hex'), iterations: ITERATIONS });
}

const cookieOf = (req) => /(?:^|;\s*)admin_token=([0-9a-f]{64})/.exec(req.headers.cookie || '')?.[1];
const tokenOf = (req) => cookieOf(req) || req.get('x-admin-token') || '';

// Only the browser and the system, not other programs that add their name to it.
const browserOf = (agent = '') => (agent.match(/\([^)]*\)|\b(?:Mozilla|Chrome|Edg|OPR|Firefox|Safari)\/[\d.]+/g) || []).join(' ').slice(0, 300);

function openSession(req, res) {
  const token = crypto.randomBytes(32).toString('hex');
  const now = Date.now();
  run('INSERT INTO admin_sessions VALUES (?, ?, ?, ?, ?)', sha(token), now, now, req.ip || '', browserOf(req.get('user-agent')));
  const secure = req.secure || settings.tlsCert ? '; Secure' : '';
  res.setHeader('set-cookie', `${COOKIE}=${token}; Path=/; HttpOnly; SameSite=Strict; Max-Age=${MAX_AGE_MS / 1000}${secure}`);
  return token;
}

export function sessionOf(req) {
  const token = tokenOf(req);
  if (!token) return null;
  const row = get('SELECT * FROM admin_sessions WHERE id = ?', sha(token));
  const now = Date.now();
  if (!row || now - row.created_at >= MAX_AGE_MS) return null;
  if (now - row.seen_at > 60000) run('UPDATE admin_sessions SET seen_at = ?, ip = ? WHERE id = ?', now, req.ip || '', row.id);
  return row;
}

// For connections that stay open: is this sign-in still good?
export const stillSignedIn = ({ id }) => Boolean(get('SELECT 1 FROM admin_sessions WHERE id = ? AND created_at > ?', id, Date.now() - MAX_AGE_MS));

export function requireAdmin(req, res, next) {
  req.admin = sessionOf(req);
  if (!req.admin) throw new Oops(401, 'Sign in first.', { code: 'signin' });
  // A cookie alone is not enough for a change: it must come from our own page.
  if (!['GET', 'HEAD'].includes(req.method) && cookieOf(req) && !req.get('x-admin-token') && req.get('x-eld-admin') !== '1') {
    throw new Oops(403, 'This request did not come from the admin page.');
  }
  next();
}

const failures = new Map(); // ip -> { count, until }
export async function signIn(req, res) {
  const mine = failures.get(req.ip) || { count: 0, until: 0 };
  const wait = Math.ceil((mine.until - Date.now()) / 1000);
  if (wait > 0) throw new Oops(429, `Too many tries. Wait ${wait} seconds.`, { retryAfter: wait });
  if (!(await matches(req.body?.password))) {
    mine.count += 1;
    if (mine.count >= TRIES) Object.assign(mine, { count: 0, until: Date.now() + LOCK_MS });
    if (failures.size > 5000) failures.clear();
    failures.set(req.ip, mine);
    throw new Oops(401, 'Wrong password.');
  }
  failures.delete(req.ip);
  run('DELETE FROM admin_sessions WHERE created_at <= ?', Date.now() - MAX_AGE_MS);
  return openSession(req, res);
}

let settingUp = false;
export async function setUp(req, res) {
  if (hasPassword() || settingUp) throw new Oops(409, 'A password is already set. Sign in with it.');
  settingUp = true;
  try {
    await savePassword(req.body?.password);
  } finally {
    settingUp = false;
  }
  return openSession(req, res);
}

export async function changePassword(req, res) {
  if (!(await matches(req.body?.current))) throw new Oops(403, 'The current password is wrong.');
  await savePassword(req.body?.next);
  run('DELETE FROM admin_sessions'); // signs out every browser, then this one back in
  return openSession(req, res);
}

export function signOut(req, res) {
  run('DELETE FROM admin_sessions WHERE id = ?', sha(tokenOf(req)));
  res.setHeader('set-cookie', `${COOKIE}=; Path=/; HttpOnly; SameSite=Strict; Max-Age=0`);
}

export const listSessions = (current) => all('SELECT * FROM admin_sessions WHERE created_at > ? ORDER BY seen_at DESC', Date.now() - MAX_AGE_MS)
  .map((row) => ({ id: row.id.slice(0, 16), createdAt: row.created_at, seenAt: row.seen_at, ip: row.ip, agent: row.agent, current: row.id === current.id }));
export const endSession = (id) => run('DELETE FROM admin_sessions WHERE substr(id, 1, 16) = ?', id).changes > 0;
