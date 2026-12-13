-- Additive #113 candidate ONLY for an older #111 installation with exactly
-- one approval. New #111 includes this mapping. Never run on production
-- without the rollout inventory/backup/restore gates. Do not rerun #111.
-- Substitute the UUID only from verified pre-#111 ownership/backup evidence.
-- One remaining approval alone does NOT prove that it is the historical owner.
-- Apply reading-auth-identity.sql first.
begin;
lock table reading_sync.owner in access exclusive mode;
do $$
declare original uuid := 'REPLACE_WITH_VERIFIED_ORIGINAL_READER_UUID';
begin
  if (select count(*) from reading_sync.owner) <> 1 then
    raise exception 'Expected exactly one original approval; do not infer original ownership';
  end if;
  if not exists (select from reading_sync.owner where uid = original) then
    raise exception 'Original reader evidence does not match sole approval';
  end if;
  if not exists (select from pg_roles where rolname = 'reading_rpc' and not rolsuper and not rolbypassrls and not rolcanlogin)
     or not exists (select from information_schema.columns where table_schema = 'reading_sync'
       and table_name = 'plan' and column_name = 'reader_id' and is_nullable = 'NO') then
    raise exception 'Reader ownership migration required';
  end if;
  if to_regclass('reading_sync.original_reader') is not null then
    raise exception 'Original reader mapping already installed; do not replace it';
  end if;
end $$;
create table reading_sync.original_reader (
  singleton boolean primary key default true check (singleton),
  reader_id uuid not null unique references reading_sync.owner(uid)
);
insert into reading_sync.original_reader (reader_id) select uid from reading_sync.owner;
alter table reading_sync.original_reader enable row level security;
alter table reading_sync.original_reader force row level security;
create policy original_reader_scope on reading_sync.original_reader to reading_rpc
  using (reader_id = (select reading_identity.uid())) with check (reader_id = (select reading_identity.uid()));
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
  if not exists (select from reading_sync.owner where uid = (select reading_identity.uid())) then
    raise insufficient_privilege using message = 'Owner sign-in required';
  end if;
  return exists (select from reading_sync.original_reader where reader_id = (select reading_identity.uid()));
end $$;
revoke all on function public.is_original_reading_reader() from public, anon, authenticated;
grant execute on function public.is_original_reading_reader() to authenticated;
grant create on schema public, reading_sync to reading_rpc;
alter function public.is_original_reading_reader() owner to reading_rpc;
alter function reading_sync.prevent_original_reader_change() owner to reading_rpc;
revoke create on schema public, reading_sync from reading_rpc;
commit;
