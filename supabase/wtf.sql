-- Who Types Faster leaderboard store (applied as migration
-- "wtf_leaderboard_store"). Isolated schema "wtf", not exposed by the API;
-- reachable only through the SECURITY DEFINER functions below, which check
-- WTF_PG_SECRET. Only the secret's sha256 is stored in wtf.config.
-- To rotate the secret: set a new WTF_PG_SECRET in Vercel and
--   update wtf.config set v = '<sha256 hex of the new secret>' where k = 'secret_sha256';
create schema if not exists wtf;
revoke all on schema wtf from public, anon, authenticated;

create table wtf.config (k text primary key, v text not null);
create table wtf.doc (
  k   text primary key,
  doc text not null,
  rev bigint not null default 0,
  updated_at timestamptz not null default now()
);
create table wtf.rl (
  k   text primary key,
  n   integer not null,
  exp timestamptz not null
);
alter table wtf.config enable row level security;
alter table wtf.doc enable row level security;
alter table wtf.rl enable row level security;
revoke all on all tables in schema wtf from public, anon, authenticated;

insert into wtf.config(k, v) values ('secret_sha256', '<sha256 hex of WTF_PG_SECRET>');

create function wtf.check_secret(p_secret text) returns void
language plpgsql security definer set search_path = '' as $$
begin
  if p_secret is null or encode(sha256(convert_to(p_secret, 'UTF8')), 'hex')
     is distinct from (select v from wtf.config where k = 'secret_sha256') then
    raise exception 'forbidden' using errcode = '42501';
  end if;
end $$;
revoke all on function wtf.check_secret(text) from public, anon, authenticated;

-- {doc, rev}; doc null when the key was never written.
create function public.wtf_get(p_secret text, p_key text) returns json
language plpgsql security definer set search_path = '' as $$
declare r record;
begin
  perform wtf.check_secret(p_secret);
  select doc, rev into r from wtf.doc where k = p_key;
  if not found then return json_build_object('doc', null, 'rev', 0); end if;
  return json_build_object('doc', r.doc, 'rev', r.rev);
end $$;

-- Compare-and-set: writes only if the stored rev equals p_rev.
-- Returns the new rev, or -1 on a conflict.
create function public.wtf_cas(p_secret text, p_key text, p_rev bigint, p_doc text) returns bigint
language plpgsql security definer set search_path = '' as $$
declare nr bigint;
begin
  perform wtf.check_secret(p_secret);
  if length(p_doc) > 2000000 then raise exception 'doc too large'; end if;
  if p_rev = 0 then
    insert into wtf.doc(k, doc, rev) values (p_key, p_doc, 1)
      on conflict (k) do nothing returning rev into nr;
  else
    update wtf.doc set doc = p_doc, rev = rev + 1, updated_at = now()
      where k = p_key and rev = p_rev returning rev into nr;
  end if;
  return coalesce(nr, -1);
end $$;

-- Fixed-window counter: returns the hit count for p_key within its window.
create function public.wtf_hit(p_secret text, p_key text, p_ttl integer) returns integer
language plpgsql security definer set search_path = '' as $$
declare c integer;
begin
  perform wtf.check_secret(p_secret);
  insert into wtf.rl(k, n, exp) values (p_key, 1, now() + make_interval(secs => p_ttl))
    on conflict (k) do update set
      n   = case when wtf.rl.exp < now() then 1 else wtf.rl.n + 1 end,
      exp = case when wtf.rl.exp < now() then excluded.exp else wtf.rl.exp end
    returning n into c;
  if random() < 0.02 then delete from wtf.rl where exp < now() - interval '5 minutes'; end if;
  return c;
end $$;

revoke all on function public.wtf_get(text, text) from public;
revoke all on function public.wtf_cas(text, text, bigint, text) from public;
revoke all on function public.wtf_hit(text, text, integer) from public;
grant execute on function public.wtf_get(text, text) to anon;
grant execute on function public.wtf_cas(text, text, bigint, text) to anon;
grant execute on function public.wtf_hit(text, text, integer) to anon;
-- Supabase grants EXECUTE on new public functions to "authenticated" by
-- default; signed-in users of other apps in this project have no business here.
revoke execute on function public.wtf_get(text, text) from authenticated;
revoke execute on function public.wtf_cas(text, text, bigint, text) from authenticated;
revoke execute on function public.wtf_hit(text, text, integer) from authenticated;
