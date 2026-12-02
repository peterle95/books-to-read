# Link the Galaxy and Windows reading-plan PWAs

Sync is off until you choose a copy in **Settings**. After linking, an open, online PWA saves locally first, then checks the published plan after each save, on reconnect, on return, and periodically. The other device can be off. Closed apps do not sync. **Synced** means the currently saved plan was confirmed, not that an unsaved form or the other device has caught up.

## Set up the intended Free project

1. Check [Supabase pricing](https://supabase.com/pricing) and the project dashboard at setup. Use a Free organization with no payment card, no trial, no paid add-ons or upgrades. Stop if this is unavailable. Record the date, tier, quotas and pause/resume terms in your private acceptance notes.
2. In Authentication, enable email/password and create a confirmed owner user with a strong password. Disable public signups. For the access test, create a second confirmed synthetic user; only the configured UUID will be permitted.
3. Run [`supabase/reading-plan.sql`](../supabase/reading-plan.sql) **once** in the project SQL editor after replacing `REPLACE_WITH_OWNER_USER_UUID` with the owner's Auth user UUID. Keep `reading_sync` out of the Data API's exposed schemas; expose `public` for the two RPCs. The tables have no client grants. This setup keeps one row and no application archive. No Edge Functions, scheduled jobs or Realtime setup.
4. From the project's Connect/API settings, copy the HTTPS project URL and **publishable** (`sb_publishable_…`) key. Enter these and the same owner's sign-in under **Settings → Connection and recovery** on each test installation. Never enter a secret key. The password is sent to Supabase Auth and is not saved by the app. Sign-out removes this installation's saved tokens, not the local plan.

## Acceptance before real data

Use the **intended Free project** and two isolated installed PWAs (Windows and Galaxy Z Fold6). For instance, deploy the same `web/` build to a separate HTTPS origin that installs separately from the everyday PWA. A different path on the same origin shares storage. Confirm the test installations have no real books before creating dummy plans. Do not copy real data into tests or publish backups, credentials, or network traces.

| Check | Evidence to record privately |
|---|---|
| Access | Signed out, the Data API cannot read or save via either RPC. The second test account also gets denied for both; the owner can read and conditionally save. Use the project's API client or a local REST client with the public key and appropriate test user session. Verify there is no direct table read/write via the Data API. |
| First link | Create distinguishable test plans. Export each ZIP separately; open it and inspect all four JSON files. Sign in; neither changes. **Publish this plan** on the test Galaxy, wait for **Synced**, then preview and **Adopt published plan** on test Windows. |
| Catch-up and merge | With Windows off, log a session on the Galaxy. Close the Galaxy, open Windows and check it arrives. Repeat in reverse. Also leave Windows open on Books, rename a book on the Galaxy, wait for **Synced**, and close the Galaxy. Verify the new title appears on Windows without tapping or reloading. Log two compatible offline sessions, reconnect and check both dates, positions and contributions on both devices. |
| Conflict | Correct one session offline while deleting it on the other device. Also log an unrelated session. Review must show both choices and hold the *entire* upload until confirmed. After confirmation check both installed PWAs, including the unrelated session. |
| Actual stale write | Using browser developer tools on one installed test PWA (remote inspect on Android if needed), pause at the `save_plan` request **after** it has captured its expected revision. Save a different edit from the other PWA and wait for **Synced**. Resume the delayed request. Record the two different expected/current revisions and the RPC's `null` stale result, then verify catch-up and preservation/review. Use only synthetic plans; redact tokens. |
| Outage and recovery | Block requests to the Supabase origin or go offline on each test installation. Save locally, reload, export a ZIP, sign out, and restore its four extracted files without an upload. Remove the block, sign back in and explicitly resume. Verify catch-up and that the dashboard shortcut opens the intended project. No need to pause a project or wait for a real pause. |
| Retire dummy copies | Sign out on **both** test installations, remove them and clear **only their isolated origins**. With both retired, confirm the row is synthetic in the dashboard and delete that row in `reading_sync.plan`. Verify an owner read returns no snapshot. Remove the extra test account. |

Stop before linking the everyday PWAs if any required check fails. Browser simulations do not approve this gate.

## Cut over and recover

- Export separate Galaxy and Windows ZIPs outside their browsers; verify `plan.json`, `books.json`, `sessions.json`, and `manifest.json` are readable. **Publish from the Galaxy first.** Wait for **Synced**. On Windows, preview and adopt the published Galaxy plan. Compare a book and a recent reading session on both; don't create conflicts in real data.
- If an upload cannot be confirmed, keep working locally. **Retry now** checks the server before resending. If the project might be paused, use **Open Supabase to resume sync** and resume it in the dashboard. Quota, network, invalid-data and sign-in failures are not evidence of an empty cloud plan.
- When **Review changes** appears, open it and use **Compare both values** to read each choice before confirming. You can also correct a session in the local history editor. A changed local or published plan requires a fresh confirmation. Starting a new plan or importing a replacement does not mix histories from different quarters.
- If offered whole-plan recovery, export the available copies before choosing. An existing published plan can be adopted; the recovery action **Publish this plan** only creates a missing row. To start over from local data instead of an existing row, disconnect both devices, back up and verify both copies, then clear the project snapshot in the dashboard before publishing the chosen copy.
- To restore without uploading: sign out, extract the ZIP outside the browser, import all four files, and inspect the restored plan. Signing in again on a paused installation requires **Resume automatic sync**. Do not clear browser storage to fix sync.
