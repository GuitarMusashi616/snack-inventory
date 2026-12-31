// A thin web server over src/core: static files, a JSON API and live updates. Run it with `node src/server.js`.
import { readFile } from 'node:fs/promises';
import http from 'node:http';
import { isIP } from 'node:net';
import { extname, join, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { PALETTE, StoreError, openStore } from './core/index.js';

const PUBLIC = fileURLToPath(new URL('../public', import.meta.url));
const NEEDS_REV = new Set(['cook', 'eat', 'useServings', 'throwOut', 'cancelBatches']);
const STATUS = { stale: 409, not_found: 404, invalid: 400 };
const MAX_BODY = 1_000_000;
const TYPES = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8',
  '.json': 'application/json', '.webmanifest': 'application/manifest+json', '.svg': 'image/svg+xml', '.png': 'image/png',
  '.ico': 'image/x-icon', '.woff2': 'font/woff2', '.txt': 'text/plain; charset=utf-8',
};

class HttpError extends Error {
  constructor(status, code, message) {
    super(message);
    Object.assign(this, { status, code });
  }
}

/** Only names used at home. Anything else could be a website pointing its own domain at this computer. */
function isHomeHost(header = '') {
  const [, name] = /^(\[[^\]]+\]|[^:]+)(?::\d+)?$/.exec(header) ?? [];
  if (!name) return false;
  if (name.startsWith('[')) return isIP(name.slice(1, -1)) === 6;
  return isIP(name) === 4 || /^[a-z0-9_-]+(\.local)?$/i.test(name);
}

function isSameOrigin(req) {
  const { origin, host } = req.headers;
  if (req.headers['sec-fetch-site'] === 'cross-site') return false;
  return origin === undefined || URL.parse(origin)?.host === host.toLowerCase().replace(/:80$/, '');
}

async function readJson(req) {
  if ((req.headers['content-type'] ?? '').split(';')[0].trim().toLowerCase() !== 'application/json') {
    throw new HttpError(415, 'invalid', 'Send the request as application/json.');
  }
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > MAX_BODY) throw new HttpError(413, 'invalid', 'That request is too large.');
    chunks.push(chunk);
  }
  let body;
  try { body = JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}'); } catch { /* reported below */ }
  if (typeof body !== 'object' || body === null || Array.isArray(body)) throw new HttpError(400, 'invalid', 'The request body must be a JSON object: { args, rev }.');
  return body;
}

export function createServer({ store, publicDir = PUBLIC, pollMs = 1000 }) {
  const listeners = new Set();
  let lastRev;
  let timer;

  const send = (res, status, body) => {
    res.writeHead(status, { 'content-type': 'application/json', 'cache-control': 'no-store' });
    res.end(JSON.stringify(body));
  };

  /** Tells every open page when the version moves, whichever process moved it. */
  function announce() {
    let rev;
    try { rev = store.rev(); } catch (error) { console.error('Could not check for changes:', error.message); return; }
    if (rev === lastRev) return;
    lastRev = rev;
    for (const res of listeners) res.write(`data: ${JSON.stringify({ rev })}\n\n`);
  }

  function listen(req, res) {
    res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-store', 'x-accel-buffering': 'no' });
    announce();
    res.write(`retry: 2000\ndata: ${JSON.stringify({ rev: lastRev })}\n\n`);
    listeners.add(res);
    timer ??= setInterval(announce, pollMs);
    const beat = setInterval(() => res.write(': still here\n\n'), 20_000);
    res.on('error', () => {});
    res.on('close', () => {
      clearInterval(beat);
      listeners.delete(res);
      if (!listeners.size) { clearInterval(timer); timer = undefined; }
    });
  }

  async function sendFile(res, pathname) {
    const missing = new HttpError(404, 'not_found', 'There is nothing here.');
    let path;
    try { path = decodeURIComponent(pathname); } catch { throw missing; }
    if (path.endsWith('/')) path += 'index.html';
    const file = join(publicDir, path);
    if (!file.startsWith(publicDir + sep) || /[\0\\]|\/\./.test(path)) throw missing;
    let data;
    try { data = await readFile(file); } catch { throw missing; }
    res.writeHead(200, { 'content-type': TYPES[extname(file).toLowerCase()] ?? 'application/octet-stream', 'cache-control': 'no-cache' });
    res.end(data);
  }

  async function handle(req, res) {
    res.setHeader('x-content-type-options', 'nosniff');
    res.setHeader('x-frame-options', 'DENY');
    if (!isHomeHost(req.headers.host)) throw new HttpError(403, 'invalid', 'Open this app by its IP address, localhost or a .local name.');
    const pathname = req.url.split('?')[0];

    if (req.method === 'POST') {
      if (!isSameOrigin(req)) throw new HttpError(403, 'invalid', "Another website can't make changes here.");
      const [, mode, name] = /^\/api\/(preview|act)\/(\w+)$/.exec(pathname) ?? [];
      if (!mode) throw new HttpError(404, 'not_found', 'There is nothing here.');
      const { args = {}, rev } = await readJson(req);
      if (mode === 'preview') return send(res, 200, store.preview(name, args, { rev }));
      if (NEEDS_REV.has(name) && !Number.isInteger(rev)) throw new HttpError(400, 'invalid', `rev is required for ${name}. Send the one from the latest state.`);
      const result = store.act(name, args, { who: 'you', rev });
      send(res, 200, result);
      return announce();
    }
    if (req.method !== 'GET' && req.method !== 'HEAD') throw new HttpError(405, 'invalid', 'Only GET and POST work here.');
    if (pathname === '/api/state') return send(res, 200, store.state());
    if (pathname === '/api/palette') return send(res, 200, PALETTE);
    if (pathname === '/api/health') return send(res, 200, { ok: true, app: 'snack-inventory' });
    if (pathname === '/api/events' && req.method === 'GET') return listen(req, res);
    if (pathname.startsWith('/api/')) throw new HttpError(404, 'not_found', 'There is nothing here.');
    return sendFile(res, pathname);
  }

  const server = http.createServer((req, res) => {
    handle(req, res).catch(error => {
      if (res.headersSent) { res.destroy(); return; }
      const known = error instanceof StoreError || error instanceof HttpError;
      if (!known) console.error(error);
      const status = error.status ?? (known ? STATUS[error.code] : 500);
      const body = { error: known ? { code: error.code, message: error.message } : { code: 'server', message: 'Something went wrong. Nothing was changed.' } };
      if (!req.complete) res.setHeader('connection', 'close');
      try { if (error.code === 'stale') body.state = store.state(); } catch (failure) { console.error(failure); }
      send(res, status, body);
    });
  });
  server.on('close', () => clearInterval(timer));
  return server;
}

if (import.meta.main) {
  const port = Number(process.env.PORT || 4748);
  const host = process.env.HOST || '0.0.0.0';
  const store = openStore();
  const server = createServer({ store });
  server.on('error', error => {
    console.error(error.code === 'EADDRINUSE' ? `Port ${port} is already in use. Is the app already running?` : error.message);
    store.close();
    process.exit(1);
  });
  server.listen(port, host, () => console.log(`Snack inventory is running at http://localhost:${server.address().port}`));
  for (const signal of ['SIGINT', 'SIGTERM']) {
    process.once(signal, () => {
      server.close(() => { store.close(); process.exit(0); });
      server.closeAllConnections();
    });
  }
}
