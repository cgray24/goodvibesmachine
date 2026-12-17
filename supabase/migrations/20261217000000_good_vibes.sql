-- Good Vibes Machine: teams, their vibes, and a small rate-limit table.
--
-- Access model: the browser never talks to the database. Every table has row level security
-- turned on with no policies, so the anon and authenticated keys can read and write nothing.
-- The Netlify function uses the service_role key and calls only the gv_* functions below,
-- which are granted to service_role alone. Each function that changes a team checks its PIN.

create schema if not exists extensions;
create extension if not exists pgcrypto with schema extensions;

/* ------------------------------------------------------------------ tables */

create table if not exists public.teams (
  id          uuid primary key default gen_random_uuid(),
  slug        text not null unique
              check (slug ~ '^[a-z0-9](?:[a-z0-9-]{1,30}[a-z0-9])$' and slug !~ '--'),
  name        text not null check (char_length(name) between 2 and 60),
  pin_hash    text not null,
  logo_url    text check (logo_url is null or (logo_url ~* '^https?://' and char_length(logo_url) <= 500)),
  -- auto: publish, but hold what the filter flags.  pre: hold everything.  post: publish everything.
  policy      text not null default 'auto' check (policy in ('auto', 'pre', 'post')),
  locked      boolean not null default false,          -- true: no new vibes accepted
  created_at  timestamptz not null default now()
);

create table if not exists public.notes (
  id          text primary key default ('th_' || gen_random_uuid()),
  team_id     uuid not null references public.teams(id) on delete cascade,
  buddy_id    text not null check (buddy_id in ('speckles', 'bubbles', 'zest', 'breeze', 'pip', 'mallow')),
  text        text not null check (char_length(text) between 3 and 140),
  status      text not null check (status in ('approved', 'pending', 'rejected')),
  flagged     boolean not null default false,          -- the word/spam filter caught it
  cheers      integer not null default 0,
  sample      boolean not null default false,
  created_at  timestamptz not null default now()
);
create index if not exists notes_team_created on public.notes (team_id, created_at desc);

create table if not exists public.rate_hits (
  key  text not null,
  at   timestamptz not null default now()
);
create index if not exists rate_hits_key_at on public.rate_hits (key, at);

alter table public.teams     enable row level security;
alter table public.notes     enable row level security;
alter table public.rate_hits enable row level security;
revoke all on public.teams, public.notes, public.rate_hits from anon, authenticated;

/* ------------------------------------------------------------------ helpers */

-- Slugs that would collide with the site's own paths.
create or replace function public.gv_reserved_slug(p_slug text) returns boolean
language sql immutable as $$
  select lower(p_slug) = any (array['api', 'wheel', 'new', 'create', 'admin', 'team', 'teams', 'app', 'assets',
    'static', 'public', 'login', 'logout', 'signup', 'settings', 'help', 'about', 'privacy', 'terms', 'index',
    'favicon', 'robots', 'sitemap', 'netlify', 'supabase', 'www'])
$$;

-- What the browser sees of a team.
create or replace function public.gv_team_json(t public.teams) returns jsonb
language sql stable as $$
  select jsonb_build_object('slug', t.slug, 'name', t.name, 'logoUrl', t.logo_url, 'locked', t.locked)
$$;

-- A vibe in the shape the pages already use. Moderators see everything; others see waiting
-- vibes with their text blanked, and never see rejected ones (filtered by the caller).
create or replace function public.gv_note_json(n public.notes, p_full boolean) returns jsonb
language sql stable as $$
  select jsonb_build_object(
    'id', n.id, 'buddyId', n.buddy_id, 'char', n.buddy_id, 'status', n.status,
    'text', case when p_full or n.status = 'approved' then n.text else '' end,
    'cheers', n.cheers, 'sample', n.sample,
    'at', case when n.sample then null else (extract(epoch from n.created_at) * 1000)::bigint end)
  || case when p_full then jsonb_build_object('flagged', n.flagged) else '{}'::jsonb end
$$;

-- Raise a message the function turns into an HTTP status: 'gv:<status>:<text>'.
create or replace function public.gv_fail(p_status int, p_msg text) returns void
language plpgsql as $$
begin
  raise exception using message = 'gv:' || p_status || ':' || p_msg, errcode = 'P0001';
end $$;

create or replace function public.gv_team_by_slug(p_slug text) returns public.teams
language plpgsql stable set search_path = public as $$
declare t public.teams;
begin
  select * into t from public.teams where slug = lower(p_slug);
  if not found then perform public.gv_fail(404, 'No team at that address.'); end if;
  return t;
end $$;

create or replace function public.gv_pin_ok(t public.teams, p_pin text) returns boolean
language sql stable set search_path = public, extensions as $$
  select coalesce(p_pin, '') <> '' and t.pin_hash = extensions.crypt(p_pin, t.pin_hash)
$$;

-- The team, if the PIN matches; otherwise a 401.
create or replace function public.gv_team_for_mod(p_slug text, p_pin text) returns public.teams
language plpgsql stable set search_path = public as $$
declare t public.teams := public.gv_team_by_slug(p_slug);
begin
  if not public.gv_pin_ok(t, p_pin) then perform public.gv_fail(401, 'That PIN didn’t match.'); end if;
  return t;
end $$;

create or replace function public.gv_check_pin_format(p_pin text) returns void
language plpgsql immutable as $$
begin
  if p_pin is null or char_length(trim(p_pin)) not between 4 and 12 then
    perform public.gv_fail(400, 'A PIN needs 4 to 12 characters.');
  end if;
end $$;

create or replace function public.gv_check_logo(p_url text) returns text
language plpgsql immutable as $$
declare u text := nullif(trim(coalesce(p_url, '')), '');
begin
  if u is not null and (u !~* '^https?://[^\s/]+' or char_length(u) > 500) then
    perform public.gv_fail(400, 'The logo needs to be a web address starting with https://');
  end if;
  return u;
end $$;

/* ------------------------------------------------------------------ API */

-- Sliding one-minute window. Returns true when the caller is over the limit.
create or replace function public.gv_rate_limited(p_key text, p_max int) returns boolean
language plpgsql security definer set search_path = public as $$
declare n int;
begin
  delete from public.rate_hits where key = p_key and at < now() - interval '1 minute';
  select count(*) into n from public.rate_hits where key = p_key;
  if n >= p_max then return true; end if;
  insert into public.rate_hits (key) values (p_key);
  -- now and then, sweep everyone's old hits
  if random() < 0.02 then delete from public.rate_hits where at < now() - interval '5 minutes'; end if;
  return false;
end $$;

create or replace function public.gv_slug_status(p_slug text) returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare s text := lower(trim(coalesce(p_slug, '')));
begin
  if s !~ '^[a-z0-9](?:[a-z0-9-]{1,30}[a-z0-9])$' or s ~ '--' then
    return jsonb_build_object('slug', s, 'available', false,
      'reason', 'Use 3 to 32 lowercase letters, numbers and single dashes.');
  end if;
  if public.gv_reserved_slug(s) or exists (select 1 from public.teams where slug = s) then
    return jsonb_build_object('slug', s, 'available', false, 'reason', 'That address is taken.');
  end if;
  return jsonb_build_object('slug', s, 'available', true);
end $$;

create or replace function public.gv_create_team(p_slug text, p_name text, p_pin text, p_logo_url text default null)
returns jsonb language plpgsql security definer set search_path = public, extensions as $$
declare
  st jsonb := public.gv_slug_status(p_slug);
  nm text := regexp_replace(trim(coalesce(p_name, '')), '\s+', ' ', 'g');
  logo text := public.gv_check_logo(p_logo_url);
  t public.teams;
begin
  if not (st->>'available')::boolean then perform public.gv_fail(409, st->>'reason'); end if;
  if char_length(nm) not between 2 and 60 then perform public.gv_fail(400, 'A team name is 2 to 60 characters.'); end if;
  perform public.gv_check_pin_format(p_pin);

  insert into public.teams (slug, name, pin_hash, logo_url)
  values (st->>'slug', nm, extensions.crypt(trim(p_pin), extensions.gen_salt('bf', 8)), logo)
  returning * into t;

  -- Six sample vibes so the wheel has something to spin on day one. Moderators can delete them.
  insert into public.notes (team_id, buddy_id, text, status, sample, created_at)
  select t.id, b, x, 'approved', true, now() - (i || ' seconds')::interval
  from (values
    (1, 'speckles', 'My dog figured out how to open the treat jar and looked so proud of himself!'),
    (2, 'bubbles', 'The person ahead of me in the drive-thru paid for my morning coffee today.'),
    (3, 'zest', 'I finally hit submit on a project I have been procrastinating on for three months!'),
    (4, 'breeze', 'Took a 20-minute walk without my phone and watched the sun come out after rain.'),
    (5, 'pip', 'I got the job offer I have been interviewing for all month!!'),
    (6, 'mallow', 'My grandma called just to tell me she was thinking about me and loved me.')
  ) as s(i, b, x);

  return public.gv_team_json(t);
end $$;

create or replace function public.gv_get_team(p_slug text) returns jsonb
language sql stable security definer set search_path = public as $$
  select public.gv_team_json(public.gv_team_by_slug(p_slug))
$$;

-- Everyone gets approved vibes in full and waiting ones blanked; a correct PIN gets everything.
create or replace function public.gv_list_notes(p_slug text, p_pin text default null) returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare
  t public.teams := public.gv_team_by_slug(p_slug);
  mod boolean := public.gv_pin_ok(t, p_pin);
begin
  return coalesce((
    select jsonb_agg(public.gv_note_json(n, mod) order by n.created_at desc)
    from (select * from public.notes
          where team_id = t.id and (mod or status <> 'rejected')
          order by created_at desc limit 2000) n), '[]'::jsonb);
end $$;

-- p_flagged comes from the filter in the function (same rules the pages use).
create or replace function public.gv_add_note(p_slug text, p_text text, p_buddy text, p_flagged boolean)
returns jsonb language plpgsql security definer set search_path = public as $$
declare
  t public.teams := public.gv_team_by_slug(p_slug);
  txt text := regexp_replace(trim(coalesce(p_text, '')), '\s+', ' ', 'g');
  st text;
  n public.notes;
begin
  if t.locked then perform public.gv_fail(423, 'This machine is closed to new thoughts right now.'); end if;
  if char_length(txt) not between 3 and 140 then perform public.gv_fail(400, 'A good thought is 3 to 140 characters.'); end if;
  st := case t.policy when 'pre' then 'pending' when 'post' then 'approved'
                      else case when p_flagged then 'pending' else 'approved' end end;
  insert into public.notes (team_id, buddy_id, text, status, flagged)
  values (t.id, lower(p_buddy), txt, st, coalesce(p_flagged, false)) returning * into n;
  return public.gv_note_json(n, true);       -- the writer gets their own text back, even when it waits
end $$;

create or replace function public.gv_get_settings(p_slug text, p_pin text) returns jsonb
language sql stable security definer set search_path = public as $$
  select public.gv_team_json(t) || jsonb_build_object('policy', t.policy)
  from public.gv_team_for_mod(p_slug, p_pin) t
$$;

-- p_patch keys, all optional: policy, pin, locked, logoUrl, name.
create or replace function public.gv_update_settings(p_slug text, p_pin text, p_patch jsonb)
returns jsonb language plpgsql security definer set search_path = public, extensions as $$
declare t public.teams := public.gv_team_for_mod(p_slug, p_pin);
begin
  if p_patch ? 'policy' then
    if coalesce(p_patch->>'policy', '') not in ('auto', 'pre', 'post') then perform public.gv_fail(400, 'Unknown policy.'); end if;
    t.policy := p_patch->>'policy';
  end if;
  if p_patch ? 'pin' then
    perform public.gv_check_pin_format(p_patch->>'pin');
    t.pin_hash := extensions.crypt(trim(p_patch->>'pin'), extensions.gen_salt('bf', 8));
  end if;
  if p_patch ? 'locked' then
    if jsonb_typeof(p_patch->'locked') <> 'boolean' then perform public.gv_fail(400, 'Locked is true or false.'); end if;
    t.locked := (p_patch->>'locked')::boolean;
  end if;
  if p_patch ? 'logoUrl' then t.logo_url := public.gv_check_logo(p_patch->>'logoUrl'); end if;
  if p_patch ? 'name' then
    t.name := regexp_replace(trim(coalesce(p_patch->>'name', '')), '\s+', ' ', 'g');
    if char_length(t.name) not between 2 and 60 then perform public.gv_fail(400, 'A team name is 2 to 60 characters.'); end if;
  end if;
  update public.teams set policy = t.policy, pin_hash = t.pin_hash, locked = t.locked, logo_url = t.logo_url, name = t.name
  where id = t.id;
  return public.gv_team_json(t) || jsonb_build_object('policy', t.policy);
end $$;

create or replace function public.gv_set_note_status(p_slug text, p_pin text, p_id text, p_status text)
returns jsonb language plpgsql security definer set search_path = public as $$
declare t public.teams := public.gv_team_for_mod(p_slug, p_pin); n public.notes;
begin
  if coalesce(p_status, '') not in ('approved', 'pending', 'rejected') then perform public.gv_fail(400, 'Unknown status.'); end if;
  update public.notes set status = p_status where id = p_id and team_id = t.id returning * into n;
  if not found then perform public.gv_fail(404, 'Not found.'); end if;
  return public.gv_note_json(n, true);
end $$;

create or replace function public.gv_delete_note(p_slug text, p_pin text, p_id text)
returns void language plpgsql security definer set search_path = public as $$
declare t public.teams := public.gv_team_for_mod(p_slug, p_pin);
begin
  delete from public.notes where id = p_id and team_id = t.id;
  if not found then perform public.gv_fail(404, 'Not found.'); end if;
end $$;

-- Only the server (service_role) may call these.
do $$
declare f record;
begin
  for f in select p.oid::regprocedure as sig from pg_proc p join pg_namespace s on s.oid = p.pronamespace
           where s.nspname = 'public' and p.proname like 'gv\_%' loop
    execute format('revoke all on function %s from public, anon, authenticated', f.sig);
    execute format('grant execute on function %s to service_role', f.sig);
  end loop;
end $$;
