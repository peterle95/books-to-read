-- Issue #99: apply after reading-plan-history.sql in isolated tests only.
begin;

-- Direct archive entries have no successor receipt. Rollover entries still
-- store the exact receipt used by start_reading_plan.
alter table reading_sync.saved_plan
  alter column successor drop not null,
  alter column successor_revision drop not null,
  alter column successor_digest drop not null,
  add constraint saved_plan_complete_receipt
    check (num_nonnulls(successor, successor_revision, successor_digest) in (0, 3));

create table reading_sync.offline_offer (
  id uuid primary key,
  snapshot jsonb not null,
  plan_id uuid generated always as ((snapshot->>'lineage')::uuid) stored not null,
  recovery boolean not null,
  offered_at timestamptz not null default clock_timestamp(),
  use_candidate boolean,
  resolved_revision uuid,
  check ((use_candidate is null) = (resolved_revision is null)),
  check (not recovery or use_candidate is distinct from true)
);
alter table reading_sync.offline_offer enable row level security;
revoke all on reading_sync.offline_offer from public, anon, authenticated;
create unique index offline_offer_pending_plan on reading_sync.offline_offer (plan_id) where use_candidate is null;

create function public.archive_offline_reading_plan(expected uuid, snapshot jsonb) returns uuid
language plpgsql security definer set search_path = '' as $$
declare
  id_to_save uuid;
  current_id uuid;
  current_revision uuid;
  saved_snapshot jsonb;
begin
  if not exists (select from reading_sync.owner where uid = (select auth.uid())) then
    raise insufficient_privilege using message = 'Owner sign-in required';
  end if;
  if snapshot is null or jsonb_typeof(snapshot) <> 'object'
     or octet_length(snapshot::text) > 4000000
     or jsonb_typeof(snapshot->'lineage') is distinct from 'string' then
    raise invalid_parameter_value using message = 'Invalid snapshot or snapshot too large';
  end if;
  perform reading_sync.validate_replacement(snapshot);
  id_to_save := (snapshot->>'lineage')::uuid;

  -- Serialize with start_reading_plan/save_plan so an ID cannot become both
  -- current and archived. Never lock the archive before the current row.
  select p.plan_id, p.revision into current_id, current_revision
    from reading_sync.plan p where p.singleton for update;
  if not found or current_id = id_to_save then return null; end if;
  select s.snapshot into saved_snapshot from reading_sync.saved_plan s where s.id = id_to_save;
  if found then
    -- Check an exact retry before the CAS: the cloud can advance after a
    -- committed archive whose response was lost.
    return case when saved_snapshot = snapshot then id_to_save end;
  end if;
  if expected is not null and expected <> current_revision then return null; end if;
  if exists (select from reading_sync.offline_offer where plan_id = id_to_save and use_candidate is null) then
    return null;
  end if;
  insert into reading_sync.saved_plan (id, snapshot, revision)
    values (id_to_save, snapshot, gen_random_uuid());
  return id_to_save;
exception when invalid_text_representation then
  raise invalid_parameter_value using message = 'Invalid plan identity';
end $$;

revoke all on function public.archive_offline_reading_plan(uuid,jsonb) from public, anon, authenticated;
grant execute on function public.archive_offline_reading_plan(uuid,jsonb) to authenticated;

-- A newer client must resolve a pending offer explicitly. Older writers
-- cannot activate that identity through a different RPC.
create function reading_sync.guard_offline_offer() returns trigger
language plpgsql set search_path = '' as $$
begin
  if exists (select from reading_sync.offline_offer where plan_id = new.plan_id and use_candidate is null) then
    raise invalid_parameter_value using message = 'Resolve the offline plan choice first';
  end if;
  return null;
end $$;
revoke all on function reading_sync.guard_offline_offer() from public, anon, authenticated;
create trigger guard_offline_offer after insert or update on reading_sync.plan
for each row execute function reading_sync.guard_offline_offer();

create function public.offer_offline_reading_plan(offer_id uuid, snapshot jsonb, recovery boolean) returns jsonb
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
  -- All writers lock the current row before inspecting or writing offers.
  select plan_id into current_id from reading_sync.plan where singleton for update;
  select * into offer from reading_sync.offline_offer where id = offer_id;
  if found then
    if offer.snapshot = snapshot and offer.recovery = recovery then return to_jsonb(offer); end if;
    return null;
  end if;
  if current_id is null or current_id = candidate_id or recovery <>
     (exists (select from reading_sync.saved_plan where id = candidate_id)) then return null; end if;
  perform reading_sync.validate_replacement(snapshot);
  insert into reading_sync.offline_offer (id, snapshot, recovery)
    values (offer_id, snapshot, recovery) on conflict do nothing returning * into offer;
  return to_jsonb(offer);
end $$;

create function public.read_offline_reading_plan(offer_id uuid) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
begin
  if not exists (select from reading_sync.owner where uid = (select auth.uid())) then
    raise insufficient_privilege using message = 'Owner sign-in required';
  end if;
  return (select to_jsonb(o) from reading_sync.offline_offer o
    where case when offer_id is null then o.use_candidate is null else o.id = offer_id end
    order by o.offered_at, o.id limit 1);
end $$;

create function public.resolve_offline_reading_plan(offer_id uuid, expected uuid, use_candidate boolean) returns uuid
language plpgsql security definer set search_path = '' as $$
declare
  current_revision uuid;
  result uuid;
  offer reading_sync.offline_offer;
begin
  if not exists (select from reading_sync.owner where uid = (select auth.uid())) then
    raise insufficient_privilege using message = 'Owner sign-in required';
  end if;
  if expected is null or use_candidate is null then return null; end if;
  select revision into current_revision from reading_sync.plan where singleton for update;
  select * into offer from reading_sync.offline_offer where id = offer_id;
  if not found then return null; end if;
  if offer.resolved_revision is not null then
    return case when offer.use_candidate = use_candidate then offer.resolved_revision end;
  end if;
  if current_revision is distinct from expected or (use_candidate and offer.recovery) then return null; end if;
  -- Release the guard only inside this transaction. A failure below rolls
  -- back both the decision and any change to the current or archived plans.
  update reading_sync.offline_offer set use_candidate = resolve_offline_reading_plan.use_candidate,
    resolved_revision = current_revision where id = offer_id;
  if use_candidate then
    result := public.start_reading_plan(expected, offer.snapshot);
  elsif offer.recovery then
    result := current_revision;
  elsif public.archive_offline_reading_plan(expected, offer.snapshot) = offer.plan_id then
    result := current_revision;
  end if;
  if result is null then raise invalid_parameter_value using message = 'Offline plan choice could not be saved'; end if;
  update reading_sync.offline_offer set resolved_revision = result where id = offer_id;
  return result;
end $$;

create or replace function public.list_saved_reading_plans() returns jsonb
language plpgsql stable security definer set search_path = '' as $$
begin
  if not exists (select from reading_sync.owner where uid = (select auth.uid())) then
    raise insufficient_privilege using message = 'Owner sign-in required';
  end if;
  return coalesce((select jsonb_agg(entry order by archived_at desc, id) from (
    select jsonb_build_object('id', id, 'archived_at', archived_at) as entry, id, archived_at
      from reading_sync.saved_plan
    union all
    select jsonb_build_object('id', id, 'archived_at', offered_at, 'recovery', true), id, offered_at
      from reading_sync.offline_offer where recovery and use_candidate = false
  ) plans), '[]'::jsonb);
end $$;

revoke all on function public.offer_offline_reading_plan(uuid,jsonb,boolean), public.read_offline_reading_plan(uuid),
  public.resolve_offline_reading_plan(uuid,uuid,boolean) from public, anon, authenticated;
grant execute on function public.offer_offline_reading_plan(uuid,jsonb,boolean), public.read_offline_reading_plan(uuid),
  public.resolve_offline_reading_plan(uuid,uuid,boolean) to authenticated;
commit;
