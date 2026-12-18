# Good Vibes Machine

Teams share good thoughts, carried by gumball buddies, and a game-show wheel picks one to read out.

- `/` landing page (create a team)
- `/<team-slug>` the machine: write a good thought
- `/<team-slug>/wheel` the wheel: spin to read one
- `/<team-slug>/memories` Good Vibe Memories (the old `/eoy` address redirects): photos and notes from the year on a holiday table, with a play mode

For contributors and AI agents: start with [AGENTS.md](AGENTS.md) and [STYLE.md](STYLE.md).

Hosted on **Netlify** (static pages + one function), data in **Supabase** (Postgres).

## How it fits together

| Path | What |
| --- | --- |
| `public/` | The pages. `team.html` is the machine, `wheel.html` the wheel, `memories.html` Good Vibe Memories. |
| `netlify/functions/api.mjs` | The API, served at `/api/*` and `/<slug>/api/*`. |
| `netlify/lib/core.mjs` | The API's routes and word filter (no Netlify or Supabase code, so it is easy to test). |
| `supabase/migrations/` | Tables and the `gv_*` database functions. |
| `legacy/` | The original single-team Node server, kept for reference. |

The browser never talks to Supabase. All tables have row level security on with no policies, so the public keys can do nothing. The function uses the service role key, which lives only in Netlify's environment variables, and calls the `gv_*` functions, which check the team's PIN (stored as a bcrypt hash) for every moderator action.

## Setup

### 1. Supabase
1. Create a project at supabase.com.
2. Open **SQL Editor**, paste the contents of each file in `supabase/migrations/` (oldest first), and run it. (Or with the Supabase CLI: `supabase link` then `supabase db push`.)
3. In **Project Settings > API**, copy the **Project URL** and the **secret** key (`sb_secret_...`; older projects call it the service_role key). The publishable/anon key isn't needed.

### 2. Netlify
1. Add a new site from this GitHub repo. Netlify reads `netlify.toml`, so there is no build command to set.
2. In **Site configuration > Environment variables**, add:
   - `SUPABASE_URL` = the Project URL
   - `SUPABASE_SERVICE_ROLE_KEY` = the secret (service_role) key (keep this secret; never put it in a page)
3. Deploy. Check `https://<your-site>/api/health` returns `{"ok":true}`.

Then open your site, press **CREATE YOUR TEAM**, and you're live.

## Running a team

- **Moderator station:** on the machine, open the menu and press **MODERATOR**, then enter the team PIN. From there you can:
  - choose what happens to new thoughts: publish all, hold all for review, or publish but hold what the word filter flags
  - approve, hide or delete thoughts (WAITING / LIVE / HIDDEN tabs)
  - close or open **entries** (closed = nobody can add thoughts; the pile and wheel keep working)
  - change the team name and PIN, and upload a logo (or paste a link to one)
- **No PIN reset yet.** If a team loses its PIN, reset it in Supabase's SQL editor:
  `update teams set pin_hash = extensions.crypt('NEWPIN', extensions.gen_salt('bf', 8)) where slug = 'the-team';`
- **Good Vibe Memories** (`/<team>/memories`): anyone can add a photo (JPG, PNG, WebP, or HEIC from an iPhone, converted in the browser; optional title, who's in it and a note shown as a sticky beside it) or a note (title, note, optional name). The gear (bottom right) opens its own moderator station with the same PIN: new memories go on the table right away (the word filter still holds flagged ones) or wait for approval. **PLAY** (top left) shows one memory at a time, full screen; **+ ADD** shows a QR code to the page. Photos are shrunk in the browser and stored in the public `memories` bucket (created on first upload).
- **Moderator lockout:** 10 wrong PINs for a team within an hour lock its moderator station for an hour (everything else keeps working). To unlock early:
  `update teams set mod_locked_until = null, mod_fails = 0, mod_fail_since = null where slug = 'the-team';`
- **App admin (`/admin`):** settings across all teams, for app admins only. Nothing links to it. It has a list of every team with its numbers (thoughts, live, waiting, hidden, this week, last activity) and the **word filter** used for every team. Sign-in uses Supabase Auth (email + password), handled by the server so the page never talks to Supabase. To add an admin:
  1. Supabase dashboard > **Authentication > Users > Add user**: their email and a password, with **Auto Confirm User** on.
  2. SQL Editor: `insert into public.app_admins (email) values ('someone@example.com');` (lowercase)
  To remove one, delete the row (and the user, if you like). Turning off **Allow new users to sign up** under Authentication > Sign In / Providers is a good idea: nobody else needs an account, and an account that isn't in `app_admins` can't get in anyway.
- **Wheel on a TV or Korbyt screen:** `https://<your-site>/<team>/wheel?auto=15` spins by itself after 15 seconds idle.

## API

| Call | Who | What |
| --- | --- | --- |
| `GET /api/slug?slug=x` | anyone | Is that address free? |
| `POST /api/teams` `{name, slug, pin, logoUrl?}` | anyone | Create a team. New teams start with 6 sample thoughts. |
| `GET /<slug>/api/team` | anyone | `{slug, name, logoUrl, locked}` |
| `GET /<slug>/api/notes` | anyone | Approved thoughts; waiting ones with text blank; rejected left out. With the PIN: everything. |
| `POST /<slug>/api/notes` `{text, buddyId}` | anyone | 3 to 140 characters. Refused (423) when the team is locked. |
| `PATCH /<slug>/api/notes/:id` `{status?, text?}` | moderator | `approved`, `pending` or `rejected`; `text` fixes a typo (3 to 140 characters) |
| `DELETE /<slug>/api/notes/:id` | moderator | |
| `GET` / `PUT /<slug>/api/settings` `{policy?, pin?, locked?, logoUrl?, name?}` | moderator | |
| `GET /<slug>/api/memories` | anyone | Approved photos and notes, oldest first. With the PIN: everything. |
| `POST /<slug>/api/memories` | anyone | Note: JSON `{kind:'note', title, body, author?}`. Photo: multipart form `kind=photo`, `title?`, `people?`, `width?`, `height?`, `photo` and `thumb` files (JPG, PNG or WebP, 4 MB together). Up to 500 per team. |
| `PATCH` / `DELETE /<slug>/api/memories/:id` | moderator | PATCH `{status?, title?, body?, people?, author?}`: status `approved`, `pending` or `rejected`, or fix the text. Delete also removes the photo files. |
| `GET` / `PUT /<slug>/api/memories/settings` `{eoyPolicy}` | moderator | `auto` (add right away, hold flagged) or `pre` (hold everything) |
| `POST /<slug>/api/logo` (raw image body) | moderator | PNG, JPG, WebP or SVG up to 2 MB. Stored in the public `logos` bucket in Supabase Storage (created on first upload); a new upload replaces the old file. |
| `POST /api/admin/login` `{email, password}` | anyone | Supabase Auth sign-in; only emails in `app_admins` get a token. 10 tries a minute per address. |
| `GET /api/admin/me` | app admin | `{email}` |
| `GET /api/admin/teams` | app admin | Every team with its numbers, plus totals. |
| `GET` / `PUT /api/admin/blocklist` `{words}` | app admin | The word filter for every team (up to 1,000 words or phrases, 40 characters each). |

Moderator calls send the PIN in the `x-mod-pin` header; app admin calls send `Authorization: Bearer <token>`. Policies: `auto` publishes but holds what the filter flags, `pre` holds everything for review, `post` publishes everything. Rate limits: 12 posts a minute per address, 40 moderator calls a minute per address and team, 5 new teams a minute per address.

## Tests

The tests run the real API code against a local Postgres with the migration applied:

```
npm install
for f in supabase/migrations/*.sql; do psql "$DATABASE_URL" -f "$f"; done   # needs roles anon, authenticated, service_role
DATABASE_URL=postgres://... npm test
DATABASE_URL=postgres://... node tests/dev-server.mjs   # the site on http://localhost:8888
# /admin locally: add admin@example.com to app_admins, sign in with password good-vibes (or set ADMIN_EMAIL / ADMIN_PASSWORD)
```
