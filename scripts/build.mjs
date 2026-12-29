// Builds the admin app from web/ into public/.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import esbuild from 'esbuild';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const out = path.join(root, 'public');
fs.rmSync(out, { recursive: true, force: true });
fs.mkdirSync(out);
for (const name of ['index.html', 'favicon.svg']) fs.copyFileSync(path.join(root, 'web', name), path.join(out, name));
await esbuild.build({
  entryPoints: { app: path.join(root, 'web', 'app.js'), ticker: path.join(root, 'web', 'ticker.js') }, outdir: out, bundle: true, splitting: true, format: 'esm', target: ['chrome120'], minify: true, legalComments: 'none', logLevel: 'warning',
});
