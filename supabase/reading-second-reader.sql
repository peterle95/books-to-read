-- #112 operator template, NOT a production migration or an app endpoint.
-- Do not run until #111 production gates AND #113 browser isolation pass.
-- See docs/independent-readers-onboarding.md. Substitute UUIDs privately.
begin;
lock table reading_sync.owner in access exclusive mode;
do $$
declare
  original uuid := 'REPLACE_WITH_ORIGINAL_READER_UUID';
  second uuid := 'REPLACE_WITH_SECOND_READER_UUID';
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
  -- No snapshots, defaults, history, receipts or preferences are copied.
  insert into reading_sync.owner (singleton, uid) values (true, second);
end $$;
commit;
