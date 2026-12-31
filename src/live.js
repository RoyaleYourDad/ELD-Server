// Tells open admin pages what just happened, over server-sent events.
const pages = new Set();
const build = Date.now(); // pages opened before a restart reload to get the new version

export function subscribe(req, res, stillSignedIn) {
  res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-store', 'x-accel-buffering': 'no' });
  res.write(`retry: 3000\n\ndata: ${JSON.stringify({ topic: 'hello', build })}\n\n`);
  pages.add(res);
  const leave = () => {
    clearInterval(beat);
    pages.delete(res);
  };
  const beat = setInterval(() => {
    if (stillSignedIn()) return res.write(': \n\n');
    leave();
    return res.end(); // the page then asks for the password
  }, 25000);
  req.on('close', leave);
}

// topic: which data changed (board, fleet, team, copy, tools, server).
export function tell(topic, data = {}) {
  const message = `data: ${JSON.stringify({ topic, ...data })}\n\n`;
  for (const page of pages) page.write(message);
}

export function closeAll() {
  for (const page of pages) page.end();
}
