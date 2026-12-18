-- Moderator lockout: after 10 wrong PINs for a team within an hour (from any address), moderator
-- sign-in for that team is locked for an hour, even with the right PIN. Safe to run more than once.
-- To unlock a team early, in the SQL Editor:
--   update teams set mod_locked_until = null, mod_fails = 0, mod_fail_since = null where slug = 'the-team';

alter table public.teams add column if not exists mod_fails        int not null default 0;
alter table public.teams add column if not exists mod_fail_since   timestamptz;
alter table public.teams add column if not exists mod_locked_until timestamptz;

-- Whole minutes left on a team's lockout (0 when it isn't locked).
create or replace function public.gv_mod_lock_minutes(t public.teams) returns int
language sql stable as $$
  select case when t.mod_locked_until > now()
              then greatest(1, ceil(extract(epoch from (t.mod_locked_until - now())) / 60))::int
              else 0 end
$$;

create or replace function public.gv_mod_lock_message(p_minutes int) returns text
language sql immutable as $$
  select 'Too many wrong PINs, so the moderator station is locked for '
         || case when p_minutes <= 1 then 'about a minute' else 'about ' || p_minutes || ' minutes' end
         || '. Try again after that.'
$$;

-- Same as before, plus: nothing gets through while the team is locked.
create or replace function public.gv_team_for_mod(p_slug text, p_pin text) returns public.teams
language plpgsql stable set search_path = public as $$
declare t public.teams := public.gv_team_by_slug(p_slug);
        mins int := public.gv_mod_lock_minutes(t);
begin
  if mins > 0 then perform public.gv_fail(403, public.gv_mod_lock_message(mins)); end if;
  if not public.gv_pin_ok(t, p_pin) then perform public.gv_fail(401, 'That PIN didn’t match.'); end if;
  return t;
end $$;

-- The server calls this before every moderator action. It records a wrong PIN in its own
-- transaction (so the count sticks even though the action then fails) and starts the lock.
-- Returns {ok: true}, {ok: false, triesLeft: n} or {ok: false, lockedMinutes: n}.
create or replace function public.gv_mod_attempt(p_slug text, p_pin text) returns jsonb
language plpgsql volatile security definer set search_path = public, extensions as $$
declare t public.teams; mins int;
begin
  select * into t from public.teams where slug = lower(p_slug) for update;
  if not found then perform public.gv_fail(404, 'No team at that address.'); end if;
  mins := public.gv_mod_lock_minutes(t);
  if mins > 0 then return jsonb_build_object('ok', false, 'lockedMinutes', mins); end if;
  if public.gv_pin_ok(t, p_pin) then return jsonb_build_object('ok', true); end if;

  if t.mod_fail_since is null or t.mod_fail_since < now() - interval '1 hour' then
    update public.teams set mod_fails = 1, mod_fail_since = now() where id = t.id returning * into t;
  else
    update public.teams set mod_fails = mod_fails + 1 where id = t.id returning * into t;
  end if;
  if t.mod_fails >= 10 then
    update public.teams set mod_locked_until = now() + interval '1 hour', mod_fails = 0, mod_fail_since = null where id = t.id;
    return jsonb_build_object('ok', false, 'lockedMinutes', 60);
  end if;
  return jsonb_build_object('ok', false, 'triesLeft', 10 - t.mod_fails);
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
