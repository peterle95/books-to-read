-- Issue #96: run once after reading-plan.sql, in the isolated test project only.
begin;

-- The published bundle already carries an identity. Preserve it and the
-- current revision byte-for-byte; an empty installation stays empty.
alter table reading_sync.plan
  add column plan_id uuid generated always as ((snapshot->>'lineage')::uuid) stored not null,
  add constraint plan_id_not_revision check (plan_id <> revision);

create table reading_sync.saved_plan (
  id uuid primary key,
  snapshot jsonb not null,
  archived_at timestamptz not null default clock_timestamp(),
  -- The old CAS revision and successor receipt identify an exact retry even
  -- after the successor is edited or itself archived.
  revision uuid not null unique,
  successor uuid not null,
  successor_revision uuid not null,
  successor_digest bytea not null
);
alter table reading_sync.saved_plan enable row level security;
revoke all on reading_sync.saved_plan from public, anon, authenticated;

-- Check the bundle envelope and minimum data shapes here. The browser still
-- validates dates, books, schedules and the semantics of the reading history.
create function reading_sync.validate_replacement(snapshot jsonb) returns void
language plpgsql set search_path = '' as $$
declare
  names text[] := array['plan.json','books.json','sessions.json','manifest.json'];
  name text;
  bytes bytea;
  body text;
  doc json;
  parsed jsonb := '{}'::jsonb;
  hashes jsonb := '{}'::jsonb;
  manifest jsonb;
  expected jsonb;
begin
  if not snapshot ?& (names || array['lineage'])
     or snapshot - (names || array['lineage']) <> '{}'::jsonb then
    raise invalid_parameter_value;
  end if;
  foreach name in array names loop
    if jsonb_typeof(snapshot->name) is distinct from 'string' then
      raise invalid_parameter_value;
    end if;
    bytes := decode(snapshot->>name, 'base64');
    body := convert_from(bytes, 'UTF8');
    if left(body, 1) = chr(65279) then body := substr(body, 2); end if;
    doc := body::json;
    if json_typeof(doc) is distinct from 'object'
       or (doc->'schema_version')::text is distinct from '2' then
      raise invalid_parameter_value;
    end if;
    parsed := parsed || jsonb_build_object(name, doc::jsonb);
    if name = 'manifest.json' then
      if coalesce((doc->'revision')::text, '') !~ '^(0|[1-9][0-9]{0,15})$'
         or (doc->>'revision')::numeric > 9007199254740991 then
        raise invalid_parameter_value;
      end if;
    else
      hashes := hashes || jsonb_build_object(name, encode(sha256(bytes), 'hex'));
    end if;
  end loop;

  manifest := parsed->'manifest.json';
  if jsonb_typeof(manifest->'last_modified') is distinct from 'string' or manifest->>'last_modified' = ''
     or jsonb_typeof(manifest->'modified_by') is distinct from 'string' or manifest->>'modified_by' = ''
     or jsonb_typeof(manifest->'files') is distinct from 'object' then
    raise invalid_parameter_value;
  end if;
  select coalesce(jsonb_object_agg(key, lower(value #>> '{}')), '{}'::jsonb) into expected
    from jsonb_each(manifest->'files') where jsonb_typeof(value) = 'string';
  if expected <> hashes or (manifest->'files') - names[1:3] <> '{}'::jsonb then
    raise invalid_parameter_value;
  end if;

  if jsonb_typeof(parsed->'plan.json'->'start_date') is distinct from 'string'
     or jsonb_typeof(parsed->'plan.json'->'end_date') is distinct from 'string'
     or jsonb_typeof(parsed->'plan.json'->'end_label') is distinct from 'string'
     or jsonb_typeof(parsed->'books.json'->'sections') is distinct from 'array'
     or jsonb_typeof(parsed->'sessions.json'->'sessions') is distinct from 'object' then
    raise invalid_parameter_value;
  end if;
  if exists (select from jsonb_array_elements(parsed->'books.json'->'sections') section
              where jsonb_typeof(section->'label') is distinct from 'string'
                 or (section ? 'books' and jsonb_typeof(section->'books') <> 'array'))
     or exists (select from jsonb_each(parsed->'sessions.json'->'sessions')
                where jsonb_typeof(value) <> 'array') then
    raise invalid_parameter_value;
  end if;
exception when data_exception then
  raise invalid_parameter_value using message = 'Invalid replacement bundle';
end $$;
revoke all on function reading_sync.validate_replacement(jsonb) from public, anon, authenticated;

create function reading_sync.archive_replaced_plan() returns trigger
language plpgsql set search_path = '' as $$
begin
  if tg_op = 'UPDATE' and old.plan_id = new.plan_id then return null; end if;
  if exists (select from reading_sync.saved_plan where id = new.plan_id) then
    raise invalid_parameter_value using message = 'A saved plan cannot become current';
  end if;
  if tg_op = 'UPDATE' then
    perform reading_sync.validate_replacement(new.snapshot);
    insert into reading_sync.saved_plan (id, snapshot, revision, successor, successor_revision, successor_digest)
    values (old.plan_id, old.snapshot, old.revision, new.plan_id, new.revision,
            sha256(convert_to(new.snapshot::text, 'UTF8')));
  end if;
  return null;
end $$;
revoke all on function reading_sync.archive_replaced_plan() from public, anon, authenticated;
-- Even an older client using save_plan cannot bypass preservation. A stale
-- CAS updates no row and so cannot fire the archive trigger.
create trigger archive_replaced_plan after insert or update on reading_sync.plan
for each row execute function reading_sync.archive_replaced_plan();

create function public.start_reading_plan(expected uuid, snapshot jsonb) returns uuid
language plpgsql security definer set search_path = '' as $$
declare next_id uuid;
begin
  if not exists (select from reading_sync.owner where uid = (select auth.uid())) then
    raise insufficient_privilege using message = 'Owner sign-in required';
  end if;
  next_id := (snapshot->>'lineage')::uuid;
  -- Serialize with the existing save_plan CAS. Validate and write through its
  -- existing contract so both paths commit the same transition or nothing.
  perform from reading_sync.plan p
    where p.revision = expected and p.plan_id <> next_id for update;
  if found then return public.save_plan(expected, snapshot); end if;
  return (select s.successor_revision from reading_sync.saved_plan s
    where s.revision = expected and s.successor = next_id
      and s.successor_digest = sha256(convert_to(start_reading_plan.snapshot::text, 'UTF8')));
end $$;

create function public.list_saved_reading_plans() returns jsonb
language plpgsql stable security definer set search_path = '' as $$
begin
  if not exists (select from reading_sync.owner where uid = (select auth.uid())) then
    raise insufficient_privilege using message = 'Owner sign-in required';
  end if;
  return coalesce((select jsonb_agg(jsonb_build_object('id', id, 'archived_at', archived_at)
    order by archived_at desc, id) from reading_sync.saved_plan), '[]'::jsonb);
end $$;

create function public.read_saved_reading_plan(plan_id uuid) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
begin
  if not exists (select from reading_sync.owner where uid = (select auth.uid())) then
    raise insufficient_privilege using message = 'Owner sign-in required';
  end if;
  return (select snapshot from reading_sync.saved_plan where id = plan_id);
end $$;

revoke all on function public.start_reading_plan(uuid,jsonb), public.list_saved_reading_plans(),
  public.read_saved_reading_plan(uuid) from public, anon, authenticated;
grant execute on function public.start_reading_plan(uuid,jsonb), public.list_saved_reading_plans(),
  public.read_saved_reading_plan(uuid) to authenticated;
commit;
