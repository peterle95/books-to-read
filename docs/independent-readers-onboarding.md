# Two independent readers (#112 local candidate)

**Not deployed. Do not onboard production readers yet.** All #111 production
inventory, backup/restore, Auth and device gates in
[reader-ownership-rollout.md](reader-ownership-rollout.md) remain outstanding.
#113 must prove same-browser account isolation before adding the second
production approval. Separate test profiles do not satisfy that gate.
No switching path or Google OAuth provider is enabled by this slice.

## Future operator procedure, after both gates pass

1. Record explicit approval for the two intended readers. Disable public signup
   and anonymous sign-in in hosted Auth. Keep only the existing intended provider
   and exact approved redirects. Do not add a registration UI or Google OAuth.
2. Privately invite the second email through the Auth dashboard's administrative
   invitation flow. The reader chooses their own password. Never share passwords,
   invitation links, JWTs, refresh tokens or privileged keys. Confirm the intended
   person and a non-anonymous Auth identity. Auth membership is not library approval.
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
