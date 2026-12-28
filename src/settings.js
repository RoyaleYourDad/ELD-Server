// Settings from .env and the environment. See .env.example.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

const envFile = process.env.ELD_ENV_FILE || path.join(ROOT, '.env');
if (fs.existsSync(envFile)) process.loadEnvFile(envFile);

const text = (name, fallback = '') => (process.env[name] || '').trim() || fallback;

export const settings = {
  port: Number(text('PORT')) || 8787,
  host: text('HOST', '0.0.0.0'),
  dataDir: path.resolve(text('ELD_DATA_DIR', path.join(ROOT, 'data'))),
  tlsCert: text('ELD_TLS_CERT'),
  tlsKey: text('ELD_TLS_KEY'),
  accessKey: text('ELD_ACCESS_KEY'),
  trustProxy: text('ELD_TRUST_PROXY'),
  handoffSecret: text('ELD_HANDOFF_SECRET'),
  handoffTrust: text('ELD_HANDOFF_TRUST') === '1',
  marksOpen: text('ELD_MARKS_OPEN') === '1',
  portalUrl: text('ELD_PORTAL_URL', 'https://front-api-aws.rtelogs.com').replace(/\/+$/, ''),
};

if (settings.accessKey && settings.accessKey.length < 16) {
  console.error('ELD_ACCESS_KEY must be at least 16 characters. Not starting.');
  process.exit(1);
}
