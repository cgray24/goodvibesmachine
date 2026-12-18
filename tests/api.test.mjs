// API tests against a real Postgres with the migration applied (see tests/README.md).
//   DATABASE_URL=postgres://... npm test
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { handle, flagged, logoProblem, photoProblem } from '../netlify/lib/core.mjs';
import { connect } from './pgdb.mjs';

let db, ipN = 0, savedWords = null;
// Stand-in for Supabase Storage.
const files = new Map();
const storage = {
  async upload(path, bytes, type, bucket = 'logos') { files.set(bucket === 'logos' ? path : bucket + ':' + path, { bytes, type }); return `https://files.test/${bucket}/${path}`; },
  async remove(paths, bucket) { for (const p of paths) files.delete(bucket + ':' + p); },
  async removeOthers(folder, keep) { for (const k of [...files.keys()]) if (k.startsWith(folder + '/') && k !== keep) files.delete(k); },
};
// Stand-in for Supabase Auth: two accounts, only one of them listed in app_admins.
const accounts = { 'boss-RUN@example.com': 'right-password', 'helper-RUN@example.com': 'other-password' };
const tokens = new Map();
const auth = {
  async signIn(email, password) {
    if (accounts[email] !== password) return null;
    const token = 'tok-' + Math.random().toString(36).slice(2) + Date.now(); tokens.set(token, email); return { token, email, expiresAt: Date.now() + 3600e3 };
  },
  async user(token) { return tokens.get(token) || null; },
};
const run = Date.now().toString(36);
for (const k of Object.keys(accounts)) { accounts[k.replace('RUN', run)] = accounts[k]; delete accounts[k]; }
const boss = 'boss-' + run + '@example.com', helper = 'helper-' + run + '@example.com';
const slugA = 'team-a-' + run, slugB = 'team-b-' + run;

before(async () => {
  db = await connect();
  await db.client.query('reset role');
  await db.client.query('insert into public.app_admins (email) values ($1) on conflict do nothing', [boss]);
  await db.client.query('set role service_role');
});
after(async () => {
  await db.client.query('reset role');
  await db.client.query("delete from public.teams where slug like '%-" + run + "'");
  await db.client.query("delete from public.rate_hits");
  await db.client.query('delete from public.app_admins where email = $1', [boss]);
  if (savedWords) await db.client.query("update public.app_settings set value = $1 where key = 'blocklist'", [JSON.stringify(savedWords)]);
  await db.end();
});

// Each call gets its own address unless one is given, so rate limits don't trip by accident.
async function call(method, path, { body, pin, ip, raw, type, token } = {}) {
  const headers = { 'content-type': type || 'application/json' };
  if (pin) headers['x-mod-pin'] = pin;
  if (token) headers.authorization = 'Bearer ' + token;
  const req = new Request('https://gv.test' + path, { method, headers, body: raw !== undefined ? raw : body === undefined ? undefined : JSON.stringify(body) });
  const res = await handle(req, { db, storage, auth, ip: ip || 'ip' + (++ipN) });
  const text = await res.text();
  return { status: res.status, body: text ? JSON.parse(text) : null };
}

test('filter matches the pages', () => {
  assert.equal(flagged('You are an idiot'), true);
  assert.equal(flagged('Visit www.spam.com'), true);
  assert.equal(flagged('Great demo today, team!'), false);
});

test('slug check', async () => {
  assert.equal((await call('GET', '/api/slug?slug=' + slugA)).body.available, true);
  assert.equal((await call('GET', '/api/slug?slug=api')).body.available, false);
  assert.equal((await call('GET', '/api/slug?slug=Ab')).body.available, false);
  assert.equal((await call('GET', '/api/slug?slug=bad--dash')).body.available, false);
});

test('create teams', async () => {
  const a = await call('POST', '/api/teams', { body: { name: '  Team   Alpha ', slug: slugA, pin: '1111', logoUrl: 'https://example.com/a.png' } });
  assert.equal(a.status, 201);
  assert.deepEqual(a.body, { slug: slugA, name: 'Team Alpha', logoUrl: 'https://example.com/a.png', locked: false });
  assert.equal((await call('POST', '/api/teams', { body: { name: 'Team Beta', slug: slugB, pin: '2222' } })).status, 201);

  assert.equal((await call('POST', '/api/teams', { body: { name: 'Dupe', slug: slugA, pin: '1234' } })).status, 409);
  assert.equal((await call('POST', '/api/teams', { body: { name: 'Short pin', slug: 'x-' + run, pin: '12' } })).status, 400);
  assert.equal((await call('POST', '/api/teams', { body: { name: 'Bad logo', slug: 'y-' + run, pin: '1234', logoUrl: 'javascript:alert(1)' } })).status, 400);
  assert.equal((await call('GET', '/api/slug?slug=' + slugA)).body.available, false);
});

test('team info and samples', async () => {
  assert.equal((await call('GET', `/${slugA}/api/team`)).body.name, 'Team Alpha');
  assert.equal((await call('GET', '/no-such-team-' + run + '/api/team')).status, 404);
  const notes = (await call('GET', `/${slugA}/api/notes`)).body;
  assert.equal(notes.length, 6);
  assert.ok(notes.every(n => n.sample && n.status === 'approved' && n.text));
  assert.equal(new Set(notes.map(n => n.id)).size, 6);
});

test('posting follows the policy, and teams stay apart', async () => {
  const ok = await call('POST', `/${slugA}/api/notes`, { body: { text: 'Shipped the release on time!', buddyId: 'zest' } });
  assert.equal(ok.status, 201); assert.equal(ok.body.status, 'approved');
  const bad = await call('POST', `/${slugA}/api/notes`, { body: { text: 'this sucks', buddyId: 'pip' } });
  assert.equal(bad.body.status, 'pending'); assert.equal(bad.body.text, 'this sucks');   // writer sees their own text

  const pub = (await call('GET', `/${slugA}/api/notes`)).body;
  assert.ok(pub.some(n => n.text === 'Shipped the release on time!'));
  const held = pub.find(n => n.id === bad.body.id);
  assert.equal(held.text, ''); assert.equal(held.status, 'pending');

  const b = (await call('GET', `/${slugB}/api/notes`)).body;
  assert.equal(b.length, 6, 'team B sees only its own samples');

  assert.equal((await call('POST', `/${slugA}/api/notes`, { body: { text: 'hi', buddyId: 'pip' } })).status, 400);
  assert.equal((await call('POST', `/${slugA}/api/notes`, { body: { text: 'Hello there', buddyId: 'nobody' } })).status, 400);
});

test('moderator: PIN, settings, review', async () => {
  assert.equal((await call('GET', `/${slugA}/api/settings`)).status, 401);
  assert.equal((await call('GET', `/${slugA}/api/settings`, { pin: '2222' })).status, 401, "B's PIN doesn't open A");
  const s = await call('GET', `/${slugA}/api/settings`, { pin: '1111' });
  assert.equal(s.status, 200); assert.equal(s.body.policy, 'auto');

  const all = (await call('GET', `/${slugA}/api/notes`, { pin: '1111' })).body;
  const held = all.find(n => n.status === 'pending');
  assert.equal(held.text, 'this sucks'); assert.equal(held.flagged, true);

  assert.equal((await call('PATCH', `/${slugA}/api/notes/${held.id}`, { body: { status: 'rejected' } })).status, 401);
  assert.equal((await call('PATCH', `/${slugB}/api/notes/${held.id}`, { pin: '2222', body: { status: 'approved' } })).status, 404, "B can't touch A's vibes");
  const r = await call('PATCH', `/${slugA}/api/notes/${held.id}`, { pin: '1111', body: { status: 'rejected' } });
  assert.equal(r.body.status, 'rejected');
  assert.ok(!(await call('GET', `/${slugA}/api/notes`)).body.some(n => n.id === held.id), 'rejected vibes are hidden');

  assert.equal((await call('DELETE', `/${slugA}/api/notes/${held.id}`, { pin: '1111' })).status, 204);
  assert.equal((await call('DELETE', `/${slugA}/api/notes/${held.id}`, { pin: '1111' })).status, 404);
});

test('moderator: fix a typo in a good thought', async () => {
  const n = (await call('POST', `/${slugA}/api/notes`, { body: { text: 'We shiped the new thing!', buddyId: 'zest' } })).body;
  assert.equal((await call('PATCH', `/${slugA}/api/notes/${n.id}`, { body: { text: 'We shipped the new thing!' } })).status, 401);
  assert.equal((await call('PATCH', `/${slugB}/api/notes/${n.id}`, { pin: '2222', body: { text: 'Hijacked' } })).status, 404, "B can't edit A's vibes");
  assert.equal((await call('PATCH', `/${slugA}/api/notes/${n.id}`, { pin: '1111', body: { text: 'no' } })).status, 400);
  assert.equal((await call('PATCH', `/${slugA}/api/notes/${n.id}`, { pin: '1111', body: {} })).status, 400);
  const r = await call('PATCH', `/${slugA}/api/notes/${n.id}`, { pin: '1111', body: { text: '  We   shipped the new thing! ' } });
  assert.equal(r.status, 200); assert.equal(r.body.text, 'We shipped the new thing!'); assert.equal(r.body.status, n.status, 'status unchanged');
  assert.equal((await call('GET', `/${slugA}/api/notes`)).body.find(x => x.id === n.id).text, 'We shipped the new thing!');
});

test('policies: hold everything, publish everything', async () => {
  await call('PUT', `/${slugA}/api/settings`, { pin: '1111', body: { policy: 'pre' } });
  assert.equal((await call('POST', `/${slugA}/api/notes`, { body: { text: 'A lovely clean thought', buddyId: 'mallow' } })).body.status, 'pending');
  await call('PUT', `/${slugA}/api/settings`, { pin: '1111', body: { policy: 'post' } });
  assert.equal((await call('POST', `/${slugA}/api/notes`, { body: { text: 'this sucks again', buddyId: 'mallow' } })).body.status, 'approved');
  assert.equal((await call('PUT', `/${slugA}/api/settings`, { pin: '1111', body: { policy: 'nope' } })).status, 400);
});

test('lock stops new entries', async () => {
  const l = await call('PUT', `/${slugA}/api/settings`, { pin: '1111', body: { locked: true } });
  assert.equal(l.body.locked, true);
  assert.equal((await call('GET', `/${slugA}/api/team`)).body.locked, true);
  assert.equal((await call('POST', `/${slugA}/api/notes`, { body: { text: 'Can I still post?', buddyId: 'pip' } })).status, 423);
  assert.equal((await call('POST', `/${slugB}/api/notes`, { body: { text: 'Team B is still open', buddyId: 'pip' } })).status, 201);
  await call('PUT', `/${slugA}/api/settings`, { pin: '1111', body: { locked: false } });
  assert.equal((await call('POST', `/${slugA}/api/notes`, { body: { text: 'Open again!', buddyId: 'pip' } })).status, 201);
  assert.equal((await call('PUT', `/${slugA}/api/settings`, { pin: '1111', body: { locked: 'yes' } })).status, 400);
});

test('logo, name and PIN changes', async () => {
  const s = await call('PUT', `/${slugA}/api/settings`, { pin: '1111', body: { logoUrl: 'https://example.com/new.svg', name: 'Alpha Squad' } });
  assert.equal(s.body.logoUrl, 'https://example.com/new.svg'); assert.equal(s.body.name, 'Alpha Squad');
  assert.equal((await call('PUT', `/${slugA}/api/settings`, { pin: '1111', body: { logoUrl: '' } })).body.logoUrl, null);
  assert.equal((await call('PUT', `/${slugA}/api/settings`, { pin: '1111', body: { logoUrl: 'ftp://x' } })).status, 400);

  assert.equal((await call('PUT', `/${slugA}/api/settings`, { pin: '1111', body: { pin: '98' } })).status, 400);
  assert.equal((await call('PUT', `/${slugA}/api/settings`, { pin: '1111', body: { pin: '9876' } })).status, 200);
  assert.equal((await call('GET', `/${slugA}/api/settings`, { pin: '1111' })).status, 401);
  assert.equal((await call('GET', `/${slugA}/api/settings`, { pin: '9876' })).status, 200);
});

test('rate limits', async () => {
  const codes = [];
  for (let i = 0; i < 14; i++) codes.push((await call('POST', `/${slugB}/api/notes`, { ip: 'same', body: { text: 'Thought number ' + i, buddyId: 'pip' } })).status);
  assert.deepEqual(codes.slice(0, 12), Array(12).fill(201));
  assert.equal(codes[13], 429);
  const tries = [];   // the right PIN, so this checks the per-address limit and not the lockout
  for (let i = 0; i < 42; i++) tries.push((await call('GET', `/${slugB}/api/settings`, { ip: 'busy-mod', pin: '2222' })).status);
  assert.equal(tries[0], 200);
  assert.equal(tries.at(-1), 429);
});

test('10 wrong PINs lock the moderator station for an hour', async () => {
  const slugC = 'team-c-' + run;
  assert.equal((await call('POST', '/api/teams', { body: { name: 'Team C', slug: slugC, pin: '3333' } })).status, 201);
  const results = [];
  for (let i = 0; i < 10; i++) results.push(await call('GET', `/${slugC}/api/settings`, { pin: String(5000 + i) }));   // a new address each time
  assert.deepEqual(results.slice(0, 9).map(r => r.status), Array(9).fill(401));
  assert.match(results[6].body.error, /3 more tries/);
  assert.match(results[8].body.error, /1 more try/);
  assert.equal(results[9].status, 403);
  assert.match(results[9].body.error, /locked for about 60 minutes/);

  // locked: even the right PIN, on every moderator route
  assert.equal((await call('GET', `/${slugC}/api/settings`, { pin: '3333' })).status, 403);
  assert.equal((await call('PUT', `/${slugC}/api/settings`, { pin: '3333', body: { locked: true } })).status, 403);
  assert.equal((await call('GET', `/${slugC}/api/notes`, { pin: '3333' })).status, 403);
  assert.equal((await call('POST', `/${slugC}/api/logo`, { pin: '3333', type: 'image/png', raw: new Uint8Array([137, 80, 78, 71]) })).status, 403);
  // everyone else carries on
  assert.equal((await call('GET', `/${slugC}/api/notes`)).status, 200);
  assert.equal((await call('POST', `/${slugC}/api/notes`, { body: { text: 'Still open for good news', buddyId: 'zest' } })).status, 201);
  assert.equal((await call('GET', `/${slugA}/api/settings`, { pin: '9876' })).status, 200, 'other teams are not affected');

  // an hour later it opens again, and the count starts over
  await db.client.query('reset role');
  await db.client.query("update public.teams set mod_locked_until = now() - interval '1 second' where slug = $1", [slugC]);
  await db.client.query('set role service_role');
  assert.equal((await call('GET', `/${slugC}/api/settings`, { pin: '3333' })).status, 200);
  assert.equal((await call('GET', `/${slugC}/api/settings`, { pin: '0000' })).body.error, 'That PIN didn’t match.');
});

test('wrong PINs more than an hour apart do not add up', async () => {
  const slugD = 'team-d-' + run;
  await call('POST', '/api/teams', { body: { name: 'Team D', slug: slugD, pin: '4444' } });
  for (let i = 0; i < 9; i++) await call('GET', `/${slugD}/api/settings`, { pin: 'nope' + i });
  await db.client.query('reset role');
  await db.client.query("update public.teams set mod_fail_since = now() - interval '61 minutes' where slug = $1", [slugD]);
  await db.client.query('set role service_role');
  assert.equal((await call('GET', `/${slugD}/api/settings`, { pin: 'nope' })).status, 401);
  assert.equal((await call('GET', `/${slugD}/api/settings`, { pin: '4444' })).status, 200);
});

test('the browser keys can read and call nothing', async () => {
  for (const role of ['anon', 'authenticated']) {
    await db.client.query('reset role'); await db.client.query('set role ' + role);
    await assert.rejects(db.client.query('select * from public.teams'), /permission denied/);
    await assert.rejects(db.client.query('select * from public.notes'), /permission denied/);
    await assert.rejects(db.client.query('select * from public.memories'), /permission denied/);
    await assert.rejects(db.client.query("select public.gv_list_memories('x')"), /permission denied/);
    await assert.rejects(db.client.query("select public.gv_get_team('x')"), /permission denied/);
    await assert.rejects(db.client.query('select * from public.app_admins'), /permission denied/);
    await assert.rejects(db.client.query('select * from public.app_settings'), /permission denied/);
    await assert.rejects(db.client.query("select public.gv_admin_teams('x@y.z')"), /permission denied/);
  }
  await db.client.query('reset role'); await db.client.query('set role service_role');
});

test('unknown routes', async () => {
  assert.equal((await call('GET', '/api/nope')).status, 404);
  assert.equal((await call('GET', `/${slugA}/api/nope`)).status, 404);
  assert.equal((await call('GET', '/api/health')).status, 200);
});

const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3]);
test('logo checks', () => {
  assert.equal(logoProblem('image/png', PNG), null);
  assert.match(logoProblem('image/png', new Uint8Array([1, 2, 3])), /isn’t a PNG/);
  assert.match(logoProblem('image/gif', PNG), /PNG, JPG, WebP or SVG/);
  assert.match(logoProblem('image/png', new Uint8Array(2 * 1024 * 1024 + 1).fill(0x89)), /2 MB/);
  assert.equal(logoProblem('image/svg+xml', new TextEncoder().encode('<svg xmlns="http://www.w3.org/2000/svg"><circle r="4"/></svg>')), null);
  assert.match(logoProblem('image/svg+xml', new TextEncoder().encode('<svg><script>alert(1)</script></svg>')), /scripts/);
  assert.match(logoProblem('image/svg+xml', new TextEncoder().encode('<svg onload="x()"></svg>')), /scripts/);
});

test('logo upload', async () => {
  assert.equal((await call('POST', `/${slugB}/api/logo`, { raw: PNG, type: 'image/png' })).status, 401);
  assert.equal((await call('POST', `/${slugB}/api/logo`, { raw: PNG, type: 'image/png', pin: '9876' })).status, 401, "A's PIN can't change B's logo");
  assert.equal(files.size, 0, 'nothing stored without the right PIN');
  const r1 = await call('POST', `/${slugB}/api/logo`, { raw: PNG, type: 'image/png', pin: '2222' });
  assert.equal(r1.status, 200); assert.match(r1.body.logoUrl, new RegExp('^https://files.test/logos/' + slugB + '/logo-.+\\.png$'));
  assert.equal((await call('GET', `/${slugB}/api/team`)).body.logoUrl, r1.body.logoUrl);
  await new Promise(r => setTimeout(r, 5));
  const svg = new TextEncoder().encode('<svg xmlns="http://www.w3.org/2000/svg"></svg>');
  const r2 = await call('POST', `/${slugB}/api/logo`, { raw: svg, type: 'image/svg+xml', pin: '2222' });
  assert.equal(r2.status, 200); assert.match(r2.body.logoUrl, /\.svg$/);
  assert.equal([...files.keys()].filter(k => k.startsWith(slugB + '/')).length, 1, 'old logo removed');
  assert.equal((await call('POST', `/${slugB}/api/logo`, { raw: new Uint8Array([1, 2]), type: 'image/png', pin: '2222' })).status, 400);
  assert.equal((await call('POST', `/${slugB}/api/logo`, { raw: PNG, type: 'text/html', pin: '2222' })).status, 400);
});

test('app admin: sign in', async () => {
  assert.equal((await call('POST', '/api/admin/login', { body: { email: boss, password: 'nope' } })).status, 401);
  const notAdmin = await call('POST', '/api/admin/login', { body: { email: helper, password: 'other-password' } });
  assert.equal(notAdmin.status, 403, 'a real account that is not in app_admins'); assert.match(notAdmin.body.error, /isn’t an app admin/);
  const ok = await call('POST', '/api/admin/login', { body: { email: boss.toUpperCase(), password: 'right-password' } });
  assert.equal(ok.status, 200); assert.equal(ok.body.email, boss); assert.ok(ok.body.token);
  assert.equal((await call('GET', '/api/admin/me', { token: ok.body.token })).body.email, boss);
  assert.equal((await call('GET', '/api/admin/me')).status, 401);
  assert.equal((await call('GET', '/api/admin/teams', { token: 'tok-made-up-1234' })).status, 401);
  const h = await auth.signIn(helper, 'other-password');
  assert.equal((await call('GET', '/api/admin/teams', { token: h.token })).status, 403, 'a valid token for a non-admin');
  const codes = [];
  for (let i = 0; i < 11; i++) codes.push((await call('POST', '/api/admin/login', { ip: 'admin-guesser', body: { email: boss, password: 'x' + i } })).status);
  assert.equal(codes.at(-1), 429);
});

test('app admin: teams and stats', async () => {
  const { token } = await auth.signIn(boss, 'right-password');
  const r = await call('GET', '/api/admin/teams', { token });
  assert.equal(r.status, 200);
  const a = r.body.teams.find(t => t.slug === slugA);
  assert.ok(a && a.name && a.createdAt);
  assert.equal(a.samples, 6);
  assert.ok(a.thoughts >= 1 && a.thoughts === a.live + a.waiting + a.hidden);
  assert.ok(a.last7 >= 1 && a.lastThoughtAt);
  assert.ok(!('pinHash' in a) && !('pin_hash' in a), 'never the PIN');
  assert.equal(r.body.totals.teams, r.body.teams.length);
  assert.ok(r.body.totals.thoughts >= a.thoughts);
});

test('app admin: word filter', async () => {
  const { token } = await auth.signIn(boss, 'right-password');
  const g = await call('GET', '/api/admin/blocklist', { token });
  assert.equal(g.status, 200); assert.ok(g.body.words.includes('hate'));
  savedWords = g.body.words;
  const p = await call('PUT', '/api/admin/blocklist', { token, body: { words: ['  Broccoli ', 'broccoli', 'cold  pizza', 'c++'] } });
  assert.equal(p.status, 200);
  assert.deepEqual(p.body.words, ['broccoli', 'c++', 'cold pizza']); assert.equal(p.body.updatedBy, boss);
  // the new list is used for new thoughts right away (this server's cache is cleared on save)
  const n1 = await call('POST', `/${slugB}/api/notes`, { body: { text: 'I love broccoli so much', buddyId: 'pip' } });
  assert.equal(n1.body.flagged, true);
  const n2 = await call('POST', `/${slugB}/api/notes`, { body: { text: 'I hate Mondays, honestly', buddyId: 'pip' } });
  assert.equal(n2.body.flagged, false, 'hate was taken off the list');
  assert.equal((await call('PUT', '/api/admin/blocklist', { token, body: { words: 'hate' } })).status, 400);
  assert.equal((await call('PUT', '/api/admin/blocklist', { token, body: { words: ['x'.repeat(41)] } })).status, 400);
  assert.equal((await call('PUT', '/api/admin/blocklist', { body: { words: [] } })).status, 401);
  const back = await call('PUT', '/api/admin/blocklist', { token, body: { words: savedWords } });
  assert.deepEqual(back.body.words, [...savedWords].sort());
});

/* ---------- Good Vibes All Year Long ---------- */
const JPG = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3, 4]);
async function postPhoto(slug, fields, { ip } = {}) {
  const form = new FormData();
  for (const [k, v] of Object.entries(fields)) form.append(k, v);
  const res = await handle(new Request(`https://gv.test/${slug}/api/memories`, { method: 'POST', body: form }), { db, storage, ip: ip || 'ip' + (++ipN) });
  const text = await res.text();
  return { status: res.status, body: text ? JSON.parse(text) : null };
}
const memFiles = () => [...files.keys()].filter(k => k.startsWith('memories:'));

test('photo checks', () => {
  assert.equal(photoProblem('image/jpeg', JPG), null);
  assert.match(photoProblem('image/svg+xml', JPG), /JPG, PNG or WebP/);
  assert.match(photoProblem('image/jpeg', PNG), /isn’t a JPG/);
});

test('memories: notes and photos land on the table', async () => {
  assert.deepEqual((await call('GET', `/${slugB}/api/memories`)).body, []);
  const n = await call('POST', `/${slugB}/api/memories`, { body: { kind: 'note', title: '  Best   launch ', body: 'We shipped it\n\n\n\nand cake!', author: 'Sam' } });
  assert.equal(n.status, 201);
  assert.equal(n.body.title, 'Best launch'); assert.equal(n.body.body, 'We shipped it\n\nand cake!'); assert.equal(n.body.status, 'approved');
  assert.equal((await call('POST', `/${slugB}/api/memories`, { body: { title: '', body: 'No title here' } })).status, 400);
  assert.equal((await call('POST', `/${slugB}/api/memories`, { body: { title: 'Short', body: 'x' } })).status, 400);

  const tooLong = await postPhoto(slugB, { kind: 'photo', body: 'x'.repeat(601), photo: new Blob([JPG], { type: 'image/jpeg' }) });
  assert.equal(tooLong.status, 400);
  const p = await postPhoto(slugB, { kind: 'photo', title: 'Holiday party', people: 'Ana and Lee', body: ' Best night\n\n\n\nof the year ', width: '1200', height: '900',
    photo: new Blob([JPG], { type: 'image/jpeg' }), thumb: new Blob([JPG], { type: 'image/jpeg' }) });
  assert.equal(p.status, 201);
  assert.equal(p.body.kind, 'photo'); assert.equal(p.body.people, 'Ana and Lee'); assert.equal(p.body.width, 1200);
  assert.equal(p.body.body, 'Best night\n\nof the year', 'a photo can carry a note');
  assert.match(p.body.photoUrl, new RegExp('^https://files.test/memories/' + slugB + '/.+\\.jpg$'));
  assert.match(p.body.thumbUrl, /-thumb\.jpg$/);
  assert.equal(memFiles().length, 2);

  assert.equal((await postPhoto(slugB, { kind: 'photo', title: 'no file' })).status, 400);
  assert.equal((await postPhoto(slugB, { kind: 'photo', photo: new Blob([PNG], { type: 'image/jpeg' }) })).status, 400, 'bytes must match the type');
  assert.equal((await postPhoto('no-such-team-' + run, { kind: 'photo', photo: new Blob([JPG], { type: 'image/jpeg' }) })).status, 404);
  assert.equal(memFiles().length, 2, 'refused photos are not stored');

  const list = (await call('GET', `/${slugB}/api/memories`)).body;
  assert.deepEqual(list.map(m => m.kind), ['note', 'photo'], 'oldest first');
  assert.equal(list[0].flagged, undefined, 'visitors don’t see moderation details');
  assert.deepEqual((await call('GET', `/${slugA}/api/memories`)).body, [], 'teams stay apart');
});

test('memories: approval policy and moderation', async () => {
  assert.equal((await call('GET', `/${slugB}/api/memories/settings`)).status, 401);
  assert.equal((await call('GET', `/${slugB}/api/memories/settings`, { pin: '0000' })).status, 401);
  assert.equal((await call('GET', `/${slugB}/api/memories/settings`, { pin: '2222' })).body.eoyPolicy, 'auto');
  assert.equal((await call('PUT', `/${slugB}/api/memories/settings`, { pin: '2222', body: { eoyPolicy: 'post' } })).status, 400);
  assert.equal((await call('PUT', `/${slugB}/api/memories/settings`, { pin: '2222', body: { eoyPolicy: 'pre' } })).body.eoyPolicy, 'pre');

  const held = await call('POST', `/${slugB}/api/memories`, { body: { title: 'Waiting', body: 'Needs a look first' } });
  assert.equal(held.body.status, 'pending');
  const flaggedOne = (await call('PUT', `/${slugB}/api/memories/settings`, { pin: '2222', body: { eoyPolicy: 'auto' } }),
    await call('POST', `/${slugB}/api/memories`, { body: { title: 'Rude', body: 'you are an idiot' } }));
  assert.equal(flaggedOne.body.status, 'pending', 'the filter still holds flagged ones');

  assert.ok(!(await call('GET', `/${slugB}/api/memories`)).body.some(m => m.id === held.body.id), 'waiting ones are off the table');
  const modList = (await call('GET', `/${slugB}/api/memories`, { pin: '2222' })).body;
  assert.equal(modList.find(m => m.id === flaggedOne.body.id).flagged, true);

  assert.equal((await call('PATCH', `/${slugB}/api/memories/${held.body.id}`, { pin: '1111', body: { status: 'approved' } })).status, 401);
  assert.equal((await call('PATCH', `/${slugB}/api/memories/${held.body.id}`, { pin: '2222', body: { status: 'approved' } })).body.status, 'approved');
  assert.ok((await call('GET', `/${slugB}/api/memories`)).body.some(m => m.id === held.body.id));

  // small text fixes
  const id = held.body.id, edit = (body, pin = '2222') => call('PATCH', `/${slugB}/api/memories/${id}`, { pin, body });
  assert.equal((await edit({ title: 'Hacked' }, '1111')).status, 401);
  assert.equal((await edit({ title: '' })).status, 400, 'a note keeps a title');
  assert.equal((await edit({ body: 'x' })).status, 400);
  assert.equal((await edit({ title: 'x'.repeat(81) })).status, 400);
  const e = await edit({ title: ' Worth  the wait ', body: 'Needed a look first\n\n\n\nand got one', author: 'Jo' });
  assert.equal(e.status, 200);
  assert.deepEqual([e.body.title, e.body.body, e.body.author, e.body.status], ['Worth the wait', 'Needed a look first\n\nand got one', 'Jo', 'approved']);
  const pic = (await call('GET', `/${slugB}/api/memories`)).body.find(m => m.kind === 'photo');
  const pe = await call('PATCH', `/${slugB}/api/memories/${pic.id}`, { pin: '2222', body: { title: '', people: 'Sam and Lee', body: '' } });
  assert.equal(pe.status, 200); assert.equal(pe.body.title, ''); assert.equal(pe.body.people, 'Sam and Lee'); assert.equal(pe.body.body, '', 'a photo’s note is optional');
  assert.equal(pe.body.photoUrl, pic.photoUrl, 'the photo stays');

  const photo = (await call('GET', `/${slugB}/api/memories`)).body.find(m => m.kind === 'photo');
  assert.equal((await call('DELETE', `/${slugB}/api/memories/${photo.id}`, { pin: '2222' })).status, 204);
  assert.equal(memFiles().length, 0, 'photo files removed with it');
  assert.equal((await call('DELETE', `/${slugB}/api/memories/${photo.id}`, { pin: '2222' })).status, 404);
});
