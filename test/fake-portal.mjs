// A stand-in for Rtelogs with invented companies, drivers and logs.
import http from 'node:http';
import { sampleLog } from '../src/sample-log.js';

export const GOOD = 'good-token-0123456789';
export const state = { expired: new Set(), break: false, calls: [], logs: null };
const COMPANIES = Array.from({ length: 5 }, (_, i) => ({ uid: `c${i}`, name: `Test Company ${i}`, usdot: `10000${i}`, publicId: `${i}`, tz: { value: 'America/Chicago' }, activeTrucks: i + 1 }));

export function startPortal(port) {
  const server = http.createServer((req, res) => {
    const send = (code, body) => res.writeHead(code, { 'content-type': 'application/json' }).end(JSON.stringify(body));
    const token = req.headers.authorization || '';
    state.calls.push(req.url);
    if (!token.startsWith('good-token') || state.expired.has(token)) return send(401, {});
    if (state.break) return send(500, {});
    if (req.url.includes('getcompanies')) return send(200, { companies: COMPANIES });
    if (req.url.includes('logslist')) {
      const c = req.headers.companyuid;
      return send(200, { total: 3, data: [0, 1, 2].map((n) => ({ driver: { uid: `${c}-d${n}`, first_name: `First${n}`, second_name: `Last-${c}`, username: `${c}.${n}`, publicId: `${c}${n}` } })) });
    }
    if (req.url.includes('active-request')) return send(200, state.logs ? state.logs(req.url) : sampleLog());
    return send(404, {});
  });
  return new Promise((resolve) => server.listen(port, '127.0.0.1', () => resolve(server)));
}
