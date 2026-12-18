# AGENTS.md: Good Vibes Machine

Read this before changing anything. For the look and feel, read [STYLE.md](STYLE.md) too.

## What this is

A team social game for sharing good news. Each team gets its own machine:

- **The machine** (`/<team>`): teammates pick a gumball **buddy** and write a short good thought (3 to 140 characters). After DISPENSE, a ride animation follows the gumball through the machine into **the pile**, where anyone can tap a gumball to read it.
- **The wheel** (`/<team>/wheel`): a game-show wheel of buddies for a TV or meeting. Spin it, the buddy you land on breaks out of its glass and reads a thought. **+ ADD** (top right) opens "Add a Good Thought" with a QR code to the team's pile so people in the room can add one from their phone. Each screen cycles through every thought before repeating (kept per screen in localStorage); this is intended.
- **Good Vibe Memories** (`/<team>/memories`; the old `/<team>/eoy` 301-redirects there): a holiday version of the show. Teammates add a **photo** (optional title, optional "who's in the photo", optional note that sits beside it on the table as a sticky note and next to it in the close-up) or a **note** (title, note, optional "submitted by"). A new memory pops up big, then zooms down onto **the table** (plaid tablecloth, snow, string of lights, holly). Everything is laid out to fit on the table at once (`computeLayout`), so items get small as the table fills; they only need to be tappable. Tapping one opens a close-up: photos as a polaroid (title on top, who's in it at the bottom, handwritten), notes on lined paper. **PLAY** (top left) lifts each memory off the table in turn, holds it (7 s for photos, longer for long notes), puts it back and moves on (on a big landscape screen, two photos in a row that have no note go up side by side, `canPair`); it asks for full screen (skip with `?nofs=1`). **+ ADD** (top right) is the "Share a Memory" QR sheet. The gear (bottom right) opens a separate moderator station with the team PIN: WAITING/LIVE/HIDDEN, EDIT to fix the text (title, note, who's in it, submitted by, a photo's note; not the photo), plus one setting, add right away (`auto`, the filter still holds flagged ones) or hold for approval (`pre`). `window.eoy` is a test hook (`state` incl. `shown` = 1 or 2, `open(i)`, `close`, `play`, `stop`).
- **The landing page** (`/`): "Create your team" and "Already have a team?".
- **App admin** (`/admin`, not linked anywhere): for the people who run the whole app. Supabase Auth email + password; only emails in `app_admins` get in. Tabs: **Teams** (totals and every team with its numbers, search and sort) and **Word filter** (edit the list every team uses, with a "try a thought" box). More admin features will land here.

Live site: https://goodvibesmachine.netlify.app (Netlify, deploys `main`). Data: Supabase (Postgres + Storage).

## Teams and moderation

- A team has a **name**, an **address** (slug, chosen at creation, 3 to 32 of `a-z 0-9 -`, no `--`, not reserved), a **moderator PIN** (4 to 12 characters, bcrypt-hashed in the database) and an optional **logo**.
- The PIN is the only admin credential for now. There's no PIN reset in the UI; see README for the SQL. Supabase Auth may replace it later.
- In the **moderator station** (MODERATOR button on the machine), with the PIN:
  - New-thought policy: `auto` publish but hold what the filter flags (default), `pre` hold everything for review, `post` publish everything.
  - Review tabs WAITING / LIVE / HIDDEN: approve, hide (`rejected`), edit (fix a typo in the text), delete.
  - **Entries** open or closed. Closed: the API refuses new thoughts with 423 and the machine shows a "closed" note; the pile and wheel keep working.
  - Change name, PIN, logo (upload a file or paste a link). LOGOUT (next to close) signs out.
  - Layout: two tabs, **Thoughts** (help text + WAITING/LIVE/HIDDEN filters + list) and **Settings** (Name, Logo, Thought entries Open/Closed, New thoughts policy, Change PIN).
  - Opened from the gear button bottom-right on the machine: straight to the station if this tab is logged in, otherwise the PIN prompt.
- Word filter: the word list lives in the database (`app_settings` key `blocklist`), edited on `/admin`; the server caches it for a minute. Spam rules (links, emails, long digit runs, repeated characters) are in `flagged()` in `netlify/lib/core.mjs`, with `BLOCKLIST` there as the fallback if the database list can't be read. The machine page keeps its own copy for offline mode, and `/admin` has a copy of `flagged()` for its "try a thought" box; keep the rules the same.
- New teams start with 6 sample thoughts (`sample: true`) so the wheel has something to spin.

## Architecture

```
public/                  static site (Netlify publish dir)
  index.html             landing page: create team, find team
  admin.html             app admin (served at /admin): sign in, teams + stats, word filter
  team.html              the machine (served at /:slug)
  wheel.html             the wheel (served at /:slug/wheel)
  memories.html          Good Vibe Memories (served at /:slug/memories; /:slug/eoy redirects); plain HTML/CSS/DOM, no canvas art
  qrcode.js              QR code generator (qrcode-generator 2.0.4, MIT, Kazuhiko Arase) used by the wheel's + ADD sheet
  gv-team.js             shared by machine + wheel: loads the team, tab title, logo, "No team here" card
  gv-heic.js             HEIC/HEIF (iPhone, Mac) photos -> JPEG in the browser before upload; used by memories photos and both logo uploads
  vendor/heic-to.js      the converter gv-heic.js loads on demand (heic-to 1.6.7 + libheif, LGPL-3.0, unmodified; ~3 MB, only fetched for a HEIC file)
  fonts/                 GVDisplay, GVCond, GVUI (woff2; also embedded as base64 in team.html and wheel.html);
                         Caveat-500/700 = GVHand, the handwriting on memories.html (SIL OFL, Caveat-OFL.txt)
netlify/functions/api.mjs  the only server code: Supabase client, Storage adapter, routes /api/* and /:slug/api/*
netlify/lib/core.mjs     all API logic, no Netlify/Supabase imports (so it is testable)
supabase/migrations/     tables, RLS, gv_* SQL functions
tests/                   API tests + a local stand-in for Netlify (dev-server.mjs)
legacy/                  the original single-team Node server, reference only; don't build on it
netlify.toml             publish dir, function dir, /:slug and /:slug/wheel rewrites
```

### Security model (keep it)

- The browser **never** talks to Supabase. No anon/publishable key in any page.
- Every table has RLS on with **no policies**; `anon` and `authenticated` can do nothing.
- The function uses the **secret / service_role key** (`SUPABASE_SERVICE_ROLE_KEY`) and calls only `gv_*` functions, which are `security definer` and granted to `service_role` only.
- Every moderator action re-checks the PIN **inside the database** (`gv_team_for_mod`). Pages send it in the `x-mod-pin` header and keep it in sessionStorage for that tab only.
- Rate limits (table `rate_hits`): 12 posts/min per IP, 40 moderator calls/min per IP and team, 5 team creations/min per IP, 60 slug checks/min.
- Year-long photos (`POST /:slug/api/memories`, multipart): HEIC photos are converted to JPEG in the browser first (`gv-heic.js`; Safari opens them directly, other browsers load the converter); the page shrinks each photo to 1800 px plus a 480 px thumbnail (JPEG) before sending; the server accepts JPG/PNG/WebP up to 4 MB together, checks magic bytes, stores them at `memories/<slug>/<stamp>.jpg` (+ `-thumb`) in a public bucket created on first upload, and removes them if the insert fails or the memory is deleted. 10 posts/min per IP, 500 memories per team.
- **Moderator lockout:** every PIN try goes through `gv_mod_attempt` first (in `core.mjs`, `modGate`). 10 wrong PINs for a team within an hour, from any address, lock that team's moderator station for an hour, even with the right PIN (403). Visitors, the pile and the wheel keep working. A tab whose kept PIN gets a 401/403 signs itself out. Unlock early with the SQL in README.
- Logo uploads: PIN checked before the body is read; PNG/JPG/WebP/SVG ≤ 2 MB; magic bytes verified; SVGs with scripts, event handlers or embeds refused. Stored at `logos/<slug>/logo-<time>.<ext>` in a public bucket the function creates on first upload; older files for the team are deleted.
- **App admin auth:** the page posts email + password to `/api/admin/login`; the function signs in with Supabase Auth on a fresh client (never the shared database client, so its service-role session is untouched) and returns the access token. The page keeps it in sessionStorage and sends `Authorization: Bearer`. Every admin call re-verifies the token with Supabase (`auth.getUser`) and the email against `app_admins` (`gv_admin_check`, also inside each `gv_admin_*` function). `handle()` takes an `auth` adapter (`signIn`, `user`) so tests and `dev-server.mjs` use a fake.
- Errors from SQL use `gv:<status>:<message>`; `core.mjs` turns them into HTTP responses. Messages are shown to users, so write them as friendly sentences.

### API

See the table in README.md. Pages call `API_BASE + '/api/...'` where `API_BASE = '/' + slug`; the function maps `/:slug/api/*`. Function routes win over the `netlify.toml` rewrites.

### Pages

- `team.html` and `wheel.html` came from a build (`build.py` in a separate "motion-studio" repo) and are large single files with canvas art. **They are now edited directly here**; there's no build step. Make small, targeted edits and keep the shared art in sync (the buddy art block in team.html is a copy of the wheel's).
- Both still work when opened as a local file (`file://`): they fall back to localStorage ("THIS BROWSER ONLY"). Don't break that.
- The wheel's game art is a fixed 1080×1920 canvas (`#c`) centered on screen; a second full-screen canvas (`#bg`, `renderOuter`) carries the same sunburst, vignette, sparkles and reveal spotlight out to the screen edges. Keep `drawStage`/`drawSpot` shared so the two line up.
- `window.gm` in team.html is a test hook: `gm.freeze()`, `gm.step(seconds)`, `gm.state()`. Use it to step the ride animation frame by frame (ride timing constants: `RIDE`, `INTRO`).

## Setup (already done for production)

1. Supabase: run `supabase/migrations/*.sql` in the SQL Editor (in order).
2. Netlify: publish dir `public`, no build command, base dir blank. Env vars `SUPABASE_URL` and `SUPABASE_SERVICE_ROLE_KEY` (the **secret** `sb_secret_...` key).
3. Deploys come from `main`. Deploy previews are behind Netlify login.

## Working on it

- **Tests:** `npm install`, then with a local Postgres that has the migration applied and roles `anon`, `authenticated`, `service_role`: `DATABASE_URL=postgres://... npm test`. Tests call the real `handle()` against Postgres with a fake Storage.
- **Run locally:** `DATABASE_URL=... node tests/dev-server.mjs` serves the site at http://localhost:8888 with the same routes as Netlify and in-memory logo storage.
- **Check UI changes in a real browser** (Playwright/Chromium) at desktop and phone widths before opening a PR. Screenshots catch layout problems the tests can't.
- Schema changes: add a **new** migration file; don't edit an applied one. Keep migrations idempotent (`if not exists`, `create or replace`).
- Branch, PR to `main`, assign `cgray24`. Chris merges (or asks for the merge).

## Decisions log

- 2026-12-17: Moved from single-team Node server to Netlify + Supabase, multi-team by slug. PIN as simple admin password for now.
- 2026-12-17: Wheel keeps per-screen no-repeat cycling.
- 2026-12-17: Logos can be uploaded into Supabase Storage (free plan is enough) or linked.
- 2026-12-17: Fixed the ride drawing track past the tunnel exit; team badge hides during the ride.
- 2026-12-17: Moderator station split into Thoughts / Settings tabs; Sound + gear moved bottom-left; team badge top center; add-thought panel trimmed so it doesn't scroll.
- 2026-12-17: Gear moved to bottom-right on the machine (Sound stays bottom-left). Wheel got a + ADD button with a QR sheet to the team's pile.
- 2026-12-17: Wheel stage background fills any screen size; the wheel itself stays a centered 9:16 canvas.
- 2026-12-18: Added Good Vibes All Year Long (`/:slug/eoy`): photos and notes on a Christmas table, close-ups, play mode, QR sheet, its own add-right-away / hold-for-approval setting (`teams.eoy_policy`). Not linked from the other pages yet.
- 2026-12-18: Moderator lockout after 10 wrong PINs (1 hour). PIN length stays 4 to 12 for now; more hardening (CSP, longer PINs) maybe after the trial.
- 2026-12-18: Added `/admin` for app admins (Supabase Auth, allowlist in `app_admins`): team list with stats and the word filter, now stored in the database.
- 2026-12-18: Year-long page renamed Good Vibe Memories and moved to `/:slug/memories` (`eoy.html` → `memories.html`; `eoy_policy`, `gv-eoy-local` and `window.eoy` keep their names). Moderators can edit the text of thoughts and memories (`gv_edit_note`, `gv_edit_memory`). Title snow is small caps on G, V, M; each bulb's glow is a radial gradient centered on the glass. HEIC photos and logos are converted to JPEG in the browser (server still stores only JPG/PNG/WebP/SVG). Photos can carry an optional note (`body`, up to 600): a sticky on the polaroid's corner on the table, beside it (or under it on narrow screens) in the close-up.
