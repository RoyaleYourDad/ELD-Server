'use strict';

// Small in-memory log of data-file corruption recoveries. Exposed through
// GET /api/health as `recoveries` so the console can show an amber banner.
const MAX_NOTES = 10;
const notes = [];

function record({ file, reason } = {}) {
  notes.push({
    file: file ? String(file) : null,
    reason: String(reason || 'unreadable'),
    at: new Date().toISOString(),
  });
  while (notes.length > MAX_NOTES) notes.shift();
}

function list() {
  return notes.slice();
}

module.exports = { record, list, MAX_NOTES };
