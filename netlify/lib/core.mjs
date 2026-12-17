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
// Moderator calls send the PIN in the x-mod-pin header.

export const BUDDIES = ['speckles', 'bubbles', 'zest', 'breeze', 'pip', 'mallow'];
// Same word filter as the pages.
export const BLOCKLIST = ['hate', 'stupid', 'idiot', 'ugly', 'loser', 'dumb', 'shut up', 'die', 'kill', 'suck', 'sucks', 'trash', 'worst',
  'disgusting', 'fat', 'freak', 'jerk', 'moron', 'creep', 'bastard', 'damn', 'hell', 'crap', 'shit', 'fuck', 'ass', 'bitch', 'dick',
  'cock', 'pussy', 'slut', 'whore', 'drop dead', 'nobody likes you'];

export function flagged(text) {
  if (/https?:\/\/|www\./i.test(text) || /[a-z0-9._%+-]+@[a-z0-9.-]+\.[a-z]{2,}/i.test(text) || /(\d[\s-]?){9,}/.test(text) || /(.)\1{7,}/.test(text)) return true;
  const lower = text.toLowerCase();
  const norm = lower.replace(/@/g, 'a').replace(/\$/g, 's').replace(/[!|1]/g, 'i').replace(/0/g, 'o').replace(/3/g, 'e').replace(/[*_#~]/g, '');
  return BLOCKLIST.some(w => w.includes(' ') ? lower.includes(w) || norm.includes(w)
    : new RegExp('\\b' + w + '\\b', 'i').test(lower) || new RegExp('\\b' + w + '\\b', 'i').test(norm));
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

export async function handle(req, { db, ip = '' }) {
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
    if (path.startsWith('/api/')) return fail(404, 'Not found.');

    /* ---------- one team ---------- */
    const m = path.match(/^\/([a-z0-9-]{1,40})\/api(\/.*)$/i);
    if (!m) return fail(404, 'Not found.');
    const slug = m[1].toLowerCase(), sub = m[2];
    const pin = req.headers.get('x-mod-pin') || '';
    const noteId = sub.match(/^\/notes\/([\w.-]{1,80})$/)?.[1];

    if (sub === '/team' && method === 'GET') return json(200, await db.rpc('gv_get_team', { p_slug: slug }));
    if (sub === '/notes' && method === 'GET') {
      if (pin && await limited('mod:' + slug, 40)) return fail(429, 'Too many tries. Wait a minute.');
      return json(200, await db.rpc('gv_list_notes', { p_slug: slug, p_pin: pin || null }), { 'access-control-allow-origin': '*' });
    }
    if (sub === '/notes' && method === 'POST') {
      if (await limited('post', 12)) return fail(429, 'Slow down a little, then try again.');
      const b = await readBody(req);
      const text = String(b.text ?? '').replace(/\s+/g, ' ').trim(), buddyId = String(b.buddyId ?? '').toLowerCase();
      if (text.length < 3 || text.length > 140) return fail(400, 'A good thought is 3 to 140 characters.');
      if (!BUDDIES.includes(buddyId)) return fail(400, 'Pick a buddy to carry it.');
      return json(201, await db.rpc('gv_add_note', { p_slug: slug, p_text: text, p_buddy: buddyId, p_flagged: flagged(text) }));
    }
    if (sub === '/settings' || noteId) {
      if (await limited('mod:' + slug, 40)) return fail(429, 'Too many tries. Wait a minute.');
      if (!pin) return fail(401, 'That PIN didn’t match.');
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
