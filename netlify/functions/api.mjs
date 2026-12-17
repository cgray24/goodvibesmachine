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

export default async (req, context) => {
  let conn;
  try { conn = db(); } catch (e) { console.error(e.message); return Response.json({ error: 'The server isn’t set up yet.' }, { status: 500 }); }
  return handle(req, { db: conn, ip: context.ip || '' });
};

export const config = { path: ['/api/*', '/:slug/api/*'] };
