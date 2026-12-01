-- Run once in the intended Free project's SQL editor. Replace the placeholder
-- with the UUID of the single Auth user (not their email or a client key).
begin;
create schema reading_sync;
revoke all on schema reading_sync from public, anon, authenticated;
create table reading_sync.owner (
  singleton boolean primary key check (singleton),
  uid uuid not null references auth.users(id)
);
insert into reading_sync.owner values (true, 'REPLACE_WITH_OWNER_USER_UUID');
create table reading_sync.plan (
  singleton boolean primary key check (singleton),
  revision uuid not null default gen_random_uuid(),
  snapshot jsonb not null
);
revoke all on all tables in schema reading_sync from public, anon, authenticated;

create function public.read_plan() returns jsonb
language plpgsql security definer set search_path = '' as $$
begin
  if not exists (select from reading_sync.owner where uid = (select auth.uid())) then
    raise insufficient_privilege using message = 'Owner sign-in required';
  end if;
  return (select jsonb_build_object('revision', revision, 'snapshot', snapshot) from reading_sync.plan);
end $$;

create function public.save_plan(expected uuid, snapshot jsonb) returns uuid
language plpgsql security definer set search_path = '' as $$
declare saved uuid;
begin
  if not exists (select from reading_sync.owner where uid = (select auth.uid())) then
    raise insufficient_privilege using message = 'Owner sign-in required';
  end if;
  if snapshot is null or jsonb_typeof(snapshot) <> 'object'
     or octet_length(snapshot::text) > 4000000
     or not snapshot ?& array['lineage','plan.json','books.json','sessions.json','manifest.json']
     or exists (select from jsonb_each(snapshot) e where jsonb_typeof(e.value) <> 'string') then
    raise invalid_parameter_value using message = 'Invalid snapshot or snapshot too large';
  end if;
  if expected is null then
    insert into reading_sync.plan(singleton, snapshot) values (true, save_plan.snapshot)
      on conflict do nothing returning revision into saved;
  else
    update reading_sync.plan p set snapshot = save_plan.snapshot, revision = gen_random_uuid()
      where p.revision = expected returning revision into saved;
  end if;
  return saved; -- null means a definite stale rejection, including create races.
end $$;
revoke all on function public.read_plan(), public.save_plan(uuid,jsonb) from public, anon, authenticated;
grant execute on function public.read_plan(), public.save_plan(uuid,jsonb) to authenticated;
commit;
