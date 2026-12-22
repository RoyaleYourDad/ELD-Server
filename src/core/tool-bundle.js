'use strict';

// Bundles a tool's background scripts from the server-side tool source store
// into one classic (IIFE) script. The extension vessel runs that script inside
// its sandboxed runtime page with a chrome.* shim that proxies to the service
// worker. Nothing from the tool is ever stored in the extension package.

const esbuild = require('esbuild');
const fs = require('fs');
const path = require('path');
const toolsStore = require('./tools-store');

const BRIDGE_FILE = path.join(__dirname, '..', '..', 'public', 'tool-runtime', 'bridge.js');
const cache = new Map();
const MAX_CACHE = 40;

function normalizePath(raw) {
  const parts = [];
  for (const piece of String(raw || '').replace(/\\/g, '/').split('/')) {
    if (!piece || piece === '.') continue;
    if (piece === '..') {
      parts.pop();
      continue;
    }
    parts.push(piece);
  }
  return parts.join('/');
}

function resolveRelative(importer, request) {
  const baseDir = importer ? importer.split('/').slice(0, -1).join('/') : '';
  return normalizePath(baseDir ? `${baseDir}/${request}` : request);
}

function toolPlugin(tool) {
  const files = tool.files || {};
  return {
    name: 'eld-tool-source',
    setup(build) {
      build.onResolve({ filter: /.*/ }, (args) => {
        if (args.kind === 'entry-point') return { path: args.path, namespace: 'eldtool' };
        const request = args.path;
        if (request.startsWith('.') || request.startsWith('/')) {
          const target = resolveRelative(args.importer, request);
          const candidates = [target, `${target}.js`, `${target}.mjs`, `${target}/index.js`];
          for (const candidate of candidates) {
            if (Object.prototype.hasOwnProperty.call(files, candidate)) {
              return { path: candidate, namespace: 'eldtool' };
            }
          }
          return { path: target, namespace: 'eldtool' };
        }
        return { path: request, external: true };
      });
      build.onLoad({ filter: /.*/, namespace: 'eldtool' }, (args) => {
        const text = files[args.path];
        if (typeof text !== 'string') {
          return { errors: [{ text: `Tool file not found: ${args.path}` }] };
        }
        const ext = args.path.includes('.') ? args.path.split('.').pop().toLowerCase() : 'js';
        const loader =
          ext === 'json' ? 'json'
            : ext === 'css' ? 'css'
              : ext === 'txt' || ext === 'toml' ? 'text'
                : 'js';
        return { contents: text, loader };
      });
    },
  };
}

function sourceUrl(tool) {
  return `/api/tools/${encodeURIComponent(tool.id)}/background-bundle`;
}

function cacheKey(tool) {
  return `${tool.id}:${tool.updatedAt || ''}:${(tool.backgroundScripts || []).join(',')}`;
}

async function bundleBackgroundScripts(tool) {
  const entries = Array.isArray(tool.backgroundScripts) ? tool.backgroundScripts : [];
  if (!entries.length) return { ok: true, code: '' };
  const files = tool.files || {};
  for (const entry of entries) {
    if (typeof files[entry] !== 'string') {
      return { ok: false, error: `Background entry not found: ${entry}` };
    }
  }
  const key = cacheKey(tool);
  if (cache.has(key)) return cache.get(key);

  try {
    const result = await esbuild.build({
      stdin: {
        contents: entries.map((entry, i) => `import ${JSON.stringify(`./${entry}`)}; // entry ${i}`).join('\n'),
        resolveDir: '/',
        sourcefile: 'eld-tool-entry.js',
        loader: 'js',
      },
      bundle: true,
      write: false,
      format: 'iife',
      platform: 'browser',
      target: ['chrome110'],
      logLevel: 'silent',
      plugins: [toolPlugin(tool)],
      define: { 'process.env.NODE_ENV': '"production"' },
    });
    const out = result.outputFiles && result.outputFiles[0];
    const value = {
      ok: true,
      code: out ? out.text : '',
      bytes: out ? out.text.length : 0,
    };
    if (cache.size >= MAX_CACHE) cache.delete(cache.keys().next().value);
    cache.set(key, value);
    return value;
  } catch (err) {
    const detail = err && Array.isArray(err.errors) && err.errors.length
      ? err.errors.map((e) => `${e.location ? `${e.location.file}:${e.location.line}: ` : ''}${e.text}`).join('; ')
      : String((err && err.message) || err);
    return { ok: false, error: detail };
  }
}

async function getBundle(toolId) {
  const tool = toolsStore.find(toolId);
  if (!tool) return { ok: false, notFound: true, error: 'Tool not found.' };
  const bundled = await bundleBackgroundScripts(tool);
  return { tool, ...bundled };
}

function clearCache() {
  cache.clear();
}

// ---------------------------------------------------------------------------
// Self-contained popup page. The extension caches this HTML and writes it into
// a sandboxed extension page, so popups never load files over the network and
// work on localhost servers even with Chrome's Local Network Access checks.
// ---------------------------------------------------------------------------

function replaceAsync(text, regex, replacer) {
  const tasks = [];
  text.replace(regex, (...args) => {
    const match = args[0];
    const offset = args[args.length - 2];
    const full = args[args.length - 1];
    tasks.push({ match, offset, result: Promise.resolve(replacer(...args)).then((r) => ({ start: offset, end: offset + match.length, value: r })) });
    return match;
  });
  if (!tasks.length) return Promise.resolve(text);
  return Promise.all(tasks.map((t) => t.result)).then((parts) => {
    let out = '';
    let cursor = 0;
    for (const part of parts.sort((a, b) => a.start - b.start)) {
      out += text.slice(cursor, part.start) + part.value;
      cursor = part.end;
    }
    return out + text.slice(cursor);
  });
}

function resolvePopupAsset(baseFile, request) {
  const clean = String(request || '').split('#')[0].split('?')[0].trim();
  if (!clean) return null;
  if (/^[a-z][a-z0-9+.-]*:/i.test(clean) || clean.startsWith('//')) return null;
  if (clean.startsWith('/')) {
    const abs = clean.replace(/^\/+/, '');
    if (abs.startsWith('tool-files/')) return null;
    return normalizePath(abs);
  }
  const baseDir = baseFile.split('/').slice(0, -1).join('/');
  return normalizePath(baseDir ? `${baseDir}/${clean}` : clean);
}

function attrValue(attrs, name) {
  const re = new RegExp(`\\b${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)'|([^\\s>]+))`, 'i');
  const m = re.exec(attrs || '');
  return m ? (m[1] ?? m[2] ?? m[3] ?? '') : null;
}

function escapeScriptCode(code) {
  return String(code || '').replace(/<\/script/gi, '<\\/script');
}

function escapeStyleCode(css) {
  return String(css || '').replace(/<\/style/gi, '<\\/style');
}

async function bundlePopupModule(tool, entry) {
  try {
    const result = await esbuild.build({
      stdin: {
        contents: `import ${JSON.stringify(`./${entry}`)};`,
        resolveDir: '/',
        sourcefile: 'eld-popup-entry.js',
        loader: 'js',
      },
      bundle: true,
      write: false,
      format: 'iife',
      platform: 'browser',
      target: ['chrome110'],
      logLevel: 'silent',
      plugins: [toolPlugin(tool)],
      define: { 'process.env.NODE_ENV': '"production"' },
    });
    const out = result.outputFiles && result.outputFiles[0];
    return { ok: true, code: out ? out.text : '' };
  } catch (err) {
    const detail = err && Array.isArray(err.errors) && err.errors.length
      ? err.errors.map((e) => `${e.location ? `${e.location.file}:${e.location.line}: ` : ''}${e.text}`).join('; ')
      : String((err && err.message) || err);
    return { ok: false, error: detail };
  }
}

async function buildPopupHtml(tool) {
  const files = tool.files || {};
  const popupFile = tool.popup;
  const source = popupFile ? files[popupFile] : undefined;
  if (typeof source !== 'string') {
    return { ok: false, error: `Popup file not found: ${popupFile || '(none)'}` };
  }
  const warnings = [];

  let html = await replaceAsync(source, /<link\b[^>]*>/gi, async (tag) => {
    const rel = attrValue(tag, 'rel');
    const href = attrValue(tag, 'href');
    if (!rel || !/stylesheet/i.test(rel) || !href) return tag;
    const target = resolvePopupAsset(popupFile, href);
    if (target && typeof files[target] === 'string') {
      return `<style data-eld-href="${href.replace(/"/g, '&quot;')}">${escapeStyleCode(files[target])}</style>`;
    }
    warnings.push(`stylesheet not in tool files: ${href}`);
    return `<!-- skipped stylesheet ${href.replace(/--/g, '')} -->`;
  });

  html = await replaceAsync(html, /<script\b([^>]*)>[\s\S]*?<\/script\s*>/gi, async (tag, attrs) => {
    const src = attrValue(attrs, 'src');
    if (!src) return tag;
    const target = resolvePopupAsset(popupFile, src);
    if (!target || typeof files[target] !== 'string') {
      warnings.push(`script not in tool files: ${src}`);
      return `<!-- skipped script ${String(src).replace(/--/g, '')} -->`;
    }
    const isModule = attrValue(attrs, 'type') === 'module';
    if (isModule) {
      const bundled = await bundlePopupModule(tool, target);
      if (!bundled.ok) {
        warnings.push(`module ${src}: ${bundled.error}`);
        return `<!-- failed module ${String(src).replace(/--/g, '')} -->`;
      }
      return `<script data-eld-src="${String(src).replace(/"/g, '&quot;')}">${escapeScriptCode(bundled.code)}</script>`;
    }
    return `<script data-eld-src="${String(src).replace(/"/g, '&quot;')}">${escapeScriptCode(files[target])}</script>`;
  });

  let bridgeCode = '';
  try {
    bridgeCode = fs.readFileSync(BRIDGE_FILE, 'utf8');
  } catch {}
  const header =
    `<script>window.__ELD_TOOL_ID__=${JSON.stringify(tool.id)};</script>\n` +
    `<script>${escapeScriptCode(bridgeCode)}</script>\n`;
  if (/<head[^>]*>/i.test(html)) html = html.replace(/<head([^>]*)>/i, `<head$1>\n${header}`);
  else html = header + html;

  return { ok: true, html, warnings };
}

async function getPopupBundle(toolId) {
  const tool = toolsStore.find(toolId);
  if (!tool) return { ok: false, notFound: true, error: 'Tool not found.' };
  if (!tool.popup) return { ok: false, error: 'Tool has no popup.' };
  const key = `popup:${tool.id}:${tool.updatedAt || ''}:${tool.popup}`;
  if (cache.has(key)) return cache.get(key);
  const built = await buildPopupHtml(tool);
  const value = { tool, ...built };
  if (value.ok) {
    if (cache.size >= MAX_CACHE) cache.delete(cache.keys().next().value);
    cache.set(key, value);
  }
  return value;
}

module.exports = {
  bundleBackgroundScripts,
  getBundle,
  getPopupBundle,
  clearCache,
  sourceUrl,
};
