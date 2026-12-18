-- App admin (/admin): settings across all teams. People sign in with Supabase Auth (email +
-- password) through the server; only emails listed in app_admins get in. Safe to run more than once.
--
-- To make someone an admin:
--   1. Supabase dashboard > Authentication > Users > Add user (email + password, auto-confirm).
--   2. In the SQL Editor:  insert into public.app_admins (email) values ('someone@example.com');

create table if not exists public.app_admins (
  email     text primary key check (email = lower(email) and position('@' in email) > 1),
  added_at  timestamptz not null default now()
);

-- App-wide settings, one row per key. 'blocklist' is the word filter (a JSON array of words).
create table if not exists public.app_settings (
  key         text primary key,
  value       jsonb not null,
  updated_at  timestamptz not null default now(),
  updated_by  text
);

alter table public.app_admins   enable row level security;
alter table public.app_settings enable row level security;
revoke all on public.app_admins, public.app_settings from anon, authenticated;

insert into public.app_settings (key, value) values ('blocklist', '["hate","stupid","idiot","ugly","loser","dumb","shut up","die","kill","suck","sucks","trash","worst","disgusting","fat","freak","jerk","moron","creep","bastard","damn","hell","crap","shit","fuck","ass","bitch","dick","cock","pussy","slut","whore","drop dead","nobody likes you"]'::jsonb)
on conflict (key) do nothing;

-- Raises a 403 unless this email is an app admin.
create or replace function public.gv_admin_check(p_email text) returns void
language plpgsql stable security definer set search_path = public as $$
begin
  if p_email is null or not exists (select 1 from public.app_admins where email = lower(p_email)) then
    perform public.gv_fail(403, 'That account isn’t an app admin.');
  end if;
end $$;

-- The word filter, for the server's checks on new thoughts (no admin needed).
create or replace function public.gv_blocklist() returns jsonb
language sql stable security definer set search_path = public as $$
  select coalesce((select value from public.app_settings where key = 'blocklist'), '[]'::jsonb)
$$;

-- Replace the word filter. Words are trimmed, lowercased, de-duplicated and sorted.
create or replace function public.gv_admin_set_blocklist(p_email text, p_words jsonb) returns jsonb
language plpgsql security definer set search_path = public as $$
declare clean jsonb;
begin
  perform public.gv_admin_check(p_email);
  if jsonb_typeof(p_words) is distinct from 'array' then perform public.gv_fail(400, 'Send the words as a list.'); end if;
  if exists (select 1 from jsonb_array_elements(p_words) w where jsonb_typeof(w) <> 'string') then
    perform public.gv_fail(400, 'Every entry needs to be a word or short phrase.');
  end if;
  select coalesce(jsonb_agg(w order by w), '[]'::jsonb) into clean
  from (select distinct lower(regexp_replace(trim(x), '\s+', ' ', 'g')) as w
        from jsonb_array_elements_text(p_words) x) s
  where w <> '';
  if exists (select 1 from jsonb_array_elements_text(clean) w where char_length(w) > 40) then
    perform public.gv_fail(400, 'Keep each word or phrase to 40 characters or fewer.');
  end if;
  if jsonb_array_length(clean) > 1000 then perform public.gv_fail(400, 'That’s more than 1,000 words. Trim the list a little.'); end if;
  insert into public.app_settings (key, value, updated_at, updated_by) values ('blocklist', clean, now(), lower(p_email))
  on conflict (key) do update set value = excluded.value, updated_at = excluded.updated_at, updated_by = excluded.updated_by;
  return clean;
end $$;

create or replace function public.gv_admin_get_blocklist(p_email text) returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare r public.app_settings;
begin
  perform public.gv_admin_check(p_email);
  select * into r from public.app_settings where key = 'blocklist';
  return jsonb_build_object('words', coalesce(r.value, '[]'::jsonb), 'updatedAt', r.updated_at, 'updatedBy', r.updated_by);
end $$;

-- Every team with its numbers. Sample thoughts are counted apart from real ones.
create or replace function public.gv_admin_teams(p_email text) returns jsonb
language plpgsql stable security definer set search_path = public as $$
begin
  perform public.gv_admin_check(p_email);
  return coalesce((
    select jsonb_agg(jsonb_build_object(
        'slug', t.slug, 'name', t.name, 'logoUrl', t.logo_url, 'policy', t.policy, 'locked', t.locked,
        'createdAt', t.created_at,
        'thoughts', coalesce(s.total, 0), 'live', coalesce(s.live, 0), 'waiting', coalesce(s.waiting, 0),
        'hidden', coalesce(s.hidden, 0), 'samples', coalesce(s.samples, 0), 'flagged', coalesce(s.flagged, 0),
        'last7', coalesce(s.last7, 0), 'lastThoughtAt', s.last_at)
      order by coalesce(s.last_at, t.created_at) desc)
    from public.teams t
    left join lateral (
      select count(*) filter (where not n.sample)                                       as total,
             count(*) filter (where not n.sample and n.status = 'approved')             as live,
             count(*) filter (where not n.sample and n.status = 'pending')              as waiting,
             count(*) filter (where not n.sample and n.status = 'rejected')             as hidden,
             count(*) filter (where n.sample)                                           as samples,
             count(*) filter (where not n.sample and n.flagged)                         as flagged,
             count(*) filter (where not n.sample and n.created_at > now() - interval '7 days') as last7,
             max(n.created_at) filter (where not n.sample)                              as last_at
      from public.notes n where n.team_id = t.id) s on true), '[]'::jsonb);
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
