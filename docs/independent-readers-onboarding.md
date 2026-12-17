# Two independent readers (#112 local candidate)

**Not deployed. Do not onboard production readers yet.** All #111 production
inventory, backup/restore, Auth and device gates in
[reader-ownership-rollout.md](reader-ownership-rollout.md) remain outstanding.
#113 must prove same-browser account isolation before adding the second
production approval. Separate test profiles do not satisfy that gate.
No switching path or Google OAuth provider is enabled by this slice.
See the separate [#113 browser candidate](reader-offline-isolation.md) for
same-profile account switching, local-data quarantine and recovery limits.
That candidate is not permission to onboard either production device.
The current template also requires immutable original-reader provenance and its
proof RPC. For an older #111 installation, apply the reviewed additive
`reading-original-reader.sql` candidate while exactly one approval remains,
after all inventory/backup/restore gates. If multiple approvals already exist
without provenance, stop rather than guessing an original reader.
The additive template requires a verified historical original UUID from
pre-#111 ownership/backup evidence; a lone remaining approval is not enough.

## Future operator procedure, after both gates pass

1. Record explicit approval for the two intended readers. Disable public signup
   and anonymous sign-in in hosted Auth. Keep only the existing intended provider
   and exact approved redirects. Do not add a registration UI or Google OAuth.
2. Privately invite the second email through the Auth dashboard's administrative
   invitation flow. The reader chooses their own password. Never share passwords,
   invitation links, JWTs, refresh tokens or privileged keys. Confirm the intended
   person and a non-anonymous Auth identity. Auth membership is not library approval.
   After deploying the password-setup surface, follow
   [invitation/recovery redirects and password setup](password-setup.md).
   Do not ask a waiting reader to retry against the old deployed build.
3. Verify both UUIDs, the original approval and #111 schema/ACL inventory privately.
   Keep `reading_sync` unexposed. Preserve backups and unsynced device work; never
   clear browser storage to make a test pass.
4. Rehearse `supabase/reading-second-reader.sql` in the disposable test project.
   After authorization, replace both placeholders in a private copy and execute
   once as the trusted database administrator. It rejects missing/duplicate
   identities, unexpected approvals and an unmigrated schema. Only the second
   approval is inserted: no original data changes or library cloning.
   Do not commit the substituted file. There is no client provisioning API.
5. Before edits, authenticate as the second reader through the genuine Data API:
   current plan must be null; saved plans and retained sessions must be empty;
   original plan/offer IDs must return null. Compare all original snapshots,
   revisions, receipts and deletion markers with the preservation baseline.
6. With synthetic data first, exercise both readers' current/saved plans, queued
   quarters, sessions, scheduling, projections, preferences, import/export,
   offline recovery and deletions. Collide book/session/plan/offer IDs and forge
   revisions; compare both libraries after every operation. Partner reads remain
   unauthorized.
7. Record real Auth, hosted Data API, installed-device and #113 switching evidence
   before rollout approval. Stop on any failure and preserve pending work. Do not
   restore the old singleton schema after multiple libraries exist; follow the
   rehearsed recovery procedure.

## Local checks and limits

Run the commands in the rollout guide. `test-reader-ownership.cjs` exercises the
template with synthetic Auth identities in fresh PGlite databases, then the
existing RPC isolation/preservation checks. Bundles carry scheduling, preferences
and queued-quarter data opaquely; round trips do not prove their complete UI
behavior for two real users. Hosted Auth settings and same-browser storage
isolation are not established by these checks. Rollout remains closed.

The onboarding check compares every original row, including revisions, opaque
snapshots, receipts and tombstones, in all five `reading_sync` tables immediately
before and after approval. Only the second `owner` row may be added. Executing
the template as `authenticated` or `anon` is denied even with the original UUID.
Representative partial-schema/ACL drift is rejected (disabled/unforced RLS,
nullable ownership, reopened legacy writer, direct client table grants,
bypass role or incorrect function owner). These checks are not a full inventory:
policy expressions, keys, complete function definitions and unexpected access
paths still require the #111 operator review.

### Deferred acceptance ledger — after #113, before rollout

These are **not verified by the local SQL or existing browser tests**. Exercise
each with two actual authenticated identities and record both libraries before
and after, including colliding identifiers:

- [ ] Scheduling and schedule-revision persistence remain independent.
- [ ] Queued-quarter editing and activation affect only the owning library.
- [ ] Preferences save/reload independently.
- [ ] Import/export and recovery round-trip only the owning reader's data.
- [ ] Forecasts/projections use only the owning reader's surviving sessions;
      the other reader's tombstones cannot suppress them.
- [ ] Same-browser switching, pending offline work and recovery pass #113.
- [ ] Separate concurrent database connections: hold reader A's current-plan
      row lock while reader B edits/archives/resolves a colliding plan; B must
      complete without waiting for A, and neither library may change unexpectedly.

No PGlite locking test is claimed: the installed PGlite 0.3.15 README explicitly
lists “single user/connection” under Limitations. Concurrent JavaScript promises
against that connection would not exercise competing database transactions.
The locking check requires a disposable multi-connection PostgreSQL/Supabase
instance, not a live production database.
