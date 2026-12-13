# Two-reader staged acceptance — #115

**NOT ACTIVATED / NOT ACCEPTED.** Local implementation verification is not the
operational acceptance requested by [#115](https://github.com/peterle95/books-to-read/issues/115).
No live schema/Auth inventory, credentials, real bundles, deployments, physical
devices, historical identity evidence or reader confirmation were used here.
The issue has no comments at the 2026-12-13 checkpoint.

## Repeatable local checkpoint

Integrated product baseline: `ee485d58208ca3a460e87da6ac59427737928376`
(#111–#114). No product features change in this ticket. From the repository root:

```powershell
npm.cmd ci
npx.cmd playwright install chromium
# Reuse the isolated PGlite 0.3.15 installation described in:
# docs/pwa-plan-history-test.md (never install it into the app).
$env:NODE_PATH = 'C:/Users/molze/AppData/Local/Temp/opencode/books-to-read-104-sql-runner/node_modules'
$env:PLAYWRIGHT_PORT = '4185' # unused loopback port; existing servers are not reused
npm.cmd run verify:readers
git diff --check
```

The scratch path is a local example, not a deployment dependency. The verifier
uses the installed Playwright CLI directly (equivalent to `npm run test:web`),
one worker, zero retries, the complete discovered suite, and the existing build
checker (`npm run build`). It runs the following SQL commands in fresh synthetic
in-memory databases before browsers:

| Exact command | Mode |
| --- | --- |
| `node supabase/test-plan-history.cjs` | Baseline |
| `node supabase/test-retained-sessions.cjs` | `TEST_READER_OWNERSHIP` cleared |
| `node supabase/test-retained-sessions.cjs` | `TEST_READER_OWNERSHIP=1` |
| `node supabase/test-reader-ownership.cjs` | Ownership/onboarding |
| `node supabase/test-original-reader.cjs` | Provenance/additive recovery |
| `node supabase/test-partner-viewing.cjs` | Paired read-only authorization |

`node --test scripts/verify-readers.test.cjs` runs first. It verifies nonzero exit
propagation, stopping before a subsequent side effect, launch failure and child
termination. A failed stage stops the verifier; later stages are **not verified**.
No successful local exit authorizes activation. PGlite cannot prove competing
connection locks or hosted JWT/PostgREST behavior; browser RPC fixtures cannot
prove real Auth, deployed grants or stale installed-client safety.

### Observed local results, 2026-12-13

- `npm.cmd ci`: pass; no dependency or lockfile change.
- Initial `node --test scripts/verify-readers.test.cjs`: expected red, missing
  verifier module before implementation.
- Integrated `npm.cmd run verify:readers`: pass. All six SQL invocations above
  passed (including all three migrated offer-resolution branches); verifier
  safety tests **3 passed**; full Chromium suite **304 passed in 14.7 minutes**,
  one worker, zero retries; build checked **21 browser scripts** and site files.
  The verifier reached its final success message only after every child exited 0.
- Separate `node --test scripts/verify-readers.test.cjs`: **3 passed**.
- Separate `npm.cmd run build`: pass, 21 browser scripts.
- `git diff --check`: pass. No browser install was needed; existing Chromium
  was available. No Python/native checks were run for this local-only tooling
  and documentation change.
- Logs are outside Git at
  `C:/Users/molze/AppData/Local/Temp/opencode/books-readers-115-verification.log`.
  Do not put private operational evidence or credentials into this public log.

## Ordered operator ledger — every gate below remains BLOCKED / UNVERIFIED

Record evidence privately; commit only non-sensitive references and outcomes.
For each gate record operator, date/time, project/deployment revision, expected
and actual result, evidence reference, and approve/stop decision. Never fill
missing observations with local mock results. No downtime has occurred or been
measured here; planned window, start/end, actual downtime and recovery deadline
must be supplied by the authorized operator.

| Stage | Required evidence before proceeding |
| --- | --- |
| 0. Preflight and restore | Follow [ownership preflight/backup gates](reader-ownership-rollout.md). Inventory actual schemas, full function definitions/owners/ACLs, policies, alternate paths, role capabilities, predecessor stages and invite-only Auth settings. Establish the historical original Auth UUID using pre-migration ownership/backup evidence, not a remaining approval or next login. Capture cloud backup plus every device's unsynced bundles/raw recovery records. Restore into a protected compatible disposable Supabase project; prove identity continuity, row/snapshot/receipt/tombstone equality and functioning sign-in/read/write/recovery. Record integrity references and measured restore time. Disable restored email/jobs/integrations. Stop on drift or absent provenance. |
| 1. Original reader only | Announce maintenance; pause sync and drain requests; capture final consistent backup/baseline. Apply only the reviewed missing stages, transactionally, once. New ownership captures original provenance; an older ownership deployment uses the additive provenance script only with verified historical UUID and exactly one approval. Compare all original rows, IDs, revisions, history, receipts, schedules/preferences and deletion semantics; test every RPC using genuine authenticated Data API and deny signed-out/unapproved/forged requests and legacy writers. Complete original-reader device/recovery acceptance before any second approval. |
| 2. Second independent account | Follow [onboarding](independent-readers-onboarding.md), privately verify both intended people/UUIDs, invite without sharing credentials, then separately approve using the reviewed private template. Prove the second library starts empty and every original row is unchanged. No partnership yet. Complete both-reader workflow and same-profile switching matrix below; deny unrelated identities and cross-reader identifiers. |
| 3. Explicit partner pair last | Follow [partner procedure](partner-viewing.md); migration creates an empty pair, approval alone grants no partnership. Only after stages 0–2 pass may the administrator explicitly insert the verified pair. Verify reciprocal full supported reading views, online-only behavior, blocked edits/exports/backups/copying, credential exclusion, return-to-own-library and unchanged own state. Test unrelated identities, forged writes/targets, revocation, heartbeat, network loss/background/navigation/account change and late responses. |
| 4. Human release decision | Both readers confirm original data intact, independent accounts usable and partner access intended. Named operator records acceptance, actual downtime and monitoring/recovery owner. Missing confirmation means stop; #115 remains open. |

### Required matrix and evidence fields

On **each reader's Windows and Galaxy supported installation**, record hardware,
OS/browser versions, tab versus installed mode, deployed URL/commit, service
worker/build version, test time, before/after library comparisons and outcome.
Use approved copies, never the sole real library.

- Current and saved plans: physical/digital/audio books and sessions, scheduling
  and schedule revisions, rest days/groups/overrides, queued-quarter editing and
  activation, preferences, all projections/Metrics, imports, ZIP/raw recovery
  downloads and restore round-trips. Compare both libraries after each step.
- Colliding plan/book/session/offer IDs, forged revisions, retained sessions and
  deletion markers: edits/deletions cannot change or suppress the other reader's
  current/saved history or forecasts. Exercise every read/write entry point,
  rollover/retries, all offer decisions and stale decisions.
- Two real concurrent database connections: hold A's current-plan row lock while
  B edits/archives/resolves a colliding plan. B must finish without waiting for
  A; inspect both libraries. Use disposable multi-connection PostgreSQL/Supabase;
  concurrent promises on one PGlite connection do not establish this.
- Same browser/profile: saved pending offline work, reload, signout, failed
  login/approval, reconnect, successful/mismatched token refresh, lost reply,
  switching both ways, cross-tab editors and late file/RPC callbacks. Own data
  stays offline-capable and identity-bound; account transitions require online
  proof. Check recovery quota/interruption/idempotence and ambiguous legacy data.
- Inventory **actual old installed clients** before enabling reader two. Preserve
  their pending work and demonstrate update or safe rejection without data loss
  or bypass; close/update all old devices/tabs before second approval. An updated
  mock browser cannot establish old-client compliance. Test actual deployments,
  chosen update reload, offline shell reopen/eviction and device storage limits.

## Stop, recovery and rollback limits

Use the detailed [ownership recovery procedure](reader-ownership-rollout.md) and
[bounded legacy recovery contract](reader-offline-isolation.md). Before COMMIT,
rollback the entire failing transaction. After COMMIT there is **no automatic
down migration**: pause sync, retain all new/unsynced work and use only the
rehearsed protected restore/reconciliation procedure. Never drop ownership,
restore global singleton keys after two libraries exist, regrant legacy writes,
clear browser data or move journals between readers to make acceptance pass.
Removing the partner-pair row revokes subsequent partner reads, not information
already seen; it does not undo ownership or restore data.

Original-reader proof establishes a destination, not ownership of arbitrary
legacy bytes. Only captured, validated supported pending operations can recover
into an empty proven namespace; preserve raw sources and use explicit resume.
Unbound/uncaptured edits, unsupported queues, conflicting destinations and
server-base mismatches remain quarantined for operator-assisted recovery.
ZIPs omit raw sync state and unsaved form fields; cloud backups omit unsynced
browser work. localStorage is neither encrypted nor durable against eviction,
profile/disk loss or same-origin tampering. External verified backups remain
mandatory. Read access cannot prevent manual copying.

Human signoff (all pending): original reader ___; second reader ___;
authorized operator ___; date/evidence ___; downtime ___; recovery owner ___.
