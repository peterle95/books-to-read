# Reading Plan PWA sync: Wayfinder and decision record

The goal was to sync one reader’s full plan and reading history between Windows and a Galaxy Z Fold6 for $0. The Galaxy held the authoritative copy. Either device needed to keep working offline and catch up later without the other device running. This page records why we chose this design and what we learned during setup. For the procedure, use [the setup, acceptance, and recovery guide](pwa-sync.md).

## Wayfinder map

[Planning map #74](https://github.com/peterle95/books-to-read/issues/74) → storage and service research → merge, rollout, and revision decisions → [implementation #82](https://github.com/peterle95/books-to-read/issues/82) → [core implementation PR #84](https://github.com/peterle95/books-to-read/pull/84).

| Decision | What we settled on |
|---|---|
| [#78 — Cloud files or GitHub storage](https://github.com/peterle95/books-to-read/issues/78#issuecomment-7257022319) | No verified GitHub Pages-only option met both automatic sync and stale-write protection. OneDrive remained conditional. Keep Pages as the host, not the sync store. |
| [#75 — Managed backend research](https://github.com/peterle95/books-to-read/issues/75#issuecomment-7257025497) | Firebase Spark was a viable candidate, subject to terms and device checks. Other options brought inactivity or authentication trade-offs. |
| [#76 — Service selection](https://github.com/peterle95/books-to-read/issues/76#issuecomment-7257479975) | Use Supabase Free with owner-only access. No card, trial, or paid upgrade. If the project pauses, the owner resumes it in the dashboard; the PWA keeps working locally. |
| [#77 — Merge and review](https://github.com/peterle95/books-to-read/issues/77#issuecomment-7316063303) | Three-way merge against the last confirmed snapshot. Keep compatible edits, canonical session order, and baseline schedules. Hold the entire upload until the reader confirms a valid conflict resolution. |
| [#79 — First link and acceptance](https://github.com/peterle95/books-to-read/issues/79#issuecomment-7316420748) | Back up both real copies separately. Publish from the Galaxy first; preview and explicitly adopt on Windows. Test with dummy data in isolated installations first. Simulate an outage rather than forcing a real pause. |
| [#80 — Snapshot and revision contract](https://github.com/peterle95/books-to-read/issues/80#issuecomment-7316672898) | Keep one private active snapshot, not a quarter archive. Check the expected sync revision atomically; it is separate from the bundle manifest revision. First publish and recovery use create-if-absent. Preserve local edits and read before retrying an uncertain upload. |

After linking, sync runs on open, return, reconnect, local save, and periodic checks while the PWA is open. It does not run while closed. Signing in alone neither uploads nor replaces a plan. The four-file ZIP remains an independent backup and can be restored while signed out. A replacing import or a new plan changes the plan’s identity; a competing edit to the previous plan is not silently folded into the replacement.

## What we learned during setup

1. **Set up Supabase once.** Enable email/password sign-in, disable public signups and anonymous sign-ins, and create two confirmed Auth users: the owner and a temporary non-owner for the access check. Run [`supabase/reading-plan.sql`](../supabase/reading-plan.sql) once with the owner’s **Auth User UID**, not the project reference. Keep `public` exposed to the Data API for the two RPCs, and keep `reading_sync` private. Before the first publish, check that the configured owner matches, both RPCs exist, and there are zero published plans.
2. **The Supabase “Connect” dialog is not an installation wizard for this app.** Ignore the Next.js instructions, package installation, and direct database connection string. In **Settings → API Keys**, copy the `sb_publishable_…` key. The project URL is `https://<project-ref>.supabase.co`. Opening that URL in a browser can return `{"error":"requested path is invalid"}`; that is expected at the API root and does not test sign-in.
3. **Enter the connection values in the Reading Plan app**, under **Settings → Connection and recovery**, not in the Supabase dashboard or browser address bar. Use the installed test app first, on a separate origin from the everyday apps. A different path on the same origin does not isolate storage.
4. **Try the temporary account first.** Even though the form says **Owner email**, enter the test account’s email and password. Expect **“Sign in with the configured owner account.”** This form checks read access; it does not prove write denial. Then use the owner’s Auth email and password, not the database password or dashboard login. On the empty project, **“Not linked”** is the expected successful response.
5. **Keep the test and real plans separate.** Follow the [live acceptance checklist](pwa-sync.md#acceptance-before-real-data), retire both dummy installations, and verify that only synthetic cloud data is removed. Then follow the [cutover checklist](pwa-sync.md#cut-over-and-recover): verify both backup ZIPs, publish the real Galaxy copy, wait for **Synced**, adopt it on Windows, and compare a book and a recent session.

No project identifiers, API keys, passwords, tokens, real plans, or backups are recorded here.

## Verification and closeout

- The core changes landed in [PR #84](https://github.com/peterle95/books-to-read/pull/84). Local follow-ups were `6ca86ec` (merge review and recovery) and `a40185f` (idle catch-up and recovery coverage). At closeout those two commits were still ahead of `origin/main`.
- Browser tests with mocked RPCs covered link and adoption, concurrent edits, review, retry, and backup. Focused tests also passed for idle Windows catch-up after the Galaxy closed and for preserving both copies when a merge could not produce a valid plan. Embedded PostgreSQL checks covered ownership and conditional writes.
- The full Playwright run reported 210 passes and three failures: two layout failures reproduced on the unchanged baseline, and an Arrange Physical books timeout that passed on a focused rerun. That run does not sign off unrelated layout parity.
- The reader reported that everything worked after Supabase setup and sign-in guidance. The conversation does not separately record results for every live acceptance check, such as a real stale-write rejection, write denial for the non-owner, or the real-data cutover. The automated checks above are not substitutes for those live checks.
