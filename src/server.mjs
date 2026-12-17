// Good Vibes server: one shared pile of good thoughts for the input page (the machine) and the
// output page (the wheel), so a thought written on one device shows up on every screen.
// No dependencies: Node 18+ only. Run:  node server.mjs   then open http://localhost:8787
//
//   /                  the machine (input): pick a buddy, write a good thought
//   /wheel             the wheel (output): spin to read one
//   GET    /api/notes          approved thoughts in full; waiting ones with their text hidden
//                              (a moderator's PIN in the x-mod-pin header shows everything)
//   POST   /api/notes          { text, buddyId } -> the saved thought, status set by the moderation policy
//   PATCH  /api/notes/:id      { status: approved | pending | rejected }      (moderator)
//   DELETE /api/notes/:id                                                      (moderator)
//   GET    /api/settings       { policy }  also how the page checks a PIN      (moderator)
//   PUT    /api/settings       { policy?, pin? }                               (moderator)
//   GET    /api/health
//
// Settings come from environment variables:
//   PORT (8787), DATA_DIR (./data), PUBLIC_DIR (./public), MOD_PIN (first-run PIN, default 1234)
import http from 'node:http';
import { readFile, writeFile, rename, mkdir, stat } from 'node:fs/promises';
import { existsSync, readFileSync } from 'node:fs';
import { join, dirname, extname, normalize, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { randomUUID, timingSafeEqual, createHash } from 'node:crypto';

const HERE = dirname(fileURLToPath(import.meta.url));
const PORT = Number(process.env.PORT) || 8787;
const DATA_DIR = process.env.DATA_DIR || join(HERE, 'data');
const PUBLIC_DIR = process.env.PUBLIC_DIR || join(HERE, 'public');
const NOTES_FILE = join(DATA_DIR, 'notes.json'), SETTINGS_FILE = join(DATA_DIR, 'settings.json');

const BUDDIES = ['speckles', 'bubbles', 'zest', 'breeze', 'pip', 'mallow'];
const SEEDS = [
  ['speckles', 'My dog figured out how to open the treat jar and looked so proud of himself!'],
  ['bubbles', 'The person ahead of me in the drive-thru paid for my morning coffee today.'],
  ['zest', 'I finally hit submit on a project I have been procrastinating on for three months!'],
  ['breeze', 'Took a 20-minute walk without my phone and watched the sun come out after rain.'],
  ['pip', 'I got the job offer I have been interviewing for all month!!'],
  ['mallow', 'My grandma called just to tell me she was thinking about me and loved me.'],
].map(([buddyId, text], i) => ({ id: 'seed-' + (i + 1), buddyId, text, status: 'approved', at: null, sample: true }));
// Same word filter as the pages (and gumball-buddies_v16).
const BLOCKLIST = ['hate', 'stupid', 'idiot', 'ugly', 'loser', 'dumb', 'shut up', 'die', 'kill', 'suck', 'sucks', 'trash', 'worst',
  'disgusting', 'fat', 'freak', 'jerk', 'moron', 'creep', 'bastard', 'damn', 'hell', 'crap', 'shit', 'fuck', 'ass', 'bitch', 'dick',
  'cock', 'pussy', 'slut', 'whore', 'drop dead', 'nobody likes you'];

/* ---------------- storage: two small JSON files, written atomically ---------------- */
let notes = [], settings = { policy: 'auto', pinHash: null };
const hash = (pin) => createHash('sha256').update('good-vibes:' + String(pin)).digest('hex');
async function load() {
  await mkdir(DATA_DIR, { recursive: true });
  try { notes = JSON.parse(await readFile(NOTES_FILE, 'utf8')); if (!Array.isArray(notes)) throw 0; } catch { notes = SEEDS.slice(); await save(NOTES_FILE, notes); }
  try { Object.assign(settings, JSON.parse(await readFile(SETTINGS_FILE, 'utf8'))); } catch {}
  if (!settings.pinHash) { settings.pinHash = hash(process.env.MOD_PIN || '1234'); await save(SETTINGS_FILE, settings); }
}
let writing = Promise.resolve();
function save(file, data) {           // one write at a time; write a temp file then swap it in
  writing = writing.then(async () => { const tmp = file + '.tmp'; await writeFile(tmp, JSON.stringify(data, null, 1)); await rename(tmp, file); });
  return writing;
}

/* ---------------- moderation ---------------- */
function flagged(text) {
  if (/https?:\/\/|www\./i.test(text) || /[a-z0-9._%+-]+@[a-z0-9.-]+\.[a-z]{2,}/i.test(text) || /(\d[\s-]?){9,}/.test(text) || /(.)\1{7,}/.test(text)) return true;
  const lower = text.toLowerCase();
  const norm = lower.replace(/@/g, 'a').replace(/\$/g, 's').replace(/[!|1]/g, 'i').replace(/0/g, 'o').replace(/3/g, 'e').replace(/[*_#~]/g, '');
  return BLOCKLIST.some(w => w.includes(' ') ? lower.includes(w) || norm.includes(w)
    : new RegExp('\\b' + w + '\\b', 'i').test(lower) || new RegExp('\\b' + w + '\\b', 'i').test(norm));
}
function isMod(req) {
  const pin = req.headers['x-mod-pin']; if (!pin || !settings.pinHash) return false;
  const a = Buffer.from(hash(pin)), b = Buffer.from(settings.pinHash);
  return a.length === b.length && timingSafeEqual(a, b);
}
const publicView = (n) => ({ id: n.id, buddyId: n.buddyId, status: n.status, at: n.at, sample: !!n.sample, text: n.status === 'approved' ? n.text : '' });

/* ---------------- tiny rate limits (per address, per minute) ---------------- */
const hits = new Map();
function limited(req, bucket, max) {
  const key = bucket + '|' + (req.headers['x-forwarded-for'] || req.socket.remoteAddress || '').split(',')[0].trim();
  const now = Date.now(), h = (hits.get(key) || []).filter(t => now - t < 60000); h.push(now); hits.set(key, h);
  if (hits.size > 5000) hits.clear();
  return h.length > max;
}

/* ---------------- http ---------------- */
const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.json': 'application/json', '.png': 'image/png', '.svg': 'image/svg+xml', '.ico': 'image/x-icon' };
const ROUTES = { '/': 'index.html', '/wheel': 'wheel.html' };
function send(res, code, body, headers = {}) {
  const isJson = body !== undefined && typeof body !== 'string' && !Buffer.isBuffer(body);
  res.writeHead(code, { 'x-content-type-options': 'nosniff', 'cache-control': 'no-store', ...(isJson ? { 'content-type': 'application/json' } : {}), ...headers });
  res.end(body === undefined ? undefined : isJson ? JSON.stringify(body) : body);
}
function readBody(req) {
  return new Promise((ok, fail) => {
    let size = 0; const chunks = [];
    req.on('data', c => { size += c.length; if (size > 8192) { fail(Object.assign(new Error('too big'), { code: 413 })); req.destroy(); } else chunks.push(c); });
    req.on('end', () => { try { ok(chunks.length ? JSON.parse(Buffer.concat(chunks).toString('utf8')) : {}); } catch { fail(Object.assign(new Error('bad json'), { code: 400 })); } });
    req.on('error', fail);
  });
}

async function api(req, res, path) {
  const m = path.match(/^\/api\/notes\/([\w.-]{1,80})$/);
  if (path === '/api/health') return send(res, 200, { ok: true, notes: notes.length });
  if (path === '/api/notes' && req.method === 'GET') {
    const mod = isMod(req);
    return send(res, 200, mod ? notes : notes.filter(n => n.status !== 'rejected').map(publicView), { 'access-control-allow-origin': '*' });
  }
  if (path === '/api/notes' && req.method === 'POST') {
    if (limited(req, 'post', 12)) return send(res, 429, { error: 'Slow down a little, then try again.' });
    const body = await readBody(req);
    const text = String(body.text || '').replace(/\s+/g, ' ').trim(), buddyId = String(body.buddyId || '').toLowerCase();
    if (text.length < 3 || text.length > 140) return send(res, 400, { error: 'A good thought is 3 to 140 characters.' });
    if (!BUDDIES.includes(buddyId)) return send(res, 400, { error: 'Pick a buddy to carry it.' });
    const status = settings.policy === 'pre' ? 'pending' : settings.policy === 'post' ? 'approved' : flagged(text) ? 'pending' : 'approved';
    const note = { id: 'th_' + randomUUID(), buddyId, char: buddyId, text, status, cheers: 0, at: Date.now() };
    notes.unshift(note); if (notes.length > 2000) notes.length = 2000;
    await save(NOTES_FILE, notes);
    return send(res, 201, note);              // the writer gets their own text back, even when it waits for review
  }
  if (path === '/api/settings' || m) {
    if (limited(req, 'mod', 40)) return send(res, 429, { error: 'Too many tries. Wait a minute.' });
    if (!isMod(req)) return send(res, 401, { error: 'That PIN didn’t match.' });
  }
  if (path === '/api/settings' && req.method === 'GET') return send(res, 200, { policy: settings.policy });
  if (path === '/api/settings' && req.method === 'PUT') {
    const body = await readBody(req);
    if (body.policy !== undefined) { if (!['auto', 'pre', 'post'].includes(body.policy)) return send(res, 400, { error: 'Unknown policy.' }); settings.policy = body.policy; }
    if (body.pin !== undefined) { const p = String(body.pin).trim(); if (p.length < 4 || p.length > 12) return send(res, 400, { error: 'A PIN needs 4 to 12 characters.' }); settings.pinHash = hash(p); }
    await save(SETTINGS_FILE, settings);
    return send(res, 200, { policy: settings.policy });
  }
  if (m) {
    const n = notes.find(x => x.id === m[1]); if (!n) return send(res, 404, { error: 'Not found.' });
    if (req.method === 'PATCH') {
      const body = await readBody(req);
      if (!['approved', 'pending', 'rejected'].includes(body.status)) return send(res, 400, { error: 'Unknown status.' });
      n.status = body.status; await save(NOTES_FILE, notes); return send(res, 200, n);
    }
    if (req.method === 'DELETE') { notes = notes.filter(x => x !== n); await save(NOTES_FILE, notes); return send(res, 204); }
  }
  return send(res, 404, { error: 'Not found.' });
}

async function staticFile(req, res, path) {
  const name = ROUTES[path] || ROUTES[path.replace(/\/$/, '')] || path.replace(/^\/+/, '');
  const file = normalize(join(PUBLIC_DIR, name));
  if (!file.startsWith(normalize(PUBLIC_DIR) + sep)) return send(res, 403, 'Forbidden');
  try {
    if (!(await stat(file)).isFile()) throw 0;
    const body = await readFile(file);
    return send(res, 200, body, { 'content-type': TYPES[extname(file)] || 'application/octet-stream', 'cache-control': 'no-cache' });
  } catch { return send(res, 404, 'Not found', { 'content-type': 'text/plain' }); }
}

const server = http.createServer(async (req, res) => {
  const path = decodeURIComponent(new URL(req.url, 'http://x').pathname);
  try {
    if (path.startsWith('/api/')) {
      if (req.method === 'OPTIONS') return send(res, 204, undefined, { 'access-control-allow-origin': '*', 'access-control-allow-methods': 'GET', 'access-control-allow-headers': 'content-type' });
      return await api(req, res, path);
    }
    if (req.method !== 'GET' && req.method !== 'HEAD') return send(res, 405, 'Method not allowed');
    return await staticFile(req, res, path);
  } catch (e) {
    send(res, e.code >= 400 && e.code < 500 ? e.code : 500, { error: e.code === 413 ? 'Too long.' : e.code === 400 ? 'Bad request.' : 'Something went wrong.' });
    if (!(e.code >= 400 && e.code < 500)) console.error(e);
  }
});

await load();
server.listen(PORT, () => {
  const v = existsSync(join(HERE, 'package.json')) ? JSON.parse(readFileSync(join(HERE, 'package.json'), 'utf8')).version : '';
  console.log(`Good Vibes server ${v} on http://localhost:${PORT}  (input: /   output: /wheel)  data: ${DATA_DIR}`);
});
