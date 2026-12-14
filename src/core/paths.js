'use strict';


const path = require('path');

const DATA_DIR = process.env.ELD_DATA_DIR || path.join(__dirname, '..', '..', 'data');

module.exports = { DATA_DIR };
