import fs from 'node:fs';
import http from 'node:http';
import https from 'node:https';
import { settings } from './src/settings.js';
import { fillDatabase } from './src/convert.js';
import { meta, setMeta } from './src/db.js';
import { app, backUp } from './src/app.js';
import { hasPassword } from './src/auth.js';
import { dropOldWork, startDailyCheck } from './src/checks.js';
import { closeAll } from './src/live.js';
import { dropOldMarks } from './src/marks.js';
import { startOfficeSchedule } from './src/office.js';
import { startListSchedule } from './src/portal.js';

const filled = fillDatabase();
if (filled) console.log(`${filled.converted ? 'Converted the old server data' : 'New database'}: ${filled.people} people, ${filled.drivers} drivers, ${filled.tools} tools, ${filled.templates} templates.`);

const server = settings.tlsCert && settings.tlsKey
  ? https.createServer({ cert: fs.readFileSync(settings.tlsCert), key: fs.readFileSync(settings.tlsKey) }, app)
  : http.createServer(app);

// "::" answers on IPv4 and IPv6. Machines without IPv6 use HOST.
server.once('error', (err) => {
  if (!['EAFNOSUPPORT', 'EADDRNOTAVAIL', 'EINVAL'].includes(err.code)) {
    console.error(err.code === 'EADDRINUSE' ? `Port ${settings.port} is already in use.` : err);
    process.exit(1);
  }
  server.listen(settings.port, settings.host);
});
server.listen(settings.port, settings.host === '0.0.0.0' ? '::' : settings.host);
server.requestTimeout = 30 * 60000; // a large backup on a slow connection
server.on('listening', () => {
  console.log(`ELD Tools server: ${settings.tlsCert ? 'https' : 'http'}://localhost:${settings.port}`);
  if (!hasPassword()) console.log('Open it in a browser and choose the admin password.');
});

function daily() {
  dropOldMarks();
  dropOldWork();
  if (Date.now() - meta('backedUpAt', 0) < 20 * 36e5) return;
  try {
    backUp();
    setMeta('backedUpAt', Date.now());
  } catch (err) {
    console.error('The daily backup failed:', err.message);
  }
}
daily();
setInterval(daily, 36e5).unref();
startListSchedule();
startDailyCheck();
startOfficeSchedule();

function stop() {
  closeAll();
  server.close(() => process.exit(0));
  server.closeIdleConnections();
  setTimeout(() => process.exit(0), 3000).unref();
}
process.on('SIGINT', stop);
process.on('SIGTERM', stop);
