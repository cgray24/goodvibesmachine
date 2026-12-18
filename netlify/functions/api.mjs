// Netlify function: the whole Good Vibes API. Needs SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY
// in the site's environment variables. The service key never leaves the server.
import { createClient } from '@supabase/supabase-js';
import { handle } from '../lib/core.mjs';

let client;
function db() {
  if (!client) {
    const url = process.env.SUPABASE_URL, key = process.env.SUPABASE_SERVICE_ROLE_KEY;
    if (!url || !key) throw new Error('Set SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY in Netlify.');
    client = createClient(url, key, { auth: { persistSession: false, autoRefreshToken: false } });
  }
  return {
    async rpc(name, args) {
      const { data, error } = await client.rpc(name, args);
      if (error) throw Object.assign(new Error(error.message), { code: error.code });
      return data;
    },
  };
}

// Team logos and year-long photos live in public Supabase Storage buckets, one folder per team.
// Each bucket is created the first time someone uploads, so there's nothing to set up by hand.
const BUCKETS = {
  logos: { public: true, fileSizeLimit: 2 * 1024 * 1024, allowedMimeTypes: ['image/png', 'image/jpeg', 'image/webp', 'image/svg+xml'] },
  memories: { public: true, fileSizeLimit: 4 * 1024 * 1024, allowedMimeTypes: ['image/png', 'image/jpeg', 'image/webp'] },
};
const bucketReady = {};
function ensureBucket(name) {
  bucketReady[name] ||= (async () => {
    const { error } = await client.storage.getBucket(name);
    if (!error) return;
    const made = await client.storage.createBucket(name, BUCKETS[name]);
    if (made.error && !/exist/i.test(made.error.message)) throw new Error(made.error.message);
  })().catch(e => { bucketReady[name] = null; throw e; });
  return bucketReady[name];
}
const storage = {
  async upload(path, bytes, contentType, bucket = 'logos') {
    await ensureBucket(bucket);
    const { error } = await client.storage.from(bucket).upload(path, bytes, { contentType, upsert: true, cacheControl: '31536000' });
    if (error) throw new Error(error.message);
    return client.storage.from(bucket).getPublicUrl(path).data.publicUrl;
  },
  async remove(paths, bucket = 'logos') {
    if (!paths.length) return;
    const r = await client.storage.from(bucket).remove(paths);
    if (r.error) throw new Error(r.error.message);
  },
  async removeOthers(folder, keep) {
    const { data, error } = await client.storage.from('logos').list(folder, { limit: 100 });
    if (error) throw new Error(error.message);
    const old = (data || []).map(f => folder + '/' + f.name).filter(p => p !== keep);
    if (old.length) { const r = await client.storage.from('logos').remove(old); if (r.error) throw new Error(r.error.message); }
  },
};

// App admin sign-in with Supabase Auth, done here so the browser still never talks to Supabase.
// A fresh client each time: signing in must not change the session of the shared database client.
const authClient = () => createClient(process.env.SUPABASE_URL, process.env.SUPABASE_SERVICE_ROLE_KEY,
  { auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false } });
const auth = {
  async signIn(email, password) {
    const { data, error } = await authClient().auth.signInWithPassword({ email, password });
    if (error || !data?.session) return null;
    return { token: data.session.access_token, email: String(data.user.email || '').toLowerCase(), expiresAt: data.session.expires_at * 1000 };
  },
  async user(token) {
    const { data, error } = await authClient().auth.getUser(token);
    return error || !data?.user?.email ? null : data.user.email.toLowerCase();
  },
};

export default async (req, context) => {
  let conn;
  try { conn = db(); } catch (e) { console.error(e.message); return Response.json({ error: 'The server isn’t set up yet.' }, { status: 500 }); }
  return handle(req, { db: conn, storage, auth, ip: context.ip || '' });
};

export const config = { path: ['/api/*', '/:slug/api/*'] };
