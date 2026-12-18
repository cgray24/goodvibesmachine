-- A photo can carry an optional note (shown as a sticky note beside it on the table).
-- Replaces gv_add_memory and gv_edit_memory so photos keep their body (0 to 600 characters).
-- Safe to run more than once.

create or replace function public.gv_add_memory(p_slug text, p jsonb, p_flagged boolean)
returns jsonb language plpgsql security definer set search_path = public as $$
declare
  t public.teams := public.gv_team_by_slug(p_slug);
  k text := coalesce(p->>'kind', '');
  ttl text := regexp_replace(trim(coalesce(p->>'title', '')), '\s+', ' ', 'g');
  bod text := trim(regexp_replace(regexp_replace(coalesce(p->>'body', ''), '[ \t]+', ' ', 'g'), '\n{3,}', E'\n\n', 'g'));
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
    if char_length(bod) > 600 then perform public.gv_fail(400, 'A note is up to 600 characters.'); end if;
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

-- p keys, all optional: title, body, people (photos only), author. The photo itself can't be changed here.
create or replace function public.gv_edit_memory(p_slug text, p_pin text, p_id text, p jsonb)
returns jsonb language plpgsql security definer set search_path = public as $$
declare
  t public.teams := public.gv_team_for_mod(p_slug, p_pin);
  m public.memories;
begin
  select * into m from public.memories where id = p_id and team_id = t.id for update;
  if not found then perform public.gv_fail(404, 'Not found.'); end if;
  if p ? 'title' then m.title := regexp_replace(trim(coalesce(p->>'title', '')), '\s+', ' ', 'g'); end if;
  if p ? 'author' then m.author := regexp_replace(trim(coalesce(p->>'author', '')), '\s+', ' ', 'g'); end if;
  if p ? 'people' and m.kind = 'photo' then m.people := regexp_replace(trim(coalesce(p->>'people', '')), '\s+', ' ', 'g'); end if;
  if p ? 'body' then
    m.body := trim(regexp_replace(regexp_replace(coalesce(p->>'body', ''), '[ \t]+', ' ', 'g'), '\n{3,}', E'\n\n', 'g'));
  end if;
  if char_length(m.title) > 80 then perform public.gv_fail(400, 'A title is up to 80 characters.'); end if;
  if char_length(m.people) > 120 then perform public.gv_fail(400, 'Who’s in the photo is up to 120 characters.'); end if;
  if char_length(m.author) > 60 then perform public.gv_fail(400, 'Submitted by is up to 60 characters.'); end if;
  if char_length(m.body) > 600 then perform public.gv_fail(400, 'A note is up to 600 characters.'); end if;
  if m.kind = 'note' then
    if char_length(m.title) < 1 then perform public.gv_fail(400, 'A note needs a title.'); end if;
    if char_length(m.body) < 3 then perform public.gv_fail(400, 'A note is 3 to 600 characters.'); end if;
  end if;
  update public.memories set title = m.title, body = m.body, people = m.people, author = m.author where id = m.id;
  return public.gv_memory_json(m, true);
end $$;

do $$
declare f record;
begin
  for f in select p.oid::regprocedure as sig from pg_proc p join pg_namespace s on s.oid = p.pronamespace
           where s.nspname = 'public' and p.proname in ('gv_add_memory', 'gv_edit_memory') loop
    execute format('revoke all on function %s from public, anon, authenticated', f.sig);
    execute format('grant execute on function %s to service_role', f.sig);
  end loop;
end $$;
