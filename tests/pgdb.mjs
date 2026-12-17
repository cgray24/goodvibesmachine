// Test helper: a db.rpc() backed by a plain Postgres with the migration applied, running as
// service_role like the Netlify function does. Set DATABASE_URL to point at it.
import pg from 'pg';

export async function connect(url = process.env.DATABASE_URL || 'postgres://postgres:postgres@localhost:5432/gv') {
  const client = new pg.Client({ connectionString: url });
  await client.connect();
  await client.query('set role service_role');
  return {
    client,
    async rpc(name, args = {}) {
      const keys = Object.keys(args);
      const params = keys.map((k, i) => k + ' => $' + (i + 1)).join(', ');
      const vals = keys.map(k => (args[k] !== null && typeof args[k] === 'object') ? JSON.stringify(args[k]) : args[k]);
      try { return (await client.query('select public.' + name + '(' + params + ') as r', vals)).rows[0].r; }
      catch (e) { throw Object.assign(new Error(e.message), { code: e.code }); }
    },
    end: () => client.end(),
  };
}
