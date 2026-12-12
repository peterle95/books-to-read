# Reading plan history: isolated verification

This is the test rollout for [#96](https://github.com/peterle95/books-to-read/issues/96) and [#97](https://github.com/peterle95/books-to-read/issues/97), not a cutover. Do not copy real data into tests, run the migration on production, or use production connection settings.

## Run the synthetic checks

Use Node and Chromium. Install PGlite into a scratch directory, not into the app's dependencies. For example, from the repository root in PowerShell:

```powershell
npm.cmd ci
npx.cmd playwright install chromium
$scratch = Join-Path $PWD '.local-sql-runner'
npm.cmd install --prefix $scratch --no-save --package-lock=false @electric-sql/pglite@0.3.15
$env:NODE_PATH = Join-Path $scratch 'node_modules'
node supabase/test-plan-history.cjs
npm.cmd run test:web -- web-tests/plan-history.spec.js
```

The SQL check uses fresh in-memory PostgreSQL instances with synthetic `anon`, `authenticated`, and `auth.uid()` plumbing, both with and without a published snapshot. It uses no database URL. The browser check intercepts synthetic RPC requests. Neither check exercises hosted Supabase Auth or the PostgREST Data API.

## Optional hosted verification in a disposable Supabase test project

1. Follow [the initial sync setup](pwa-sync.md#set-up-the-intended-free-project) in the **test project only**. Publish a distinguishable synthetic plan with the existing PWA first. Then run [`reading-plan-history.sql`](../supabase/reading-plan-history.sql) once in that project's SQL editor. Keep `reading_sync` out of the Data API's exposed schemas.
2. Start a test origin with `npm run dev`. Open `http://127.0.0.1:4173/books-to-read/?test-plan-history=1` in a fresh browser profile. Configure only the disposable project and its synthetic owner. Preview and adopt the published plan; verify it is unchanged and **Past reading plans** is empty.
3. While synced, choose **New plan**, add a distinct book, and create it. The previous published snapshot should be in **Past reading plans**. Open it and verify its dates, books, and any synthetic reading entries. Leave the archive and confirm the new plan is still current.
4. With only synthetic accounts, verify the owner can call `list_saved_reading_plans` and `read_saved_reading_plan`, and that neither the signed-out client nor the second signed-in account can call either read or `start_reading_plan` successfully. The private tables must not be reachable through the Data API.

The existing snapshot's `lineage` is its reading plan ID, independent of the sync revision. The migration enrolls that existing snapshot as current without rewriting it or creating fictional past plans. A replacement moves the previous snapshot into the private archive in the same transaction as the compare-and-swap. Ordinary edits keep the same ID. The loopback PWA opens saved plans read-only. An online start still requires a synced connection and does not install a new plan locally on a stale or unconfirmed write. The ordinary PWA and unmigrated backend still use the legacy path.

On the loopback test page, open **Current plan schedule revisions**. A previously saved baseline without revision data appears as **Surviving baseline (date unknown)**, without changing the saved plan. A new plan gets a dated initial schedule. Add a rest day or change a book's deadline and open both entries to compare dates, rest days and targets. Logging a session or reopening the next day should not add an entry. After rollover, the same entries appear under **Schedule revisions** in the saved plan. Revision data is part of the checksummed `plan.json`, so it travels with the plan through sync, archival and bundle export; #97 needs no additional SQL.

## Retained sessions (#98)

For isolated tests, apply `reading-sessions-retention.sql` after `reading-plan-history.sql` and run `node supabase/test-retained-sessions.cjs` with the same PGlite setup. No production migration or cutover is implied.

The migration indexes the sessions available in saved and current snapshots by stable session ID, without modifying those snapshots. It watches successful plan writes and direct offline archive inserts. Snapshots remain point-in-time records; the private session store is the cross-plan forecast source. An explicitly deleted session is a tombstone; omission from a plan is not a deletion. When a book is removed before sync, its sessions travel with that plan outside the editable book lists.

On the loopback test page, **Activate queued quarter** appears on or after the queued start. It keeps unfinished books' identities and positions but starts with empty session lists. The Metrics forecast uses retained work per format; each reading projection uses only the matching book's surviving sessions. Sessions from earlier pending offline plans count before reconnecting and once after acknowledgment. The browser's forecast cache and pending overlay are scoped to the signed-in owner and project; sign-out clears the cache.

## Offline activations (#99)

The synthetic checks also exercise [#99](https://github.com/peterle95/books-to-read/issues/99) with [`reading-plan-offline.sql`](../supabase/reading-plan-offline.sql) applied **after** the history SQL. From a linked, synced test PWA, start two plans offline and reload before reconnecting. Earlier offline plans become read-only history; the newest becomes current only if the cloud revision still matches. If it changed, reconnect saves the latest offline snapshot as an owner-only offer without making it current. The owner can review the offer from another device. Either choice checks the reviewed cloud revision: keeping the published plan archives the offer, and using the offer archives the prior current plan. The queued plan is read-only while its choice is pending.

If publication succeeded but its reply was lost, another device may have already archived that plan. Newer local edits then become a separate recovery copy, not a way to reactivate or rewrite the archive. Keep the published plan to resume syncing; view or download the recovery ZIP from **Past reading plans**. The queue is tied to the original project and owner.
