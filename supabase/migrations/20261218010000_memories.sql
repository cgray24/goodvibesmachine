-- Good Vibes All Year Long (/<team>/eoy): a table of photos and notes from the year.
-- Safe to run more than once. Same access model as the first migration: RLS on, no policies,
-- only service_role may call the gv_* functions, every moderator action checks the PIN here.

-- auto: add right away, but hold what the word filter flags.  pre: hold everything for review.
alter table public.teams add column if not exists eoy_policy text not null default 'auto';
do $$ begin
  alter table public.teams add constraint teams_eoy_policy_check check (eoy_policy in ('auto', 'pre'));
exception when duplicate_object then null; end $$;

create table if not exists public.memories (
  id          text primary key default ('mem_' || gen_random_uuid()),
  team_id     uuid not null references public.teams(id) on delete cascade,
  kind        text not null check (kind in ('photo', 'note')),
  title       text not null default '' check (char_length(title) <= 80),
  body        text not null default '' check (char_length(body) <= 600),      -- the note
  people      text not null default '' check (char_length(people) <= 120),    -- who's in the photo
  author      text not null default '' check (char_length(author) <= 60),     -- submitted by
  photo_url   text check (photo_url is null or photo_url ~* '^https?://'),
  thumb_url   text check (thumb_url is null or thumb_url ~* '^https?://'),
  photo_path  text,                                                           -- storage paths, for cleanup
  thumb_path  text,
  width       int check (width is null or width between 1 and 20000),
  height      int check (height is null or height between 1 and 20000),
  status      text not null check (status in ('approved', 'pending', 'rejected')),
  flagged     boolean not null default false,
  created_at  timestamptz not null default now(),
  check (kind <> 'photo' or photo_url is not null),
  check (kind <> 'note' or (char_length(title) >= 1 and char_length(body) >= 1))
);
create index if not exists memories_team_created on public.memories (team_id, created_at);
alter table public.memories enable row level security;
revoke all on public.memories from anon, authenticated;

-- A memory as the page sees it. Moderators also get the status details.
create or replace function public.gv_memory_json(m public.memories, p_full boolean) returns jsonb
language sql stable as $$
  select jsonb_build_object(
    'id', m.id, 'kind', m.kind, 'title', m.title, 'body', m.body, 'people', m.people, 'author', m.author,
    'photoUrl', m.photo_url, 'thumbUrl', coalesce(m.thumb_url, m.photo_url), 'width', m.width, 'height', m.height,
    'status', m.status, 'at', (extract(epoch from m.created_at) * 1000)::bigint)
  || case when p_full then jsonb_build_object('flagged', m.flagged) else '{}'::jsonb end
$$;

-- Everyone sees what's on the table; a correct PIN also sees waiting and hidden ones. Oldest first.
create or replace function public.gv_list_memories(p_slug text, p_pin text default null) returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare
  t public.teams := public.gv_team_by_slug(p_slug);
  mod boolean := public.gv_pin_ok(t, p_pin);
begin
  return coalesce((
    select jsonb_agg(public.gv_memory_json(m, mod) order by m.created_at)
    from (select * from public.memories
          where team_id = t.id and (mod or status = 'approved')
          order by created_at limit 1000) m), '[]'::jsonb);
end $$;

-- p: { kind, title, body, people, author, photoUrl, thumbUrl, photoPath, thumbPath, width, height }.
-- The server has already uploaded the photo; p_flagged comes from its word filter.
create or replace function public.gv_add_memory(p_slug text, p jsonb, p_flagged boolean)
returns jsonb language plpgsql security definer set search_path = public as $$
declare
  t public.teams := public.gv_team_by_slug(p_slug);
  k text := coalesce(p->>'kind', '');
  ttl text := regexp_replace(trim(coalesce(p->>'title', '')), '\s+', ' ', 'g');
  bod text := trim(regexp_replace(coalesce(p->>'body', ''), '[ \t]+', ' ', 'g'));
  ppl text := regexp_replace(trim(coalesce(p->>'people', '')), '\s+', ' ', 'g');
  aut text := regexp_replace(trim(coalesce(p->>'author', '')), '\s+', ' ', 'g');
  m public.memories;
begin
  if k not in ('photo', 'note') then perform public.gv_fail(400, 'Add a photo or a note.'); end if;
  if char_length(ttl) > 80 then perform public.gv_fail(400, 'A title is up to 80 characters.'); end if;
  if char_length(ppl) > 120 then perform public.gv_fail(400, 'Who’s in the photo is up to 120 characters.'); end if;
  if char_length(aut) > 60 then perform public.gv_fail(400, 'Your name is up to 60 characters.'); end if;
  if k = 'note' then
    if char_length(ttl) < 1 then perform public.gv_fail(400, 'Give your note a title.'); end if;
    if char_length(bod) not between 3 and 600 then perform public.gv_fail(400, 'A note is 3 to 600 characters.'); end if;
  else
    bod := '';
    if coalesce(p->>'photoUrl', '') = '' then perform public.gv_fail(400, 'Pick a photo to add.'); end if;
  end if;
  if (select count(*) from public.memories where team_id = t.id) >= 500 then
    perform public.gv_fail(409, 'The table is full: it holds 500 memories. Ask a moderator to clear a few.');
  end if;
  insert into public.memories (team_id, kind, title, body, people, author, photo_url, thumb_url, photo_path, thumb_path, width, height, status, flagged)
  values (t.id, k, ttl, bod, case when k = 'photo' then ppl else '' end, aut,
          nullif(p->>'photoUrl', ''), nullif(p->>'thumbUrl', ''), nullif(p->>'photoPath', ''), nullif(p->>'thumbPath', ''),
          (p->>'width')::int, (p->>'height')::int,
          case when t.eoy_policy = 'pre' or coalesce(p_flagged, false) then 'pending' else 'approved' end,
          coalesce(p_flagged, false))
  returning * into m;
  return public.gv_memory_json(m, false);
end $$;

create or replace function public.gv_memory_settings(p_slug text, p_pin text) returns jsonb
language sql stable security definer set search_path = public as $$
  select public.gv_team_json(t) || jsonb_build_object('eoyPolicy', t.eoy_policy)
  from public.gv_team_for_mod(p_slug, p_pin) t
$$;

-- p_patch keys: eoyPolicy ('auto' or 'pre').
create or replace function public.gv_update_memory_settings(p_slug text, p_pin text, p_patch jsonb)
returns jsonb language plpgsql security definer set search_path = public as $$
declare t public.teams := public.gv_team_for_mod(p_slug, p_pin);
begin
  if p_patch ? 'eoyPolicy' then
    if coalesce(p_patch->>'eoyPolicy', '') not in ('auto', 'pre') then perform public.gv_fail(400, 'Unknown policy.'); end if;
    t.eoy_policy := p_patch->>'eoyPolicy';
  end if;
  update public.teams set eoy_policy = t.eoy_policy where id = t.id;
  return public.gv_team_json(t) || jsonb_build_object('eoyPolicy', t.eoy_policy);
end $$;

create or replace function public.gv_set_memory_status(p_slug text, p_pin text, p_id text, p_status text)
returns jsonb language plpgsql security definer set search_path = public as $$
declare t public.teams := public.gv_team_for_mod(p_slug, p_pin); m public.memories;
begin
  if coalesce(p_status, '') not in ('approved', 'pending', 'rejected') then perform public.gv_fail(400, 'Unknown status.'); end if;
  update public.memories set status = p_status where id = p_id and team_id = t.id returning * into m;
  if not found then perform public.gv_fail(404, 'Not found.'); end if;
  return public.gv_memory_json(m, true);
end $$;

-- Returns the storage paths of the deleted memory's files so the server can remove them.
create or replace function public.gv_delete_memory(p_slug text, p_pin text, p_id text)
returns jsonb language plpgsql security definer set search_path = public as $$
declare t public.teams := public.gv_team_for_mod(p_slug, p_pin); m public.memories;
begin
  delete from public.memories where id = p_id and team_id = t.id returning * into m;
  if not found then perform public.gv_fail(404, 'Not found.'); end if;
  return jsonb_build_object('paths', to_jsonb(array_remove(array[m.photo_path, m.thumb_path], null)));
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
