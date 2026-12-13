# Managed auth schema identity repair

The reported hosted inventory has `auth` owned by `supabase_admin`, with
`postgres` granted USAGE **without grant option**. Function EXECUTE alone does
not permit schema access. PostgreSQL permits a GRANT to complete with a warning
and no effective grant when the issuer has privileges but no grant option.
This explains the observed unchanged `has_schema_privilege` and RPC 42501.
It is not evidence that RLS should be disabled.

Sources:
- [PostgreSQL GRANT, Notes](https://www.postgresql.org/docs/17/sql-grant.html)
- [Supabase managed schema restrictions](https://supabase.com/changelog/34270-restricting-access-on-auth-storage-and-realtime-schemas-on-april-21-2025)
- [PostgreSQL safe SECURITY DEFINER functions](https://www.postgresql.org/docs/17/sql-createfunction.html#SQL-CREATEFUNCTION-SECURITY)

The Supabase restriction notice gives context, not proof of this specific ACL;
the operator's actual ACL and grant-option query establish the diagnosis.

## Proposed operator action (not executed here)

Keep sync paused and retain the verified row-fingerprint baseline and backup.
Review the deployed function/policy/default definitions against the repository.
As the same trusted `postgres` administrator, run the **whole transaction** in
`supabase/reading-auth-identity.sql`, including BEGIN/COMMIT. No UUID substitution
is needed. **Do not rerun ownership or predecessor migrations.** Do not add a
second approval or partner designation to repair sign-in.

Preflight as that administrator: `current_user` must be `postgres`,
`has_database_privilege(current_user, current_database(), 'CREATE')` must be
true for a new identity schema, and
`pg_has_role(current_user, 'reading_rpc', 'USAGE')` and
`pg_has_role(current_user, 'reading_rpc', 'SET')` must both be true.
The installed ownership correction supplies INHERIT/SET membership in this
direction only. It lets postgres maintain reading_rpc-owned functions without
giving reading_rpc any postgres privileges. If an identity schema/function
already exists, inventory its owner and ACLs before proceeding; use the same
administrator, not a constrained function role. An existing partner role needs
the analogous administrator membership for its functions.

The additive repair creates an unexposed `reading_identity` schema and a private
zero-argument `uid()` function owned by the administrator. Its entire body is
`select auth.uid()`, with empty search path. It reads no tables and accepts no
identity to impersonate. Only the constrained RPC roles receive USAGE/EXECUTE;
PUBLIC, anon and authenticated do not. Existing application functions owned by
reading_rpc/reading_partner, reader_id defaults, and reading_sync policies have
their exact `auth.uid()` calls replaced. Their owners, signatures, ACLs and
policy roles stay unchanged. No library rows are modified.
The repair pins its transaction search path too, so catalog deparsing cannot
hide auth qualification because of the SQL editor's session search path.

This is a deliberately narrow SECURITY DEFINER exception: only identity lookup
uses the administrator's managed-schema access. Library queries still execute
as non-table-owning, non-BYPASSRLS roles under forced RLS. Granting membership
in authenticated would inherit unrelated and future privileges, so is rejected.
Do not expose reading_identity through the Data API or grant clients CREATE.

Afterward compare **all** row fingerprints, role attributes/memberships, table
ownership, forced-RLS flags and RPC ACLs with the baseline. Verify:

```sql
select has_schema_privilege('reading_rpc', 'auth', 'USAGE'); -- may remain false
select has_function_privilege('reading_rpc', 'reading_identity.uid()', 'EXECUTE'); -- true
select has_function_privilege('authenticated', 'reading_identity.uid()', 'EXECUTE'); -- false
select pg_get_functiondef('reading_identity.uid()'::regprocedure);
select pg_get_userbyid(proowner) as owner, prosecdef, proconfig, pronargs
from pg_proc where oid = 'reading_identity.uid()'::regprocedure;
-- postgres, true, {"search_path=\"\""}, 0
```

Inspect every application function, policy and reader_id default for remaining
direct auth.uid calls; only the identity bridge should need managed auth access.
Use a genuine authenticated app session to verify read_plan and original-reader
proof, then normal sync/history/retention/offline flows and unapproved denial.
Do not treat an administrator SQL query with no JWT as a sign-in test. Any error:
ROLLBACK if still in transaction, keep writes paused, preserve local pending
work and report the full error. Never reassign library RPCs to postgres.

## Fresh installs and risks

Apply ownership, then **reading-auth-identity.sql before enabling RPC traffic**,
then any approved original-reader/onboarding/partner scripts. The partner and
additive provenance scripts now require this bridge. The repair can also update
an already-installed partner script and can be repeated.

Local PGlite checks reproduce USAGE without grant option under a non-superuser,
the original RPC failure and ineffective GRANT, then exercise identity lookup,
own-library writes and designated partner reads without auth schema access.
They also repair old partner function/policy definitions, compare existing
function OIDs/metadata/ACLs/comments, check every application identity dependency,
and compare all rows and function/schema/policy metadata on repeat execution.
Neither custom role can CREATE in reading_identity, read auth.users or pass an
identity argument. The default fixture checks that the bridge is postgres-owned.
Existing preservation/isolation/offline tests run after the additive repair.
The synthetic non-superuser fixture precreates its owned identity schema;
hosted postgres's CREATE SCHEMA permission must be included in preflight.
PGlite is not the hosted Supabase hooks, real JWT/PostgREST, device acceptance,
backup restoration or a production rehearsal. Hosted execution remains an
operator decision and must be verified; no live access was used here.
