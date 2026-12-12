-- Issue #103: apply after reading-plan-offline.sql. Step 1 may run before the
-- history-aware PWA is deployed; run step 2 only after every device has it.

-- Step 1: history-aware write RPC. Same CAS contract and validation as
-- save_plan, which it calls as the function owner.
begin;
create function public.save_reading_plan(expected uuid, snapshot jsonb) returns uuid
language plpgsql security definer set search_path = '' as $$
begin
  if not exists (select from reading_sync.owner where uid = (select auth.uid())) then
    raise insufficient_privilege using message = 'Owner sign-in required';
  end if;
  return public.save_plan(expected, snapshot);
end $$;
revoke all on function public.save_reading_plan(uuid,jsonb) from public, anon, authenticated;
grant execute on function public.save_reading_plan(uuid,jsonb) to authenticated;
commit;

-- Step 2 (final, separate): refuse cached pre-history builds. save_plan stays
-- callable by its owner, so save_reading_plan and start_reading_plan still work.
begin;
revoke all on function public.save_plan(uuid,jsonb) from public, anon, authenticated;
commit;
