'use strict';

const crypto = require('crypto');

// Optional shared key (ELD_ACCESS_KEY). When set, every API and tool-file
// request needs it in x-access-key, unless the caller is a signed-in admin.
const MIN_KEY_LENGTH = 16;

function configuredKey() {
  return String(process.env.ELD_ACCESS_KEY || '').trim();
}

function configError() {
  const key = configuredKey();
  return key && key.length < MIN_KEY_LENGTH
    ? `ELD_ACCESS_KEY must be at least ${MIN_KEY_LENGTH} characters.`
    : null;
}

function hasValidKey(req) {
  const expected = configuredKey();
  const supplied = req.get('x-access-key');
  if (!expected || typeof supplied !== 'string' || !supplied) return false;
  const digest = (value) => crypto.createHash('sha256').update(value).digest();
  return crypto.timingSafeEqual(digest(supplied), digest(expected));
}

// Express matches routes case-insensitively, so compare in lower case.
function needsKey(pathname) {
  const p = String(pathname || '').toLowerCase();
  if (p === '/api/health' || p.startsWith('/api/admin/')) return false;
  return p === '/api' || p.startsWith('/api/') || p === '/tool-files' || p.startsWith('/tool-files/');
}

function requireAccessKey(isAdminAuthed) {
  return (req, res, next) => {
    if (!configuredKey() || !needsKey(req.path)) return next();
    if (hasValidKey(req) || isAdminAuthed(req)) return next();
    return res.status(401).json({ ok: false, code: 'access-key', error: 'Access key required.' });
  };
}

module.exports = { configError, hasValidKey, requireAccessKey };
