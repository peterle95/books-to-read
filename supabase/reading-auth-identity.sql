-- Additive repair after reading-reader-ownership.sql; safe to repeat.
-- Run as the trusted migration administrator (postgres on hosted Supabase).
-- Does not rerun ownership or change rows, memberships or existing RPC owners.
begin;
-- Canonical catalog deparsing must retain auth.uid's schema qualification,
-- even if the SQL editor session happens to include auth in its search path.
set local search_path = '';
do $$ begin
  if to_regnamespace('reading_identity') is null then
    create schema reading_identity;
  end if;
end $$;
revoke all on schema reading_identity from public, anon, authenticated;
grant usage on schema reading_identity to reading_rpc;
-- Deliberately the ONLY administrator-owned definer: no arguments, table
-- access, dynamic SQL or impersonation. All library access still obeys RLS.
create or replace function reading_identity.uid() returns uuid
language sql stable security definer set search_path = '' as $$
  select auth.uid()
$$;
alter function reading_identity.uid() owner to current_user;
revoke all on function reading_identity.uid() from public, anon, authenticated;
grant execute on function reading_identity.uid() to reading_rpc;

do $$
declare obj record;
begin
  if exists (select from pg_roles where rolname = 'reading_partner') then
    grant usage on schema reading_identity to reading_partner;
    grant execute on function reading_identity.uid() to reading_partner;
  end if;
  -- Only application functions already owned by the constrained roles.
  -- CREATE OR REPLACE preserves signatures, owners and EXECUTE ACLs.
  for obj in
    select p.oid, pg_get_functiondef(p.oid) as definition
    from pg_proc p join pg_namespace n on n.oid = p.pronamespace
    join pg_roles r on r.oid = p.proowner
    where n.nspname in ('public', 'reading_sync')
      and r.rolname in ('reading_rpc', 'reading_partner')
      and p.prosrc like '%auth.uid()%'
  loop
    execute replace(obj.definition, 'auth.uid()', 'reading_identity.uid()');
  end loop;
  -- Defaults and policies are separate stored expressions, not function text.
  for obj in
    select c.relname, a.attname from pg_attrdef d
    join pg_class c on c.oid = d.adrelid
    join pg_attribute a on a.attrelid = c.oid and a.attnum = d.adnum
    where c.relnamespace = 'reading_sync'::regnamespace
      and a.attname = 'reader_id'
      and pg_get_expr(d.adbin, d.adrelid) = 'auth.uid()'
  loop
    execute format('alter table reading_sync.%I alter column %I set default reading_identity.uid()',
      obj.relname, obj.attname);
  end loop;
  for obj in
    select c.relname, p.polname, pg_get_expr(p.polqual, p.polrelid) as qual,
      pg_get_expr(p.polwithcheck, p.polrelid) as checked
    from pg_policy p join pg_class c on c.oid = p.polrelid
    where c.relnamespace = 'reading_sync'::regnamespace
      and (pg_get_expr(p.polqual, p.polrelid) like '%auth.uid()%'
        or pg_get_expr(p.polwithcheck, p.polrelid) like '%auth.uid()%')
  loop
    execute format('alter policy %I on reading_sync.%I%s%s', obj.polname, obj.relname,
      case when obj.qual is null then '' else ' using (' ||
        replace(obj.qual, 'auth.uid()', 'reading_identity.uid()') || ')' end,
      case when obj.checked is null then '' else ' with check (' ||
        replace(obj.checked, 'auth.uid()', 'reading_identity.uid()') || ')' end);
  end loop;
end $$;
commit;
