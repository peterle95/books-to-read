# Reader ownership candidate (#111)

**Not deployed. No production inventory, backup, restore, hosted Auth or device
acceptance has been verified. This is not authorization to migrate live data.**
The accepted decision, `docs/adr/0004-independent-readers-with-partner-viewing.md`
(read from the original working tree as a design input), requires preservation
first; onboarding remains gated on #112.

## Accepted boundaries

- Two invite-only readers use separate logins in the existing Supabase project.
  Each independently owns and edits their library; the second starts empty.
- Later partner viewing covers the entire reading library, including supported
  plans, books, progress, history, notes, ratings and preferences. Credentials
  and security tokens remain account-private.
- Partner mode is online-only and view-only: no editing, exports, backup
  downloads or copying into the viewer's library. It cannot prevent manual
  copying of visible information. This migration grants no partner access.
- Each reader's own library remains offline-capable. Account switching requires
  internet; local data, pending edits, recovery records and deletion markers
  must stay associated with their original reader before #112 enables it.
- Public registration, subscriptions, household administration, per-item privacy
  controls and a shared editable library are outside scope.

Ownership rolls out before the second independent account, then partner viewing.
The ADR does not authorize application changes or a live migration by itself.

## What changes

**Managed auth access correction:** apply
[`reading-auth-identity.sql`](../supabase/reading-auth-identity.sql) after ownership
and before enabling RPC traffic or running subsequent scripts. For an already
committed ownership migration, apply only that additive repair; never rerun
ownership. See [diagnosis, operator checks and risks](reading-auth-identity-repair.md).

`supabase/reading-reader-ownership.sql` is a one-time, transactional candidate
after `reading-plan.sql`, `reading-plan-history.sql`,
`reading-sessions-retention.sql`, `reading-plan-offline.sql` and **both stages**
of `reading-plan-legacy-block.sql`. Do not rerun or guess which stages are live.
The migration refuses a missing/ambiguous original reader or an executable legacy
writer. It adds ownership without rewriting snapshots, revisions, IDs, timestamps,
receipt payloads or deletion markers. Schedule revisions, preferences and other
bundle data remain opaque and unchanged.

All twelve RPCs and seven helpers execute through `reading_rpc`, a dedicated
NOLOGIN, non-superuser, non-BYPASSRLS role which owns functions but **not tables**.
Database RLS therefore scopes their queries, locks, guards, triggers and writes,
including internal `save_plan` calls. Composite reader-leading keys scope current
plans, archive/revision receipts, pending offers and retained session tombstones.
The retained-session helper overrides any snapshot-supplied reader ID. Existing
RPC signatures and JSON responses stay unchanged. Direct client table/helper
access and the legacy writer remain revoked.
Only the trusted migration administrator receives membership with ADMIN OPTION,
so future function maintenance does not require a superuser; `reading_rpc` never
inherits that administrator's privileges.

### PostgreSQL 17 creator-membership correction

The original ADMIN regrant can fail as Supabase `postgres` with SQLSTATE
`0LP01` (`ADMIN option cannot be granted back to your own grantor`).
On PG16+, a non-superuser role creator already receives ADMIN from the bootstrap
superuser (`supabase_admin` on Supabase), with SET and INHERIT disabled.
The corrected ownership and partner-viewing scripts preserve that grant, add
ADMIN only when no direct ADMIN grant exists (the superuser test path), and
explicitly grant SET/INHERIT to the trusted administrator for owner transfers
and subsequent function maintenance. They do not grant the function roles any
administrator membership, table ownership, login or RLS bypass.

References: [PostgreSQL 17 role attributes](https://www.postgresql.org/docs/17/role-attributes.html)
and [Supabase managed memberships](https://supabase.com/kb/troubleshooting/cant-revoke-a-role-membership-granted-by-supabase_admin).
Do not revoke/regrant the bootstrap membership or impersonate its grantor.

**After a failed attempt:** first confirm the entire transaction rolled back:
`reading_rpc` absent, `reading_sync.original_reader` absent, no `reader_id`
columns, and the original table/function/ACL inventory unchanged. If any object
remains, stop; do not rerun or patch individual statements. Only after reviewing
this correction, satisfying the existing backup/restore gates, and either
completing rehearsal or explicitly accepting the unverified hosted risk,
and renewing the paused-write comparison baseline, rerun the **whole corrected
ownership script**, including BEGIN/COMMIT, once as the trusted administrator.
Do not rerun predecessor scripts, add the second approval, or run the partner
script as part of this recovery. Any error requires full ROLLBACK and inspection.

No client approval/provisioning API, partner access, Auth changes or account
switching is added. Only the original approval is migrated. **Do not insert a
second approval in production until #112's local-data/account-switching gates pass.**
All future privileged functions must use this constrained role and the approval
check; never replace it with a table-owning or bypass role.

The [#112 onboarding candidate](independent-readers-onboarding.md) documents
explicit second-reader approval. Production also remains blocked on #113's
same-browser isolation checks; the candidate does not enable account switching.
The [#113 browser candidate](reader-offline-isolation.md) defines reader-scoped
storage and conservative legacy quarantine. It does not satisfy the hosted,
installed-device or production-recovery gates below.
New #111 also captures immutable original-reader provenance before a second
approval. Older #111 installations with one approval use the additive
`supabase/reading-original-reader.sql`; never rerun ownership migration or infer
the original identity from two approvals. Its UUID placeholder requires verified
pre-#111 ownership/backup evidence, even when only one approval remains.
See the #113 guide for recovery gates.

## Required preflight evidence — all outstanding

An authorized operator must record dated, access-controlled evidence without
committing credentials, real bundles, Auth records or security tokens:

1. Inventory the actual project/Postgres version, exposed schemas, table columns,
   generated expressions, keys/indexes, policies, triggers, role memberships,
   ACLs and **full function definitions/owners**. Compare every object against
   the five predecessor scripts and candidate. Inventory extra functions,
   views, scheduled jobs and grants; stop if any alternate path can access the
   library outside the constrained role. Confirm this role does not already
   exist. Repository files do not establish deployment state.
2. Verify the one original `auth.users` UUID matches `reading_sync.owner`;
   enumerate cloud tables and any data held outside bundles. Confirm retained
   history and offline cutover stages are actually installed. Resolve every
   discrepancy by a separately reviewed migration, not ad-hoc live edits.
3. Verify invite-only Auth settings: public signup and anonymous sign-in disabled,
   intended providers/redirects only, no unapproved identities in the approval
   table. Keep `reading_sync` unexposed. Confirm default/public EXECUTE grants
   cannot reopen helpers or the legacy writer.
4. Inventory installed Windows/Galaxy builds and service-worker versions.
   Demonstrate they call `save_reading_plan`, handle 42501 without losing local
   work, and can sync/history/recover/delete correctly. Preserve offline pending
   plans, recovery offers, local deletion markers and exported bundles before
   updating. Do not clear browser storage. Account switching remains disabled.
5. Rehearse the complete migration against a disposable **Supabase** instance
   matching the deployed version/role capabilities, first with synthetic data,
   then an approved restored copy in a suitably protected environment. In-memory
   PostgreSQL is not proof of managed role-transfer privileges, PostgREST schema
   cache behavior, JWT validation or hosted Auth configuration.

## Backup, restore and recovery gate — outstanding

Before any live change, pause sync writes and drain in-flight requests. Export
device bundles/pending recovery records separately: a cloud backup cannot capture
unsynced browser edits. Obtain an authorized database backup including schema,
data, grants, function owners/definitions, approval/Auth identity dependencies and
role definitions needed for restoration. Follow the project's supported Supabase
backup/restore procedure and record backup ID/time, integrity hash and retention.
Do not treat a bundle ZIP as a full database backup.

**Restore it before migrating:** into a separate protected project with compatible
Postgres/Auth dependencies. Compare every row of all five `reading_sync` tables,
snapshot hashes, current/saved identities, revisions, rollover/offline receipts,
retained history/tombstones and original Auth UUID. Exercise read/edit/sync,
rollover retry, offer resolution/recovery, forecast and deletion without
resurrection. Record observed restore time and prove the restored account can
sign in; ensure email/jobs/integrations cannot affect production. Stop if exact
restoration or identity continuity cannot be demonstrated.
After provenance is installed, backups/restoration must also include and verify
`reading_sync.original_reader`, its immutable trigger, RLS/ACLs and proof RPC.
Never recreate the original mapping from a restored set of multiple approvals.

Reserve an announced sync maintenance window long enough for the measured
backup, migration and verification, with a named operator and recovery decision
deadline. Actual duration is not yet measured. Offline own-library editing may
continue only if pending work is safely retained; never acknowledge a failed
cloud write as synced.

During the window, capture a final consistent backup and comparison baseline;
apply the reviewed transaction once. Compare every existing row after removing
only the new `reader_id` field. Verify all rows belong to the original UUID.
Check function owners/ACLs, no client role membership in `reading_rpc`, role
attributes and non-role-owned RLS tables before reopening sync. Use the genuine
authenticated Data API (not a service key) to exercise every RPC and deny signed
out, unapproved and forged-ID requests. Verify stale `save_plan` is denied while
internal rollover calls still work. Recheck both installed devices and then
resume sync, monitoring rejected writes and preservation checks.

Before COMMIT, any failure must roll back the entire transaction. After COMMIT,
there is deliberately **no automatic down migration**: dropping reader columns
or reverting to singleton/global keys can destroy or mix libraries. If acceptance
fails, keep sync paused, preserve all post-backup writes/recovery data, restore
the verified backup using the rehearsed procedure, compare it and reconcile
subsequent work before resuming. Never simply regrant legacy writes or transfer
functions back to a bypass owner. Once multiple readers exist, restoration to the
old single-reader schema is not a safe rollback.

## Local checks

Use the scratch PGlite 0.3.15 setup in [pwa-plan-history-test.md](pwa-plan-history-test.md);
no project URL or credentials are used:

```powershell
npm.cmd ci
npx.cmd playwright install chromium
node supabase/test-plan-history.cjs
node supabase/test-retained-sessions.cjs
node supabase/test-reader-ownership.cjs
node supabase/test-original-reader.cjs
$env:TEST_READER_OWNERSHIP = '1'
node supabase/test-retained-sessions.cjs
Remove-Item Env:TEST_READER_OWNERSHIP
npx.cmd playwright test web-tests/supabase-access.spec.js web-tests/history-sync-verification.spec.js web-tests/plan-history.spec.js
npm.cmd run build
```

The ownership test provisions another synthetic approval **only as test
administrator**, never through an app endpoint. It tests all RPC denials, exact
preservation, reader-colliding IDs, forged retained ownership, scoped guards,
archive retries, and private helper/role access. Concurrency under hosted load,
live preservation, real Auth, device/offline acceptance and backup recovery
remain manual gates; local passes do not satisfy them.

Migrated pending-offer checks exercise activation, keeping current while
archiving the offer, and keeping a separate recovery copy. Each branch checks
current/saved snapshots, receipts, retained tombstones, stale decisions, late
exact/opposite retries after another edit, and an unchanged second-reader
library with colliding plan/session/offer IDs.

The role-creator regression runs both full migrations under a synthetic
non-superuser CREATEROLE administrator, with default creator membership and
`createrole_self_grant = 'inherit, set'`. It checks ADMIN/SET/INHERIT, unchanged
bootstrap ADMIN membership, later function maintenance, constrained role
attributes, non-table ownership and no client membership. PGlite 0.3.15 runs
PostgreSQL 17.5, not the hosted 17.12 Supabase hooks/configuration; a matching
disposable Supabase rehearsal remains the recommended verification. The operator
has explicitly waived that rehearsal for this correction; hosted behavior is
therefore an accepted unverified risk, not a completed gate. This waiver does
not establish backup/restore, live preservation or device acceptance.
