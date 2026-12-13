'use strict';

// Single source of truth for the on-disk data directory.
//
// Every store used to repeat `process.env.ELD_DATA_DIR || path.join(__dirname,
// 'data')`. Since the stores now live in src/core/, the fallback has to walk up
// two levels, and keeping that in one place means a future move cannot silently
// point a store at a fresh, empty directory.

const path = require('path');

const DATA_DIR = process.env.ELD_DATA_DIR || path.join(__dirname, '..', '..', 'data');

module.exports = { DATA_DIR };
