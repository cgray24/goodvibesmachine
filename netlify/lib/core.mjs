// The Good Vibes API, independent of Netlify and Supabase so it can be tested on its own.
// `db.rpc(name, args)` calls one of the gv_* Postgres functions and resolves to its result,
// or rejects with an Error whose message is 'gv:<status>:<text>' for expected failures.
//
// Site-wide
//   GET    /api/health
//   GET    /api/slug?slug=acme              { slug, available, reason? }
//   POST   /api/teams  { name, slug, pin, logoUrl? }  -> team
// One team (pages at /:slug and /:slug/wheel call these)
//   GET    /:slug/api/team                  { slug, name, logoUrl, locked }
//   GET    /:slug/api/notes                 approved vibes; waiting ones blanked (a PIN shows all)
//   POST   /:slug/api/notes  { text, buddyId }
//   PATCH  /:slug/api/notes/:id  { status }                       (moderator)
//   DELETE /:slug/api/notes/:id                                   (moderator)
//   GET    /:slug/api/settings                                    (moderator; also how a page checks a PIN)
//   PUT    /:slug/api/settings  { policy?, pin?, locked?, logoUrl?, name? }   (moderator)
//   POST   /:slug/api/logo   raw image bytes, content-type image/png|jpeg|webp|svg+xml, up to 2 MB (moderator)
// Moderator calls send the PIN in the x-mod-pin header.
// App admin (the /admin page; Supabase Auth email + password, and the email must be in app_admins)
//   POST   /api/admin/login  { email, password }  -> { token, email, expiresAt }
//   GET    /api/admin/me                           -> { email }
//   GET    /api/admin/teams                        -> { teams: [...], totals: {...} }
//   GET    /api/admin/blocklist                    -> { words, updatedAt, updatedBy }
//   PUT    /api/admin/blocklist  { words }         -> { words, ... }
// Admin calls send the token as "Authorization: Bearer <token>".

export const BUDDIES = ['speckles', 'bubbles', 'zest', 'breeze', 'pip', 'mallow'];
// The starting word filter. The live list is kept in the database (app_settings 'blocklist') and
// edited on the /admin page; this one is the fallback, and the machine page keeps a copy for offline use.
export const BLOCKLIST = ['hate', 'stupid', 'idiot', 'ugly', 'loser', 'dumb', 'shut up', 'die', 'kill', 'suck', 'sucks', 'trash', 'worst',
  'disgusting', 'fat', 'freak', 'jerk', 'moron', 'creep', 'bastard', 'damn', 'hell', 'crap', 'shit', 'fuck', 'ass', 'bitch', 'dick',
  'cock', 'pussy', 'slut', 'whore', 'drop dead', 'nobody likes you'];

export function flagged(text, words = BLOCKLIST) {
  if (/https?:\/\/|www\./i.test(text) || /[a-z0-9._%+-]+@[a-z0-9.-]+\.[a-z]{2,}/i.test(text) || /(\d[\s-]?){9,}/.test(text) || /(.)\1{7,}/.test(text)) return true;
  const lower = text.toLowerCase();
  const norm = lower.replace(/@/g, 'a').replace(/\$/g, 's').replace(/[!|1]/g, 'i').replace(/0/g, 'o').replace(/3/g, 'e').replace(/[*_#~]/g, '');
  return words.some(w => {
    if (w.includes(' ')) return lower.includes(w) || norm.includes(w);
    const re = new RegExp('\\b' + w.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '\\b', 'i');   // admins can type anything
    return re.test(lower) || re.test(norm);
  });
}

const json = (status, body, headers = {}) => new Response(body === undefined ? null : JSON.stringify(body), {
  status, headers: { 'cache-control': 'no-store', 'x-content-type-options': 'nosniff', ...(body === undefined ? {} : { 'content-type': 'application/json' }), ...headers },
});
const fail = (status, error) => json(status, { error });

async function readBody(req) {
  const raw = await req.text();
  if (raw.length > 8192) throw Object.assign(new Error('gv:413:Too long.'), {});
  if (!raw) return {};
  try { const b = JSON.parse(raw); return b && typeof b === 'object' ? b : {}; } catch { throw new Error('gv:400:Bad request.'); }
}

export const LOGO_MAX = 2 * 1024 * 1024;
const LOGO_TYPES = { 'image/png': 'png', 'image/jpeg': 'jpg', 'image/webp': 'webp', 'image/svg+xml': 'svg' };

// Checks the bytes really are the image type claimed. SVGs with scripts or event handlers are refused.
export function logoProblem(type, bytes) {
  const b = bytes, n = b.length;
  if (!LOGO_TYPES[type]) return 'The logo needs to be a PNG, JPG, WebP or SVG image.';
  if (n === 0) return 'That file is empty.';
  if (n > LOGO_MAX) return 'The logo needs to be 2 MB or smaller.';
  const starts = (...sig) => sig.every((v, i) => b[i] === v);
  if (type === 'image/png' && !starts(0x89, 0x50, 0x4e, 0x47)) return 'That file isn’t a PNG image.';
  if (type === 'image/jpeg' && !starts(0xff, 0xd8, 0xff)) return 'That file isn’t a JPG image.';
  if (type === 'image/webp' && !(starts(0x52, 0x49, 0x46, 0x46) && b[8] === 0x57 && b[9] === 0x45 && b[10] === 0x42 && b[11] === 0x50)) return 'That file isn’t a WebP image.';
  if (type === 'image/svg+xml') {
    const text = new TextDecoder().decode(b);
    if (!/<svg[\s>]/i.test(text)) return 'That file isn’t an SVG image.';
    if (/<script|<foreignObject|\son\w+\s*=|javascript:|<iframe|<embed|<object/i.test(text)) return 'That SVG has scripts or embedded content in it. Try a PNG instead.';
  }
  return null;
}

// The live word list, cached for a minute per server instance.
let wordCache = null, wordCacheAt = 0;
async function blocklist(db) {
  if (wordCache && Date.now() - wordCacheAt < 60_000) return wordCache;
  try {
    const w = await db.rpc('gv_blocklist', {});
    if (Array.isArray(w)) { wordCache = w.filter(x => typeof x === 'string' && x); wordCacheAt = Date.now(); }
  } catch (e) { console.error('word list', e.message); }
  return wordCache || BLOCKLIST;
}
export function forgetWordCache() { wordCache = null; }

const bearer = req => (req.headers.get('authorization') || '').match(/^Bearer\s+(\S{10,4000})$/i)?.[1] || '';

export async function handle(req, { db, storage, auth, ip = '' }) {
  const url = new URL(req.url);
  const path = url.pathname.replace(/\/+$/, '');
  const method = req.method;
  const limited = (bucket, max) => db.rpc('gv_rate_limited', { p_key: bucket + '|' + ip, p_max: max });

  try {
    /* ---------- site-wide ---------- */
    if (path === '/api/health') return json(200, { ok: true });
    if (path === '/api/slug' && method === 'GET') {
      if (await limited('slug', 60)) return fail(429, 'Slow down a little, then try again.');
      return json(200, await db.rpc('gv_slug_status', { p_slug: url.searchParams.get('slug') || '' }));
    }
    if (path === '/api/teams' && method === 'POST') {
      if (await limited('create', 5)) return fail(429, 'Too many new teams from here. Wait a minute.');
      const b = await readBody(req);
      const team = await db.rpc('gv_create_team', {
        p_slug: String(b.slug ?? ''), p_name: String(b.name ?? ''), p_pin: String(b.pin ?? ''), p_logo_url: b.logoUrl ? String(b.logoUrl) : null,
      });
      return json(201, team);
    }
    /* ---------- app admin ---------- */
    if (path.startsWith('/api/admin/')) {
      if (!auth) return fail(500, 'Admin sign-in isn’t set up on this server.');
      const sub = path.slice('/api/admin'.length);
      if (sub === '/login' && method === 'POST') {
        if (await limited('admin-login', 10)) return fail(429, 'Too many sign-in tries. Wait a minute.');
        const b = await readBody(req);
        const email = String(b.email ?? '').trim().toLowerCase(), password = String(b.password ?? '');
        if (!email || !password) return fail(400, 'Enter your email and password.');
        const s = await auth.signIn(email, password);
        if (!s) return fail(401, 'That email and password didn’t match.');
        await db.rpc('gv_admin_check', { p_email: s.email });
        return json(200, { token: s.token, email: s.email, expiresAt: s.expiresAt });
      }
      if (await limited('admin', 120)) return fail(429, 'Slow down a little, then try again.');
      const token = bearer(req);
      const email = token ? await auth.user(token) : null;
      if (!email) return fail(401, 'Please sign in again.');
      await db.rpc('gv_admin_check', { p_email: email });
      if (sub === '/me' && method === 'GET') return json(200, { email });
      if (sub === '/teams' && method === 'GET') {
        const teams = await db.rpc('gv_admin_teams', { p_email: email });
        const sum = k => teams.reduce((n, t) => n + (t[k] || 0), 0);
        const weekAgo = Date.now() - 7 * 864e5;
        return json(200, { teams, totals: {
          teams: teams.length, thoughts: sum('thoughts'), live: sum('live'), waiting: sum('waiting'), hidden: sum('hidden'), last7: sum('last7'),
          activeTeams: teams.filter(t => t.lastThoughtAt && Date.parse(t.lastThoughtAt) > weekAgo).length,
          closedTeams: teams.filter(t => t.locked).length,
        } });
      }
      if (sub === '/blocklist' && method === 'GET') return json(200, await db.rpc('gv_admin_get_blocklist', { p_email: email }));
      if (sub === '/blocklist' && method === 'PUT') {
        const b = await readBody(req);
        await db.rpc('gv_admin_set_blocklist', { p_email: email, p_words: Array.isArray(b.words) ? b.words : null });
        forgetWordCache();
        return json(200, await db.rpc('gv_admin_get_blocklist', { p_email: email }));
      }
      return fail(404, 'Not found.');
    }
    if (path.startsWith('/api/')) return fail(404, 'Not found.');

    /* ---------- one team ---------- */
    const m = path.match(/^\/([a-z0-9-]{1,40})\/api(\/.*)$/i);
    if (!m) return fail(404, 'Not found.');
    const slug = m[1].toLowerCase(), sub = m[2];
    const pin = req.headers.get('x-mod-pin') || '';
    const noteId = sub.match(/^\/notes\/([\w.-]{1,80})$/)?.[1];
    // Every PIN try goes through here first: wrong PINs are counted per team, and 10 within an
    // hour lock the moderator station for an hour (see gv_mod_attempt). null means the PIN is good.
    const modGate = async () => {
      if (!pin) return fail(401, 'That PIN didn’t match.');
      const r = await db.rpc('gv_mod_attempt', { p_slug: slug, p_pin: pin });
      if (r.ok) return null;
      if (r.lockedMinutes) return fail(403, await db.rpc('gv_mod_lock_message', { p_minutes: r.lockedMinutes }));
      const left = r.triesLeft;
      return fail(401, left <= 3
        ? `That PIN didn’t match. ${left} more ${left === 1 ? 'try' : 'tries'} and the moderator station locks for an hour.`
        : 'That PIN didn’t match.');
    };

    if (sub === '/team' && method === 'GET') return json(200, await db.rpc('gv_get_team', { p_slug: slug }));
    if (sub === '/notes' && method === 'GET') {
      if (pin && await limited('mod:' + slug, 40)) return fail(429, 'Too many tries. Wait a minute.');
      if (pin) { const no = await modGate(); if (no) return no; }
      return json(200, await db.rpc('gv_list_notes', { p_slug: slug, p_pin: pin || null }), { 'access-control-allow-origin': '*' });
    }
    if (sub === '/notes' && method === 'POST') {
      if (await limited('post', 12)) return fail(429, 'Slow down a little, then try again.');
      const b = await readBody(req);
      const text = String(b.text ?? '').replace(/\s+/g, ' ').trim(), buddyId = String(b.buddyId ?? '').toLowerCase();
      if (text.length < 3 || text.length > 140) return fail(400, 'A good thought is 3 to 140 characters.');
      if (!BUDDIES.includes(buddyId)) return fail(400, 'Pick a buddy to carry it.');
      return json(201, await db.rpc('gv_add_note', { p_slug: slug, p_text: text, p_buddy: buddyId, p_flagged: flagged(text, await blocklist(db)) }));
    }
    if (sub === '/logo' && method === 'POST') {
      if (await limited('mod:' + slug, 40)) return fail(429, 'Too many tries. Wait a minute.');
      const no = await modGate(); if (no) return no;                            // checks the PIN before taking the file
      if (!storage) return fail(500, 'Logo uploads aren’t set up on this server.');
      const type = (req.headers.get('content-type') || '').split(';')[0].trim().toLowerCase();
      const declared = Number(req.headers.get('content-length') || 0);
      if (declared > LOGO_MAX) return fail(413, 'The logo needs to be 2 MB or smaller.');
      const bytes = new Uint8Array(await req.arrayBuffer());
      const problem = logoProblem(type, bytes);
      if (problem) return fail(bytes.length > LOGO_MAX ? 413 : 400, problem);
      const path = `${slug}/logo-${Date.now().toString(36)}.${LOGO_TYPES[type]}`;
      const url = await storage.upload(path, bytes, type);
      const team = await db.rpc('gv_update_settings', { p_slug: slug, p_pin: pin, p_patch: { logoUrl: url } });
      try { await storage.removeOthers(slug, path); } catch (e) { console.error('old logo cleanup', e); }
      return json(200, team);
    }
    if (sub === '/settings' || noteId) {
      if (await limited('mod:' + slug, 40)) return fail(429, 'Too many tries. Wait a minute.');
      const no = await modGate(); if (no) return no;
    }
    if (sub === '/settings' && method === 'GET') return json(200, await db.rpc('gv_get_settings', { p_slug: slug, p_pin: pin }));
    if (sub === '/settings' && method === 'PUT') {
      const b = await readBody(req), patch = {};
      for (const k of ['policy', 'pin', 'locked', 'logoUrl', 'name']) if (b[k] !== undefined) patch[k] = b[k];
      return json(200, await db.rpc('gv_update_settings', { p_slug: slug, p_pin: pin, p_patch: patch }));
    }
    if (noteId && method === 'PATCH') {
      const b = await readBody(req);
      return json(200, await db.rpc('gv_set_note_status', { p_slug: slug, p_pin: pin, p_id: noteId, p_status: String(b.status ?? '') }));
    }
    if (noteId && method === 'DELETE') {
      await db.rpc('gv_delete_note', { p_slug: slug, p_pin: pin, p_id: noteId });
      return json(204);
    }
    return fail(404, 'Not found.');
  } catch (e) {
    const g = String(e?.message || '').match(/gv:(\d{3}):(.*)/s);
    if (g) return fail(Number(g[1]), g[2]);
    if (e?.code === '23505') return fail(409, 'That address is taken.');   // two teams raced for one slug
    console.error(e);
    return fail(500, 'Something went wrong.');
  }
}
