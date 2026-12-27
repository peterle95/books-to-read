# Reading Plan web app

The [installable web app](https://peterle95.github.io/books-to-read/) is the only supported app. It works offline after the first online load and supports structured reading plans, books, reading history, schedules and projections. Optional [owner-only sync between PWAs](../docs/pwa-sync.md) keeps one current plan on Supabase Free. Clearing site data or losing the device can erase saved data; keep exported backups outside the browser.

## Transfer a bundle

To import an existing plan, copy its `reading_plan_data/` directory or extract a bundle ZIP into a new empty folder. In **Settings**, select `plan.json`, `books.json`, `sessions.json`, and `manifest.json` together, then import. Validation runs before confirmation. Unedited data files retain their original bytes. Structured edits update the affected files and manifest checksums. Positive session-chain amount mismatches are repaired in canonical session order; invalid or regressing progress is rejected before replacement.

New PWA exports include the plan ID in `manifest.json`. Restoring a matching plan replaces that snapshot rather than merging its sessions or creating a duplicate. An archived plan stays archived when restored. When an older backup has no ID and plans already exist on the device, choose which plan to restore or import it separately. Importing a separate plan makes it current and keeps the previous plan under **Plans archived on this device**, where you can export it. This archive is browser-local and is not synced. Back up the current plan before restoring and use one active editor per installation, including browser tabs.

## Books and reading history

Add, edit or delete physical, digital and audio books. Set a position to insert or reorder a book within its format; book edits retain stable IDs and history. Groups that would no longer be consecutive are removed. Page ranges are inclusive. Audiobook range and time-left fields accept whole seconds, `HH:MM` or `HH:MM:SS`.

Record a reading session using a date and page reached, or audiobook time left. History supports backdated and same-day sessions, correction and deletion. Active sessions must advance in canonical order (date, position, stable ID). Contributions are recalculated after edits; deletions retain tombstones and recalculate the remaining history. Progress updates never replace the baseline schedule. Wait for the saved message before closing or transferring.

**Delete this book** offers two choices. **Remove from this plan** removes the book; when plan history is available its reading sessions are kept for forecasts and history, otherwise they are removed with it. **Remove and delete book data** asks for a second confirmation and then erases the book's sessions and progress from every reading-plan snapshot (saved plan) on this device and in sync. Forecasts no longer count them. Each saved plan keeps the book's baseline schedule and deadline override. A small deletion marker stays on this device and in the plan so that stale sync data or an older backup cannot bring the erased data back. Backup files you already downloaded are not rewritten and still contain the data; restoring one on this device strips the erased sessions again. Delete such files yourself if needed.

## CSV compatibility

Import a CSV plan or export the current plan to CSV, including ranges, progress, rest days and simultaneous groups. Import validates before confirmation and replaces current books and history; an existing next-quarter plan is retained. CSV does not contain page density, history, stable IDs, overrides or planned books, so it is not a complete backup. Use bundle ZIPs for complete transfers. Only open trusted CSVs in spreadsheet software, which may interpret titles as formulas.

## Back up

**Export bundle ZIP** backs up the complete structured plan using the four JSON files. It does not include unsaved form fields; re-enter those if needed. The reminder appears when no backup has been requested on this device or the last request was more than a week ago; exporting resets it. Verify the download completed and keep the ZIP somewhere other than this browser. Installation does not protect browser storage from eviction or deletion.

## Schedule the plan

The **Plan** screen opens on its **Plan** section each time you return. Use the buttons at the top to switch between **Plan**, **Reading schedule**, and **Reading projections**.

In **Plan → New plan**, choose the start and finish dates and optionally add books. Replacing an existing plan this way clears its books, reading history, rest days, and queued quarters only after the new plan saves. **Reading schedule** shows the saved baseline in pages for physical and digital books and seconds for audiobooks.

The **original pace** updates automatically when a plan is created or books, book ranges, book order, groups, or rest days change. Book and group edits update only the affected format. **Required now** is what you need to read each reading day to reach the baseline finish; reading history updates this pace and projections without changing the baseline. Saved dates, rest days, groups, overrides and baselines are included in bundle exports.

The web app schedules physical books on reading days only, even when all books have the same page density. Choose **Light**, **Standard**, or **Dense** based on how long a page usually takes you to read. Mixed densities give dense books more time and light books less, with a larger adjustment when there are more pages per reading day. The plan still shows actual pages. Adding a physical book or editing its density during the plan reschedules only unfinished work from today. Page density carries into the next quarter and is kept in sync and bundle backups.

Simultaneous groups stored in a bundle are scheduled together. To plan one, choose two or more adjacent books in **Books**. The members share a start date and finish, and the schedule updates as soon as you save or remove the group.

A **deadline override** gives one book an independent schedule immediately: its baseline finish becomes the override date and its target is recalculated from its remaining work. When the book belongs to a group, the other members stay grouped with their shared schedule. **Clear** returns the book to the plan finish date, or to the group's shared finish when another group member still supplies one.

Set or clear deadline and start-date overrides in **Books**. A **start-date override** chooses an independent start while retaining the book's deadline. Its target uses remaining work and available reading days. Overrides persist across recalculation and transfer. Summary settings control the optional metrics and are saved in `plan.json`.

## Reading projections

After importing a bundle, **Reading projections** estimates when each book will be finished from its recorded reading history, separately from the baseline schedule and deadline. The estimate and its approximate 80% range follow the forecast in [docs/reading-projections.md](../docs/reading-projections.md): they use the whole history, treat same-day sessions as one day, exclude deleted and future-dated sessions, and skip rest days. A range needs seven completed observation days and positive mean progress; otherwise the table says why it is unavailable. Projections never change the baseline schedule, required pace or stored bundle, and the range is an estimate rather than a guarantee.

**Charts** shows Target and Actual progress, read/required per day, and Projection with its approximate 80% range. Use the line buttons above the chart to show or hide each series. **What if** and **Original plan** start off. The main panel shows pages/time; read/required per day has its own strip below it, capped near your biggest real reading day (or twice today's required pace). Use either panel's corner control to expand it; expanding the daily strip reveals its full value range. Tap a day to inspect its amounts. The **Book** picker defaults to **Reading Now** (slate): only started, unfinished books appear. Switch to **All** (green) to include completed and unstarted books. Chart display is bounded to ten years around today. **Metrics** has Overview, Forecast and Timeline tabs, beside the chart on wider screens or in a separate view on phones. In Forecast, try a pace to compare book dates against your observed pace and show the What-if line for that format. Neither the experiment nor the chart buttons change the saved plan. A saved next-quarter plan can be previewed without activating it.

Projection and the observed-pace Forecast split a format's reading pace equally among unfinished books in a simultaneous group. When one finishes, the others share the freed pace. What if still splits pace by remaining work, so group members finish together. The saved schedule is unchanged.

**Explore view** is on by default. Wheel over either plot or pinch with two fingers to zoom dates around the pointer/finger midpoint; drag to move through dates. Both panels stay date-aligned, with their existing value scales and calculations unchanged. Zoom is bounded between one day and the book's full chart window. With the chart focused, **+ / -** zoom, **Left / Right** pan, and **Home** resets; a double-click also resets. Turning **Explore view** off restores all dates and normal touch scrolling/browser pinch through the chart. Custom touch handling is scoped to the chart, not the page; wheel events over axes/controls and Ctrl/Command+wheel remain native (including trackpad pinch reported as Ctrl+wheel). Zoom survives resizing, projection toggles and panel expansion, but resets on changing books/plans or leaving Charts; it is never saved to the reading plan. Touch behavior still needs physical-device verification.

On phones, tap **Lines** to choose which series to show. Open the **+** menu for **Explore view** and **Reset view**. The red **Reset view** button restores the full timeline without changing Explore mode or panel expansion.

Hover either plot with a mouse to show a crosshair cursor and dashed guides. The vertical guides align dates across both panels; the horizontal guide follows the mouse within the hovered panel. These visual guides also work with Explore view off and do not select a day or change saved data.

## Plan the next quarter

**Plan next quarter** opens the first draft. Use **Add queued quarter** for another. The suggested dates are the first free full calendar quarter after both today and the current plan's finish date. Under **Change dates**, move to a later free calendar quarter or set a custom range. Dates are inclusive: the start must be after the current plan ends, and no two drafts can share a day. Gaps are fine.

Add books by format, title, and page or time range. **Update selected** keeps a book's ID; **Remove selected** takes it out of the draft. **Save plan** stores the dates and books without changing the current reading plan. The Plan screen lists the drafts by start date. Edit or delete each draft separately. If an older draft overlaps the current plan, edit or delete it before adding another.

Only the first draft can be activated, on or after its start date. Activation carries unfinished books forward before the queued books and leaves later drafts intact. Drafts with saved end dates, or with another draft behind them, use their saved ranges. An untouched legacy calendar draft on its own still rolls forward to the calendar quarter containing today if activated late.

The ordinary app archives the outgoing plan under **Settings → Plans archived on this device** before making the queued quarter current. If signed in, sync the outgoing plan before activating. The replacement then uses ordinary sync; a competing published change is reviewed before replacing it.

The queue travels with bundle ZIPs and sync. Existing single drafts appear without changing their dates or books. Independent edits to different drafts can sync together. If drafts overlap, review the competing ranges before publishing. The first draft's custom finish date is also stored as `planned_quarter_end_date` in `books.json`, and an earlier single-draft app preserves that field when it rewrites the first draft, so a book-only edit there does not lose the saved dates. Update each installation before managing the queue: the earlier single-draft app only shows the first draft, treats custom dates as its calendar quarter, and rejects saving a draft whose start is not a calendar quarter boundary. Its ordinary edits retain later drafts, but older whole-plan replacements can discard them, and older date edits can create a conflict. Back up before rolling back to an older version.

## Deploy and install

In the repository's **Settings → Pages**, select **GitHub Actions** as the build and deployment source. **Deploy web app** runs the required checks on pull requests to `main` without publishing. A push to `main` or a manual run from `main` publishes this directory only after those checks pass. Confirm the workflow succeeds and open its Pages URL over HTTPS. On Android, use the browser's **Install app** or **Add to Home screen** menu. Wording and availability depend on the browser.

## Update the app

Every deployment publishes a new app version. The app looks for an update when it opens or regains focus, but discovery timing is a browser decision and is not promised. When an update is found, a notice at the top of the page says so and the app keeps running: nothing reloads on its own, so an edit in progress is not interrupted. **Reload to update** applies the update when you choose.

Updates replace only the cached app files. The reading schedule and imported bundle stay in this browser across versions, so no migration step is needed between current versions.

## Release verification

The [#44 verification record](../docs/web-release-verification.md) documents the earlier comparison with the native apps. Automated Chromium tests do not replace verification on a real device.

### Verify on a real device

1. Open the Pages URL online on Android and install the app from the browser menu.
2. Open the installed app, import a copied real plan, save a structured book/session edit, and reload to check it remains.
3. Wait for the initial load to finish, close the app, enable airplane mode, and reopen it. Check books, history, schedules, charts and planned books remain available and can be edited and saved.
4. Disable airplane mode and confirm the source files used for import are unchanged.
5. After a new deployment, reopen or refocus the installed app until the update notice appears. Leave an edit unsaved, check the app has not reloaded by itself, then use **Reload to update** and confirm the saved plan, schedule and bundle are still there.
6. Export a bundle ZIP and confirm the backup reminder disappears. Extract the four JSON files and import them in a separate browser profile without sync enabled. Confirm the saved edits are present and that the reminder returns in the original profile once a week has passed without an export.

Real-device verification has not been performed by the automated tests. PWA installation, update discovery and offline storage behavior vary by browser and operating system.

## Automated checks

From the repository root, use Node 22. Run `npm run build` to check browser JavaScript syntax, the manifest, and required site files without a bundler or browser. Neither this check nor the browser suite requires Python.

**Production gate:** `Pages checks` runs `npm run build` on PRs into `main` and on `main` itself. The workflow versions the offline cache before validating the site, then publishes that same directory automatically from `main` only if the checks pass. The repository ruleset requires `Pages checks` on up-to-date PRs before merging.

**Full browser suite (optional):** Select **Actions → Full browser tests → Run workflow** on GitHub, or run `npm ci`, `npx playwright install chromium`, and `npm run test:web` locally. The suite serves the app at the Pages subpath and covers offline edits, schedules, groups, overrides, history repair, quarter rollover, charts/metrics, CSV, and bundle loading. The release tests round-trip a synthetic bundle and check that its source files are untouched.

The update test publishes a simulated deployment through the test server, then checks that the notice appears without reloading the page, that an edit is untouched, and that saved data survives applying the update. The backup test checks the export, the reminder, and that the reminder returns once the last backup is a week old.
