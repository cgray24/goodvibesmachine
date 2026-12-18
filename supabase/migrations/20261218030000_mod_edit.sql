-- Moderators can fix small things in what people wrote: a good thought's text, or a memory's
-- title, note, who's in the photo and submitted by. Safe to run more than once.
-- Same access model: security definer, PIN checked here, service_role only.

-- Changes a good thought's text. Status and buddy stay as they are.
create or replace function public.gv_edit_note(p_slug text, p_pin text, p_id text, p_text text)
returns jsonb language plpgsql security definer set search_path = public as $$
declare
  t public.teams := public.gv_team_for_mod(p_slug, p_pin);
  txt text := regexp_replace(trim(coalesce(p_text, '')), '\s+', ' ', 'g');
  n public.notes;
begin
  if char_length(txt) not between 3 and 140 then perform public.gv_fail(400, 'A good thought is 3 to 140 characters.'); end if;
  update public.notes set text = txt where id = p_id and team_id = t.id returning * into n;
  if not found then perform public.gv_fail(404, 'Not found.'); end if;
  return public.gv_note_json(n, true);
end $$;

-- p keys, all optional: title, body (notes only), people (photos only), author.
-- Same limits as adding one. The photo itself can't be changed here.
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
  if p ? 'body' and m.kind = 'note' then
    m.body := trim(regexp_replace(regexp_replace(coalesce(p->>'body', ''), '[ \t]+', ' ', 'g'), '\n{3,}', E'\n\n', 'g'));
  end if;
  if char_length(m.title) > 80 then perform public.gv_fail(400, 'A title is up to 80 characters.'); end if;
  if char_length(m.people) > 120 then perform public.gv_fail(400, 'Who’s in the photo is up to 120 characters.'); end if;
  if char_length(m.author) > 60 then perform public.gv_fail(400, 'Submitted by is up to 60 characters.'); end if;
  if m.kind = 'note' then
    if char_length(m.title) < 1 then perform public.gv_fail(400, 'A note needs a title.'); end if;
    if char_length(m.body) not between 3 and 600 then perform public.gv_fail(400, 'A note is 3 to 600 characters.'); end if;
  end if;
  update public.memories set title = m.title, body = m.body, people = m.people, author = m.author where id = m.id;
  return public.gv_memory_json(m, true);
end $$;

-- Only the server (service_role) may call these.
do $$
declare f record;
begin
  for f in select p.oid::regprocedure as sig from pg_proc p join pg_namespace s on s.oid = p.pronamespace
           where s.nspname = 'public' and p.proname in ('gv_edit_note', 'gv_edit_memory') loop
    execute format('revoke all on function %s from public, anon, authenticated', f.sig);
    execute format('grant execute on function %s to service_role', f.sig);
  end loop;
end $$;
