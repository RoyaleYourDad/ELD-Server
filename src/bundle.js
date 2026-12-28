// Turns a tool's source files into what the extension and the server can run.
import fs from 'node:fs';
import path from 'node:path';
import esbuild from 'esbuild';
import { Oops } from './errors.js';
import { ROOT } from './settings.js';

const BRIDGE = path.join(ROOT, 'runtime', 'bridge.js');
const join = (from, to) => {
  const parts = from.split('/').slice(0, -1);
  for (const piece of to.split('/')) {
    if (piece === '..') parts.pop();
    else if (piece && piece !== '.') parts.push(piece);
  }
  return parts.join('/');
};

const fromFiles = (files) => ({
  name: 'tool-files',
  setup(build) {
    build.onResolve({ filter: /.*/ }, ({ path: request, importer }) => {
      if (!/^[./]/.test(request)) return { path: request, external: true };
      const target = join(importer.includes('/') ? importer : '', request);
      const found = [target, `${target}.js`, `${target}.mjs`, `${target}/index.js`].find((name) => Object.hasOwn(files, name));
      return { path: found || target, namespace: 'tool' };
    });
    build.onLoad({ filter: /.*/, namespace: 'tool' }, ({ path: name }) => {
      if (!Object.hasOwn(files, name)) return { errors: [{ text: `The file ${name} is missing` }] };
      const loader = { json: 'json', css: 'css', txt: 'text', toml: 'text' }[name.split('.').pop()] || 'js';
      return { contents: files[name], loader };
    });
  },
});

const cache = new Map();
async function cached(key, make) {
  if (!cache.has(key)) {
    if (cache.size > 40) cache.delete(cache.keys().next().value);
    const made = make();
    cache.set(key, made);
    made.catch(() => cache.delete(key));
  }
  return cache.get(key);
}

export async function bundle(files, contents, options = {}) {
  try {
    const { outputFiles } = await esbuild.build({
      stdin: { contents, resolveDir: '/', sourcefile: 'entry.js', loader: 'js' }, bundle: true, write: false, format: 'iife', platform: 'browser',
      target: ['chrome120'], logLevel: 'silent', plugins: [fromFiles(files)], define: { 'process.env.NODE_ENV': '"production"' }, ...options,
    });
    return outputFiles[0].text;
  } catch (err) {
    const why = (err.errors || []).map((e) => `${e.location ? `${e.location.file.replace(/^tool:/, '')} line ${e.location.line}: ` : ''}${e.text}`).join('; ') || err.message;
    throw new Oops(422, why);
  }
}

const imports = (names) => names.map((name) => `import ${JSON.stringify(`./${name}`)};`).join('\n');
export const backgroundCode = (tool) => cached(`background:${tool.id}:${tool.updatedAt}`, async () =>
  (tool.backgroundScripts.length ? bundle(tool.files, imports(tool.backgroundScripts)) : '/* no background scripts */'));

// A tool's screen as one HTML file that needs nothing from the network.
export const screenHtml = (tool) => cached(`screen:${tool.id}:${tool.updatedAt}`, async () => {
  const { files, popup } = tool;
  if (!popup) throw new Oops(404, 'This tool has no screen.');
  const attribute = (tag, name) => new RegExp(`\\b${name}\\s*=\\s*["']([^"']*)["']`, 'i').exec(tag)?.[1];
  const own = (request) => {
    const name = request && !/^([a-z][\w+.-]*:|\/\/)/i.test(request) ? join(popup, request.split(/[?#]/)[0]) : null;
    return name && Object.hasOwn(files, name) ? name : null;
  };
  const script = (code) => `<script>${code.replace(/<\/script/gi, '<\\/script')}</script>`;
  let html = files[popup].replace(/<link\b[^>]*>/gi, (tag) => {
    const name = /stylesheet/i.test(attribute(tag, 'rel') || '') && own(attribute(tag, 'href'));
    return name ? `<style>${files[name].replace(/<\/style/gi, '<\\/style')}</style>` : tag;
  });
  for (const [tag] of [...html.matchAll(/<script\b[^>]*\bsrc\s*=[^>]*>\s*<\/script\s*>/gi)]) {
    const name = own(attribute(tag, 'src'));
    if (!name) throw new Oops(422, `The screen needs a script the tool does not have: ${attribute(tag, 'src')}`);
    const code = script(attribute(tag, 'type') === 'module' ? await bundle(files, imports([name])) : files[name]);
    // Modules run after the page is read; an inlined script has to come last to do the same.
    html = attribute(tag, 'type') === 'module' && /<\/body>/i.test(html)
      ? html.replace(tag, '').replace(/<\/body>/i, () => `${code}</body>`)
      : html.replace(tag, () => code);
  }
  const head = `${script(`window.__ELD_TOOL_ID__=${JSON.stringify(tool.id)};`)}${script(fs.readFileSync(BRIDGE, 'utf8'))}`;
  return /<head[^>]*>/i.test(html) ? html.replace(/<head[^>]*>/i, (tag) => tag + head) : head + html;
});
