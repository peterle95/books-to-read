-- #111: candidate migration, NOT approved for production execution.
-- Apply once after all five preceding scripts, including BOTH legacy-block
-- stages. Complete docs/reader-ownership-rollout.md first. No reader is added.
begin;
lock table reading_sync.owner, reading_sync.plan, reading_sync.saved_plan,
  reading_sync.offline_offer, reading_sync.retained_session in access exclusive mode;

do $$
begin
  if (select count(*) from reading_sync.owner) <> 1 then
    raise exception 'Expected exactly one original reader';
  end if;
  if has_function_privilege('authenticated', 'public.save_plan(uuid,jsonb)', 'execute')
     or has_function_privilege('anon', 'public.save_plan(uuid,jsonb)', 'execute') then
    raise exception 'Complete legacy writer cutover before ownership migration';
  end if;
end $$;

-- Dedicated function owner, NOT a table owner, superuser, login or RLS bypass.
-- This is essential: merely adding policies leaves existing postgres-owned
-- SECURITY DEFINER RPCs unscoped. Do not grant membership to client roles.
create role reading_rpc nologin nosuperuser nocreatedb nocreaterole noinherit nobypassrls;
-- Keep the trusted migration administrator able to maintain these functions
-- without a superuser. Membership is never granted in the reverse direction.
-- PG16+ already grants a non-superuser creator ADMIN via the bootstrap
-- superuser. Regranting ADMIN to that creator fails with 0LP01.
do $$
begin
  if not exists (select from pg_auth_members
    where roleid = 'reading_rpc'::regrole and member = current_user::regrole and admin_option) then
    grant reading_rpc to current_user with admin option;
  end if;
end $$;
-- ADMIN alone does not permit ownership transfers or function maintenance.
grant reading_rpc to current_user with inherit true, set true;
grant usage on schema reading_sync, public to reading_rpc;
-- After this transaction, apply reading-auth-identity.sql before enabling RPCs.
-- Hosted postgres may lack grant option on the managed auth schema.
alter table reading_sync.owner drop constraint owner_pkey;
alter table reading_sync.owner add primary key (uid);
-- Capture provenance while the sole approval is still authoritative. Never
-- derive this later from a browser connection or from multiple approvals.
create table reading_sync.original_reader (
  singleton boolean primary key default true check (singleton),
  reader_id uuid not null unique references reading_sync.owner(uid)
);
insert into reading_sync.original_reader (reader_id) select uid from reading_sync.owner;
alter table reading_sync.original_reader enable row level security;
alter table reading_sync.original_reader force row level security;
create policy original_reader_scope on reading_sync.original_reader to reading_rpc
  using (reader_id = (select auth.uid())) with check (reader_id = (select auth.uid()));
revoke all on reading_sync.original_reader from public, anon, authenticated;
grant select on reading_sync.original_reader to reading_rpc;
create function reading_sync.prevent_original_reader_change() returns trigger
language plpgsql set search_path = '' as $$
begin
  raise exception 'Original reader mapping is immutable';
end $$;
revoke all on function reading_sync.prevent_original_reader_change() from public, anon, authenticated;
create trigger original_reader_immutable before update or delete or truncate on reading_sync.original_reader
  for each statement execute function reading_sync.prevent_original_reader_change();
create function public.is_original_reading_reader() returns boolean
language plpgsql stable security definer set search_path = '' as $$
begin
  if not exists (select from reading_sync.owner where uid = (select auth.uid())) then
    raise insufficient_privilege using message = 'Owner sign-in required';
  end if;
  return exists (select from reading_sync.original_reader where reader_id = (select auth.uid()));
end $$;
revoke all on function public.is_original_reading_reader() from public, anon, authenticated;
grant execute on function public.is_original_reading_reader() to authenticated;
-- The original approval is preserved. Only an administrator can add approvals;
-- second-reader onboarding and browser account switching remain gated on #112.

do $$
declare name text;
begin
  foreach name in array array['plan', 'saved_plan', 'offline_offer', 'retained_session'] loop
    execute format('alter table reading_sync.%I add column reader_id uuid references reading_sync.owner(uid)', name);
    execute format('update reading_sync.%I set reader_id = (select uid from reading_sync.owner)', name);
    execute format('alter table reading_sync.%I alter column reader_id set not null, alter column reader_id set default auth.uid()', name);
    execute format('alter table reading_sync.%I enable row level security', name);
    execute format('alter table reading_sync.%I force row level security', name);
    execute format('create policy reader_scope on reading_sync.%I to reading_rpc
      using (reader_id = (select auth.uid()))
      with check (reader_id = (select auth.uid()))', name);
    execute format('revoke all on reading_sync.%I from public, anon, authenticated', name);
  end loop;
end $$;
grant select, insert, update on reading_sync.plan, reading_sync.saved_plan,
  reading_sync.offline_offer, reading_sync.retained_session to reading_rpc;
grant select on reading_sync.owner to reading_rpc;
revoke all on reading_sync.owner from public, anon, authenticated;

-- Per-reader conflict and lookup keys; UUID collisions must not leak receipts,
-- suppress another reader's write, share tombstones or lock their current row.
alter table reading_sync.plan drop constraint plan_pkey, add primary key (reader_id, singleton);
alter table reading_sync.saved_plan drop constraint saved_plan_pkey,
  drop constraint saved_plan_revision_key,
  add primary key (reader_id, id), add unique (reader_id, revision);
alter table reading_sync.offline_offer drop constraint offline_offer_pkey,
  add primary key (reader_id, id);
drop index reading_sync.offline_offer_pending_plan;
create unique index offline_offer_pending_plan
  on reading_sync.offline_offer (reader_id, plan_id) where use_candidate is null;
alter table reading_sync.retained_session drop constraint retained_session_pkey,
  add primary key (reader_id, id);

-- Appending reader_id changes the retained-session composite type. Explicitly
-- supply the authenticated reader, never a reader field inside a snapshot.
create or replace function reading_sync.upsert_retained_session(candidate reading_sync.retained_session) returns void
language sql set search_path = '' as $$
  insert into reading_sync.retained_session as retained
  select candidate.*
  on conflict (reader_id, id) do update set
    date = case when retained.plan_id = excluded.plan_id then excluded.date else retained.date end,
    position = case when retained.plan_id = excluded.plan_id then excluded.position else retained.position end,
    start_position = case when retained.plan_id = excluded.plan_id then excluded.start_position else retained.start_position end,
    format = case when retained.plan_id = excluded.plan_id then excluded.format else retained.format end,
    deleted = excluded.deleted
  where retained.book_id = excluded.book_id and not retained.deleted
    and (retained.plan_id = excluded.plan_id or excluded.deleted);
$$;

create or replace function reading_sync.retain_snapshot_sessions(snapshot jsonb) returns void
language plpgsql set search_path = '' as $$
declare
  docs jsonb := ltrim(convert_from(decode(snapshot->>'books.json', 'base64'), 'UTF8'), chr(65279))::jsonb;
  history jsonb := ltrim(convert_from(decode(snapshot->>'sessions.json', 'base64'), 'UTF8'), chr(65279))::jsonb;
  origin uuid := (snapshot->>'lineage')::uuid;
  whitespace constant text := U&'\0009\000A\000B\000C\000D\0020\00A0\1680\2000\2001\2002\2003\2004\2005\2006\2007\2008\2009\200A\2028\2029\202F\205F\3000\FEFF';
  record_book record;
  session jsonb;
  audio boolean;
  start_at bigint;
  end_at bigint;
  prior bigint;
  pos bigint;
  removed boolean;
begin
  for session in select value from jsonb_each(coalesce(history->'retained', '{}'::jsonb))
  loop
    perform reading_sync.upsert_retained_session(jsonb_populate_record(
      null::reading_sync.retained_session, session || jsonb_build_object('plan_id', origin, 'reader_id', auth.uid())));
  end loop;
  for record_book in
    select btrim(section->>'label', whitespace) as format, book, btrim(book->>'id', whitespace) as id
    from jsonb_array_elements(docs->'sections') section
    cross join lateral jsonb_array_elements(section->'books') book
  loop
    audio := record_book.format = 'Audiobooks';
    start_at := coalesce((record_book.book->>'carry_position')::bigint,
      case when audio then coalesce((record_book.book->>'start_time_seconds')::bigint, 0)
      else coalesce((record_book.book->>'start_page')::bigint, 1) - 1 end);
    end_at := case when audio then coalesce((record_book.book->>'end_time_seconds')::bigint,
      (record_book.book->>'duration_seconds')::bigint, (record_book.book->>'pages')::bigint)
      else coalesce((record_book.book->>'end_page')::bigint, (record_book.book->>'pages')::bigint) end;
    prior := start_at;
    for session in select value from jsonb_array_elements(history->'sessions'->record_book.id)
    loop
      removed := coalesce(session->'deleted' = 'true'::jsonb, false);
      pos := case when audio then coalesce(end_at - (session->>'remaining_time_seconds')::bigint,
        (session->>'current_time_seconds')::bigint, prior + coalesce((session->>'time_listened_seconds')::bigint,
        (session->>'pages')::bigint, (session->>'pages_read')::bigint))
        else coalesce((session->>'current_page')::bigint,
        prior + coalesce((session->>'pages_read')::bigint, (session->>'pages')::bigint)) end;
      perform reading_sync.upsert_retained_session(row(btrim(session->>'id', whitespace), origin,
        record_book.id, record_book.format, (session->>'date')::date, pos, start_at, removed, auth.uid())::reading_sync.retained_session);
      if not removed then prior := greatest(prior, pos); end if;
    end loop;
  end loop;
end $$;

-- Preserve the existing wire format; ownership is not a snapshot field.
create or replace function public.read_retained_reading_sessions() returns jsonb
language plpgsql stable security definer set search_path = '' as $$
begin
  if not exists (select from reading_sync.owner where uid = (select auth.uid())) then
    raise insufficient_privilege using message = 'Owner sign-in required';
  end if;
  return coalesce((select jsonb_agg(to_jsonb(s) - 'reader_id' order by date, position, id)
    from reading_sync.retained_session s), '[]'::jsonb);
end $$;

create or replace function public.offer_offline_reading_plan(offer_id uuid, snapshot jsonb, recovery boolean) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  candidate_id uuid;
  current_id uuid;
  offer reading_sync.offline_offer;
begin
  if not exists (select from reading_sync.owner where uid = (select auth.uid())) then
    raise insufficient_privilege using message = 'Owner sign-in required';
  end if;
  if offer_id is null or recovery is null or snapshot is null or jsonb_typeof(snapshot) <> 'object'
     or octet_length(snapshot::text) > 4000000
     or jsonb_typeof(snapshot->'lineage') is distinct from 'string' then
    raise invalid_parameter_value using message = 'Invalid snapshot or snapshot too large';
  end if;
  candidate_id := (snapshot->>'lineage')::uuid;
  select plan_id into current_id from reading_sync.plan where singleton for update;
  select * into offer from reading_sync.offline_offer where id = offer_id;
  if found then
    if offer.snapshot = snapshot and offer.recovery = recovery then return to_jsonb(offer) - 'reader_id'; end if;
    return null;
  end if;
  if current_id is null or current_id = candidate_id or recovery <>
     (exists (select from reading_sync.saved_plan where id = candidate_id)) then return null; end if;
  perform reading_sync.validate_replacement(snapshot);
  insert into reading_sync.offline_offer (id, snapshot, recovery)
    values (offer_id, snapshot, recovery) on conflict do nothing returning * into offer;
  return to_jsonb(offer) - 'reader_id';
end $$;

create or replace function public.read_offline_reading_plan(offer_id uuid) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
begin
  if not exists (select from reading_sync.owner where uid = (select auth.uid())) then
    raise insufficient_privilege using message = 'Owner sign-in required';
  end if;
  return (select to_jsonb(o) - 'reader_id' from reading_sync.offline_offer o
    where case when offer_id is null then o.use_candidate is null else o.id = offer_id end
    order by o.offered_at, o.id limit 1);
end $$;

-- Transfer every known RPC and helper, including the internally callable
-- legacy writer. They retain their signatures and existing EXECUTE ACLs.
-- Tables remain administrator-owned, so even these definers obey RLS on
-- reads, writes, archive/offer guards, locks and retention triggers.
grant create on schema public, reading_sync to reading_rpc;
alter function public.is_original_reading_reader() owner to reading_rpc;
alter function reading_sync.prevent_original_reader_change() owner to reading_rpc;
alter function public.read_plan() owner to reading_rpc;
alter function public.save_plan(uuid,jsonb) owner to reading_rpc;
alter function public.save_reading_plan(uuid,jsonb) owner to reading_rpc;
alter function public.start_reading_plan(uuid,jsonb) owner to reading_rpc;
alter function public.list_saved_reading_plans() owner to reading_rpc;
alter function public.read_saved_reading_plan(uuid) owner to reading_rpc;
alter function public.archive_offline_reading_plan(uuid,jsonb) owner to reading_rpc;
alter function public.offer_offline_reading_plan(uuid,jsonb,boolean) owner to reading_rpc;
alter function public.read_offline_reading_plan(uuid) owner to reading_rpc;
alter function public.resolve_offline_reading_plan(uuid,uuid,boolean) owner to reading_rpc;
alter function public.read_retained_reading_sessions() owner to reading_rpc;
alter function reading_sync.validate_replacement(jsonb) owner to reading_rpc;
alter function reading_sync.archive_replaced_plan() owner to reading_rpc;
alter function reading_sync.guard_offline_offer() owner to reading_rpc;
alter function reading_sync.upsert_retained_session(reading_sync.retained_session) owner to reading_rpc;
alter function reading_sync.retain_snapshot_sessions(jsonb) owner to reading_rpc;
alter function reading_sync.capture_reading_sessions() owner to reading_rpc;
revoke create on schema public, reading_sync from reading_rpc;
commit;
