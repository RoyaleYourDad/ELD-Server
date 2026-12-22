'use strict';

// Full source seed for the built-in tools. The live copy is edited in the
// admin console and stored in data/tools.json.
const seed = require('../../seed/tools.json');

module.exports = Array.isArray(seed && seed.tools) ? seed.tools : [];
