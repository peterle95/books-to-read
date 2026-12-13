-- #112 operator template, NOT a production migration or an app endpoint.
-- Do not run until #111 production gates AND #113 browser isolation pass.
-- See docs/independent-readers-onboarding.md. Substitute UUIDs privately.
begin;
lock table reading_sync.owner in access exclusive mode;
do $$
declare
  original uuid := 'REPLACE_WITH_ORIGINAL_READER_UUID';
  second uuid := 'REPLACE_WITH_SECOND_READER_UUID';
  name text;
  client text;
begin
  if original = second or
     (select count(*) from auth.users where id in (original, second)) <> 2 then
    raise exception 'Expected two distinct Auth identities';
  end if;
  if (select count(*) from reading_sync.owner) <> 1 or
     not exists (select from reading_sync.owner where uid = original) then
    raise exception 'Expected exactly one original approval';
  end if;
  if not exists (
    select from information_schema.columns
    where table_schema = 'reading_sync' and table_name = 'plan'
      and column_name = 'reader_id' and is_nullable = 'NO'
  ) then
    raise exception 'Reader ownership migration required';
  end if;
  if to_regclass('reading_sync.original_reader') is null
     or to_regprocedure('public.is_original_reading_reader()') is null then
    raise exception 'Original reader provenance migration required';
  end if;
  if (select count(*) from reading_sync.original_reader) <> 1 or
     not exists (select from reading_sync.original_reader where reader_id = original) then
    raise exception 'Original reader provenance does not match';
  end if;
  -- Fail closed on common partial-migration or privilege-drift states.
  -- This is not a replacement for the full operator schema/definition inventory.
  if not exists (select from pg_roles where rolname = 'reading_rpc'
      and not rolsuper and not rolbypassrls and not rolcanlogin)
     or exists (
       select from pg_proc p join pg_namespace n on n.oid = p.pronamespace
       where (n.nspname = 'reading_sync' or
         (n.nspname = 'public' and p.proname in (
           'read_plan', 'save_plan', 'save_reading_plan', 'start_reading_plan',
           'list_saved_reading_plans', 'read_saved_reading_plan',
           'archive_offline_reading_plan', 'offer_offline_reading_plan',
           'read_offline_reading_plan', 'resolve_offline_reading_plan',
           'read_retained_reading_sessions', 'is_original_reading_reader')))
         and p.proowner <> 'reading_rpc'::regrole
     ) then
    raise exception 'Incomplete reader ownership schema or ACL';
  end if;
  foreach name in array array['plan', 'saved_plan', 'offline_offer', 'retained_session', 'original_reader'] loop
    if not exists (
      select from pg_class c join pg_namespace n on n.oid = c.relnamespace
      join pg_attribute a on a.attrelid = c.oid
      where n.nspname = 'reading_sync' and c.relname = name
        and c.relrowsecurity and c.relforcerowsecurity
        and c.relowner <> 'reading_rpc'::regrole
        and a.attname = 'reader_id' and a.attnotnull and not a.attisdropped
    ) then
      raise exception 'Incomplete reader ownership schema or ACL';
    end if;
  end loop;
  foreach client in array array['anon', 'authenticated'] loop
    if pg_has_role(client, 'reading_rpc', 'MEMBER')
       or has_function_privilege(client, 'public.save_plan(uuid,jsonb)', 'EXECUTE')
       or exists (
         select from pg_proc p join pg_namespace n on n.oid = p.pronamespace
         where n.nspname = 'reading_sync' and has_function_privilege(client, p.oid, 'EXECUTE')
       ) then
      raise exception 'Incomplete reader ownership schema or ACL';
    end if;
    foreach name in array array['owner', 'plan', 'saved_plan', 'offline_offer', 'retained_session', 'original_reader'] loop
      if has_table_privilege(client, 'reading_sync.' || name, 'SELECT,INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER') then
        raise exception 'Incomplete reader ownership schema or ACL';
      end if;
    end loop;
  end loop;
  -- No snapshots, defaults, history, receipts or preferences are copied.
  insert into reading_sync.owner (singleton, uid) values (true, second);
end $$;
commit;
