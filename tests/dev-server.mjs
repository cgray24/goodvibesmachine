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
const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml', '.png': 'image/png', '.woff2': 'font/woff2', '.jpg': 'image/jpeg', '.webp': 'image/webp' };
const db = await connect();
const PORT = Number(process.env.PORT) || 8888;
// Logos and photos are kept in memory and served from /__files/ (stands in for Supabase Storage).
const files = new Map();
const storage = {
  async upload(path, bytes, type, bucket = 'logos') { files.set(bucket + '/' + path, { bytes, type }); return `http://localhost:${PORT}/__files/${bucket}/${path}`; },
  async remove(paths, bucket = 'logos') { for (const p of paths) files.delete(bucket + '/' + p); },
  async removeOthers(folder, keep) { for (const k of [...files.keys()]) if (k.startsWith('logos/' + folder + '/') && k !== 'logos/' + keep) files.delete(k); },
};

// Stand-in for Supabase Auth: one admin login from ADMIN_EMAIL / ADMIN_PASSWORD (defaults below).
// The email also has to be in app_admins, as in production.
const ADMIN = { email: (process.env.ADMIN_EMAIL || 'admin@example.com').toLowerCase(), password: process.env.ADMIN_PASSWORD || 'good-vibes' };
const tokens = new Map();
const auth = {
  async signIn(email, password) {
    if (email !== ADMIN.email || password !== ADMIN.password) return null;
    const token = 'dev.' + crypto.randomUUID(); tokens.set(token, email);
    return { token, email, expiresAt: Date.now() + 3600e3 };
  },
  async user(token) { return tokens.get(token) || null; },
};

function route(path) {
  if (path === '/') return 'index.html';
  if (/^\/admin\/?$/.test(path)) return 'admin.html';
  if (/^\/[^/]+\/wheel\/?$/.test(path)) return 'wheel.html';
  if (/^\/[^/]+\/memories\/?$/.test(path)) return 'memories.html';
  if (/^\/[^/.]+\/?$/.test(path)) return 'team.html';
  return path.slice(1);
}

http.createServer(async (req, res) => {
  const url = new URL(req.url, 'http://localhost');
  if (/^\/(api|[^/]+\/api)\//.test(url.pathname)) {
    const chunks = []; for await (const c of req) chunks.push(c);
    const body = ['GET', 'HEAD'].includes(req.method) ? undefined : Buffer.concat(chunks);
    const r = await handle(new Request('http://localhost' + req.url, { method: req.method, headers: req.headers, body }), { db, storage, auth, ip: req.socket.remoteAddress });
    res.writeHead(r.status, Object.fromEntries(r.headers)); res.end(Buffer.from(await r.arrayBuffer()));
    return;
  }
  if (url.pathname.startsWith('/__files/')) {
    const f = files.get(url.pathname.slice(9)); if (!f) { res.writeHead(404); return res.end(); }
    res.writeHead(200, { 'content-type': f.type }); return res.end(Buffer.from(f.bytes));
  }
  const old = url.pathname.match(/^\/([^/]+)\/eoy\/?$/);       // old address, like the 301 in netlify.toml
  if (old) { res.writeHead(301, { location: '/' + old[1] + '/memories' + url.search }); return res.end(); }
  const file = normalize(join(PUBLIC, route(url.pathname)));
  if (!file.startsWith(normalize(PUBLIC) + sep)) { res.writeHead(403); return res.end(); }
  try { const b = await readFile(file); res.writeHead(200, { 'content-type': TYPES[extname(file)] || 'application/octet-stream' }); res.end(b); }
  catch { res.writeHead(404); res.end('Not found'); }
}).listen(PORT, () => console.log('dev server on http://localhost:' + PORT));
