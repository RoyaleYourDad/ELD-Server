// A pretend office site: a paged employee list behind a key.
import http from 'node:http';

export const KEY = 'office-key-for-tests-0123456789';
export const NO_RIGHTS = 'office-key-without-rights-0123';
export const office = { employees: [], cut: 0, down: false, asked: 0 };
export const startOffice = (port) => new Promise((resolve) => {
  const server = http.createServer((req, res) => {
    const send = (status, body) => res.writeHead(status, { 'content-type': 'application/json' }).end(JSON.stringify(body));
    const url = new URL(req.url, 'http://x');
    office.asked += 1;
    if (office.down) return send(500, { error: 'down' });
    const key = (req.headers.authorization || '').replace('Bearer ', '');
    if (key === NO_RIGHTS) return send(403, { error: 'no' });
    if (key !== KEY) return send(401, { error: 'Unauthorized' });
    if (req.method !== 'GET' || url.pathname !== '/api/employees') return send(404, {});
    const [page, limit] = [Number(url.searchParams.get('page')), Number(url.searchParams.get('limit'))];
    const all = office.employees;
    send(200, { items: all.slice(0, all.length - office.cut).slice((page - 1) * limit, page * limit), total: all.length, pages: Math.ceil(all.length / limit) });
  });
  server.listen(port, '127.0.0.1', () => resolve(server));
});
