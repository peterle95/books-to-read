-- #114 candidate only. No live execution until #115's operational gates pass.
-- Apply after reader ownership and second-reader onboarding. This creates no
-- partnership: an administrator must explicitly designate the pair separately.
-- Apply reading-auth-identity.sql before this script.
begin;
create role reading_partner nologin nosuperuser nocreatedb nocreaterole noinherit nobypassrls;
-- Preserve the automatic PG16+ creator ADMIN grant; regranting it can fail
-- with 0LP01. SET permits owner transfer; INHERIT permits later maintenance.
do $$
begin
  if not exists (select from pg_auth_members
    where roleid = 'reading_partner'::regrole and member = current_user::regrole and admin_option) then
    grant reading_partner to current_user with admin option;
  end if;
end $$;
grant reading_partner to current_user with inherit true, set true;
grant usage on schema reading_sync, public, reading_identity to reading_partner;
grant execute on function reading_identity.uid() to reading_partner;

-- One explicit pair, not "any two approved accounts". Approval alone never
-- grants partner access. No browser endpoint can create or change this row.
create table reading_sync.partner_pair (
  singleton boolean primary key default true check (singleton),
  first_reader uuid not null references reading_sync.owner(uid),
  second_reader uuid not null references reading_sync.owner(uid),
  check (first_reader <> second_reader)
);
alter table reading_sync.partner_pair enable row level security;
alter table reading_sync.partner_pair force row level security;
revoke all on reading_sync.partner_pair from public, anon, authenticated;
grant select on reading_sync.partner_pair to reading_partner;
create policy designated_pair on reading_sync.partner_pair for select to reading_partner
  using ((select reading_identity.uid()) in (first_reader, second_reader));

-- Crucially, do NOT widen reading_rpc's SELECT policies: the existing writer
-- RPCs and helper guards must continue to see only the caller's own rows.
do $$
declare name text;
begin
  foreach name in array array['plan', 'saved_plan', 'offline_offer', 'retained_session'] loop
    execute format('grant select on reading_sync.%I to reading_partner', name);
    execute format('create policy partner_read on reading_sync.%I for select to reading_partner
      using (reader_id in (
        select case when first_reader = (select reading_identity.uid()) then second_reader else first_reader end
        from reading_sync.partner_pair
      ))', name);
  end loop;
end $$;

-- No target ID, session impersonation, configurable GUC or write-capable role.
-- Only library content is projected; auth.users and account credentials are
-- never queried. A single statement gives a consistent deletion/history view.
create function public.read_partner_reading_library() returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare partner uuid;
begin
  select case when first_reader = (select reading_identity.uid()) then second_reader else first_reader end
    into partner from reading_sync.partner_pair;
  if partner is null then
    raise insufficient_privilege using message = 'Designated reading partner required';
  end if;
  return jsonb_build_object(
    'reader_id', partner,
    'current', (select jsonb_build_object('revision', revision, 'snapshot', snapshot)
      from reading_sync.plan where reader_id = partner),
    'saved', coalesce((select jsonb_agg(entry order by archived_at desc, id) from (
      select id, archived_at, jsonb_build_object('id', id, 'archived_at', archived_at,
        'snapshot', snapshot, 'recovery', false) as entry
        from reading_sync.saved_plan where reader_id = partner
      union all
      select id, offered_at, jsonb_build_object('id', id, 'archived_at', offered_at,
        'snapshot', snapshot, 'recovery', true)
        from reading_sync.offline_offer where reader_id = partner and recovery and use_candidate = false
    ) history), '[]'::jsonb),
    'retained', coalesce((select jsonb_agg(to_jsonb(s) - 'reader_id' order by date, position, id)
      from reading_sync.retained_session s where reader_id = partner), '[]'::jsonb)
  );
end $$;
revoke all on function public.read_partner_reading_library() from public, anon, authenticated;
grant execute on function public.read_partner_reading_library() to authenticated;
grant create on schema public to reading_partner;
alter function public.read_partner_reading_library() owner to reading_partner;
revoke create on schema public from reading_partner;
commit;
