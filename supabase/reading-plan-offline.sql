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
  insert into reading_sync.saved_plan (id, snapshot, revision)
    values (id_to_save, snapshot, gen_random_uuid());
  return id_to_save;
exception when invalid_text_representation then
  raise invalid_parameter_value using message = 'Invalid plan identity';
end $$;

revoke all on function public.archive_offline_reading_plan(uuid,jsonb) from public, anon, authenticated;
grant execute on function public.archive_offline_reading_plan(uuid,jsonb) to authenticated;
commit;
