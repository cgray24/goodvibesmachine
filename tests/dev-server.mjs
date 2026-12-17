// A stand-in for Netlify when testing against a local Postgres: serves public/ with the same
// routes as netlify.toml and sends /api/* and /:slug/api/* to the same handler the function uses.
//   DATABASE_URL=postgres://... node tests/dev-server.mjs   (port 8888)
import http from 'node:http';
import { readFile } from 'node:fs/promises';
import { join, dirname, extname, normalize, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { handle } from '../netlify/lib/core.mjs';
import { connect } from './pgdb.mjs';

const PUBLIC = join(dirname(fileURLToPath(import.meta.url)), '..', 'public');
const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml', '.png': 'image/png', '.woff2': 'font/woff2' };
const db = await connect();

function route(path) {
  if (path === '/') return 'index.html';
  if (/^\/[^/]+\/wheel\/?$/.test(path)) return 'wheel.html';
  if (/^\/[^/.]+\/?$/.test(path)) return 'team.html';
  return path.slice(1);
}

http.createServer(async (req, res) => {
  const url = new URL(req.url, 'http://localhost');
  if (/^\/(api|[^/]+\/api)\//.test(url.pathname)) {
    const chunks = []; for await (const c of req) chunks.push(c);
    const body = ['GET', 'HEAD'].includes(req.method) ? undefined : Buffer.concat(chunks);
    const r = await handle(new Request('http://localhost' + req.url, { method: req.method, headers: req.headers, body }), { db, ip: req.socket.remoteAddress });
    res.writeHead(r.status, Object.fromEntries(r.headers)); res.end(Buffer.from(await r.arrayBuffer()));
    return;
  }
  const file = normalize(join(PUBLIC, route(url.pathname)));
  if (!file.startsWith(normalize(PUBLIC) + sep)) { res.writeHead(403); return res.end(); }
  try { const b = await readFile(file); res.writeHead(200, { 'content-type': TYPES[extname(file)] || 'application/octet-stream' }); res.end(b); }
  catch { res.writeHead(404); res.end('Not found'); }
}).listen(Number(process.env.PORT) || 8888, () => console.log('dev server on http://localhost:' + (Number(process.env.PORT) || 8888)));
