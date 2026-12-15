'use strict';


const fs = require('fs');
const path = require('path');

const SERVER_ROOT = path.join(__dirname, '..', '..');
const DEFAULT_ENV_FILE = path.join(SERVER_ROOT, '.env');
const KEY_RE = /^[A-Za-z_][A-Za-z0-9_]*$/;

function decodeDoubleQuoted(body) {
  let out = '';
  for (let i = 0; i < body.length; i += 1) {
    const ch = body[i];
    if (ch !== '\\' || i + 1 >= body.length) {
      out += ch;
      continue;
    }
    const next = body[i + 1];
    i += 1;
    if (next === 'n') out += '\n';
    else if (next === 'r') out += '\r';
    else if (next === 't') out += '\t';
    else if (next === 'b') out += '\b';
    else if (next === 'f') out += '\f';
    else if (next === '"') out += '"';
    else if (next === '\\') out += '\\';
    else out += `\\${next}`;
  }
  return out;
}

function decodeSingleQuoted(body) {
  return body.replace(/\\(['\\])/g, '$1');
}

function parseEnv(source) {
  const values = Object.create(null);
  const errors = [];
  const lines = String(source == null ? '' : source)
    .replace(/^\uFEFF/, '')
    .split(/\r?\n/);

  for (let i = 0; i < lines.length; i += 1) {
    let line = lines[i].trim();
    if (!line || line.startsWith('#')) continue;
    if (line.startsWith('export ')) line = line.slice('export '.length).trim();

    const eq = line.indexOf('=');
    if (eq < 1) {
      errors.push(`line ${i + 1}: expected NAME=value`);
      continue;
    }

    const key = line.slice(0, eq).trim();
    if (!KEY_RE.test(key)) {
      errors.push(`line ${i + 1}: invalid variable name "${key}"`);
      continue;
    }

    let value = line.slice(eq + 1).trim();
    if (!value) {
      values[key] = '';
      continue;
    }

    const quote = value[0];
    if (quote === '"' || quote === "'") {
      let end = -1;
      for (let j = 1; j < value.length; j += 1) {
        const ch = value[j];
        if (ch === '\\') {
          j += 1;
          continue;
        }
        if (ch === quote) {
          end = j;
          break;
        }
      }
      if (end === -1) {
        errors.push(`line ${i + 1}: unterminated quoted value`);
        continue;
      }
      const body = value.slice(1, end);
      values[key] = quote === '"' ? decodeDoubleQuoted(body) : decodeSingleQuoted(body);
      continue;
    }

    const comment = value.search(/[ \t]#/);
    if (comment !== -1) value = value.slice(0, comment).trimEnd();
    values[key] = value;
  }

  return { values, errors };
}

function loadEnv(options = {}) {
  const explicit = Boolean(options.file || process.env.ELD_ENV_FILE);
  const file = path.resolve(options.file || process.env.ELD_ENV_FILE || DEFAULT_ENV_FILE);
  const result = { loaded: false, file, count: 0, errors: [] };

  let source;
  try {
    source = fs.readFileSync(file, 'utf8');
  } catch (err) {
    if (err.code === 'ENOENT') {
      if (explicit) console.warn(`[env] ${file} does not exist (ELD_ENV_FILE is set)`);
      return result;
    }
    result.errors.push(err.message);
    console.warn(`[env] could not read ${file}: ${err.message}`);
    return result;
  }

  const parsed = parseEnv(source);
  result.loaded = true;
  result.errors = parsed.errors;

  for (const [key, value] of Object.entries(parsed.values)) {
    if (!options.override && process.env[key] !== undefined) continue;
    process.env[key] = value;
    result.count += 1;
  }

  for (const error of parsed.errors) {
    console.warn(`[env] ${path.basename(file)} ${error}`);
  }

  return result;
}

module.exports = { DEFAULT_ENV_FILE, loadEnv, parseEnv };
