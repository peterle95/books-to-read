# History sync cutover (#102)

Rehearsal and go/no-go for moving the installed PWAs (Windows and Galaxy) onto the integrated history release. Do not touch the live project until every automated check passes and the manual checklist below is complete against synthetic data.

## Automated checks (no Supabase project)

```powershell
npx.cmd playwright test web-tests/history-sync-verification.spec.js web-tests/supabase-access.spec.js web-tests/plan-history.spec.js
```

- `history-sync-verification.spec.js` (mocked Supabase, synthetic plans): backfill, schedule revisions, offline rollover and conflict review, session dedup in the forecast, signed-out ZIP restore, deletion without resurrection, stale-write rejection, and a cached build whose cloud writes are refused while local work and ZIP export still work.
- `supabase-access.spec.js` (static scan of `supabase/*.sql`): private tables live only in `reading_sync` with no client grants or policies, every `public.*` RPC is `security definer`, has a pinned `search_path` and an owner check, and is executable by `authenticated` only. Legacy `save_plan` writes still go through the archive trigger.
- `node supabase/test-plan-history.cjs` and `node supabase/test-retained-sessions.cjs` (PGlite, see [pwa-plan-history-test.md](pwa-plan-history-test.md)) cover the SQL behaviour.

Known gap: the server cannot yet tell a cached pre-history build from the current build. Both call `save_plan`, so revoking it would also block the new app. The archive trigger already stops a legacy write from bypassing preservation. Before you can actually block legacy writes, the client needs its own RPC (or a version check).

## Manual installed-PWA checklist

Do both devices. Use synthetic plans only, and export a ZIP of every real plan before you start.

1. **Before.** On each device, record the app version in Settings and the service-worker cache name (Windows: DevTools > Application). Export a ZIP and check all four files outside the browser.
2. **Update.** Reopen the installed PWA until the new build is active. On Windows, close every tab and window. On the Galaxy, swipe the app away and reopen it. Confirm the version changed.
3. **Backfill.** Sign in on the Galaxy and publish, then adopt on Windows. Past reading plans is empty, and schedule revisions show only "Surviving baseline (date unknown)".
4. **Revisions.** Add a rest day on one device. The other device shows the same revision after sync.
5. **Offline rollover.** Put both devices in airplane mode and start a new plan on each. Reconnect Windows first, then the Galaxy. The Galaxy asks you to choose a plan. Choose one, then check that the other plan appears in Past reading plans.
6. **Sessions and forecast.** Log the same session offline on one device and sync. Both devices show one session, and the forecast pace matches.
7. **Restore.** Sign out on one device and import the ZIP from step 1. Nothing uploads, and the cloud plan is unchanged.
8. **Deletion.** Use Delete from all plans on one device. Reopen the other device. The book does not come back.
9. **Stale write.** Edit offline on one device while the other publishes, then reconnect. The newer cloud edit and the offline session both survive.
10. **Cached build.** Keep a third profile or browser on the old build, and do not update it. After cutover, its edits stay local, it never shows "Synced" with new data, and Export bundle ZIP still works.

## Evidence to collect

Save evidence under `docs/evidence/<date>-cutover/`:

- Version and cache name on each device, before and after the update
- Screenshots of the sync status, Past reading plans and schedule revisions for each step
- ZIPs exported before and after the rehearsal, plus their `manifest.json` hashes
- Supabase logs for the rehearsal window that show only `authenticated` RPC calls and no direct table access
- Playwright output from the automated checks, with the commit SHA

## Stop conditions

Stop, do not cut over, and restore from the ZIPs if any of these happens:

- An automated check fails, or a SQL migration errors or needs manual edits.
- A device shows a plan, book or session that it should not have, or a deleted book reappears.
- A session is lost or duplicated, or the forecast differs between devices.
- A stale write overwrites a newer cloud edit, or a conflict resolves without asking you.
- An anon or non-owner client can read or write anything.
- The cached build reaches "Synced" after cutover, or loses local edits or the ability to export a ZIP.
- A device cannot finish updating to the new build.
