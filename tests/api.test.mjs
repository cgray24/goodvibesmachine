// API tests against a real Postgres with the migration applied (see tests/README.md).
//   DATABASE_URL=postgres://... npm test
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { handle, flagged, logoProblem } from '../netlify/lib/core.mjs';
import { connect } from './pgdb.mjs';

let db, ipN = 0;
// Stand-in for Supabase Storage.
const files = new Map();
const storage = {
  async upload(path, bytes, type) { files.set(path, { bytes, type }); return 'https://files.test/logos/' + path; },
  async removeOthers(folder, keep) { for (const k of [...files.keys()]) if (k.startsWith(folder + '/') && k !== keep) files.delete(k); },
};
const run = Date.now().toString(36);
const slugA = 'team-a-' + run, slugB = 'team-b-' + run;

before(async () => { db = await connect(); });
after(async () => {
  await db.client.query('reset role');
  await db.client.query("delete from public.teams where slug like '%-" + run + "'");
  await db.client.query("delete from public.rate_hits");
  await db.end();
});

// Each call gets its own address unless one is given, so rate limits don't trip by accident.
async function call(method, path, { body, pin, ip, raw, type } = {}) {
  const headers = { 'content-type': type || 'application/json' };
  if (pin) headers['x-mod-pin'] = pin;
  const req = new Request('https://gv.test' + path, { method, headers, body: raw !== undefined ? raw : body === undefined ? undefined : JSON.stringify(body) });
  const res = await handle(req, { db, storage, ip: ip || 'ip' + (++ipN) });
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
  const tries = [];
  for (let i = 0; i < 42; i++) tries.push((await call('GET', `/${slugB}/api/settings`, { ip: 'guesser', pin: String(1000 + i) })).status);
  assert.equal(tries.at(-1), 429);
});

test('the browser keys can read and call nothing', async () => {
  for (const role of ['anon', 'authenticated']) {
    await db.client.query('reset role'); await db.client.query('set role ' + role);
    await assert.rejects(db.client.query('select * from public.teams'), /permission denied/);
    await assert.rejects(db.client.query('select * from public.notes'), /permission denied/);
    await assert.rejects(db.client.query("select public.gv_get_team('x')"), /permission denied/);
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
