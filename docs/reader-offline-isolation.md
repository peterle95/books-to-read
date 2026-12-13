# Reader-scoped browser libraries (#113 candidate)

Not a production rollout approval. All hosted Auth, backup/restore, deployed
schema and installed-device gates in `reader-ownership-rollout.md` still apply.
Partner viewing (#114) is not implemented.

## Boundary

`reader-storage.js` loads before all library scripts. Each document pins its
project/reader and connection epoch at startup. Library keys are namespaced by
the HTTPS project URL and authenticated reader ID. A later account selection
cannot retarget existing editors, asynchronous file reads, queued writers,
downloads, history requests or recovery actions. A cross-tab change blocks the
old document; reload opens the selected library. Unsaved form fields are not
durable; the blocking notice says so. Already-saved pending edits stay in their
original namespace.

Authentication and approval (`read_plan`) must both succeed online before a
connection commit. The connection is a single localStorage write, followed by
a reload, not a sequence that replaces the previous library. Web Locks serialize
connection commits, refresh and signout across updated tabs. Browsers without
Web Locks refuse account transitions rather than use an unsafe fallback.
Refresh responses must preserve the authenticated reader ID. RPCs capture the
document's identity and reject changed connections before sending or accepting
a response. A lost cloud acknowledgment is still handled by the existing
reader-scoped sync journal.

Signout removes the current v2 access/refresh tokens, not the library, journal,
deletion information or retained-session cache. Own-library editing, backup and
forecast inputs remain available offline. Signing back in to a paused library
still requires the existing explicit resume review. This is isolation from
accidental account mixing, **not encryption or protection against another
person with browser-storage/devtools access or same-origin script execution**.

## Legacy data: quarantine, not guessed ownership

There is no authoritative original-reader mapping in the existing client API.
A saved legacy connection owner, even followed by a successful login, does not
establish that every old bundle, archive and recovery record belongs to that
reader. Therefore **no legacy library is automatically migrated or uploaded**.
The old session is not resumed. All old library bytes remain under their
original keys; new authenticated namespaces start empty. No SQL expansion is
needed for this conservative policy.

Settings explains this separation and offers:

- **Download local-only recovery records**: JSON containing exact string values
  for all legacy `reading-plan-*` library keys, including unknown future/old
  keys, malformed values, queues, journals, archives and tombstones. Both
  credential keys and all authenticated namespaces are excluded.
- **Open local-only recovery library**: leave authenticated mode, then inspect
  and back up the old library without connecting it to any reader. Existing
  manual/offline workflows remain available; unresolved queues may deliberately
  prevent replacement as before.

Keep the raw recovery download and verify it before any repair. ZIPs contain
plans, not all sync receipts or pending recovery state. Verify the original
owner independently with the authorized operator before explicitly restoring
a plan ZIP while signed out of that reader's authenticated library. Sign back
in and review before publishing. Do not copy raw recovery journals between
readers, clear browser data, or infer ownership from the next successful login.
There is deliberately no raw-recovery import or automatic pending-journal
replay into an authenticated namespace. Unresolved legacy queues require
operator-assisted, identity-verified recovery; bytes are retained, not discarded.
Legacy credentials are never included in downloads; the old connection key is
left untouched for preservation and is never used to authenticate this build.
Each authenticated library also offers **Download this library recovery
records**, preserving its exact saved string values, including malformed
journals, without another reader's keys or credentials. If browser storage
access itself is denied, restore that permission before attempting recovery.
If the v2 connection selector is corrupt, editing is blocked: preserve the
browser profile and have the operator recover its library namespaces without
guessing the active reader or deleting the selector/data to bypass validation.

## Storage/request audit

| Consumer | Boundary and retained data |
| --- | --- |
| `app.js` | Bundle, schedule/settings migration, backup reminder, archives; new plans, quarters, sessions, import, checksum writes and ZIP downloads |
| `editor.js` | Book detail, lane actions, groups, schedules; render/opening tokens remain additional same-library stale-edit checks |
| `csv.js` | File-read completion and commit; CSV download asserts the document identity |
| `history.js` | Erased-book markers and archive scrubbing are reader-scoped |
| `sync.js` | Comparison base, attempts, apply/rebase/rollover journal, offline-start queue, offers/receipts, retained rows and history callbacks |
| `sync-service.js` | Direct credential-key access and a target-namespace availability probe; online login, serialized connection commits, refresh identity continuity and RPC result checks |
| `reader-storage.js` | Only intentional direct library-key access; scoped get/set/remove, startup/storage failure blocking, cross-tab epochs and raw legacy recovery |
| Charts/projections, schedules, quarters, ZIP encoder | Derived in-memory data comes from scoped readers; a switch reloads/blocks the entire document |
| Service worker | Static shell/assets only; never caches Supabase responses or reader library data; new boundary is precached |

Preferences and queued quarters live inside the bundle, not separate global
stores. No IndexedDB, sessionStorage library, or dynamic response cache exists.
Native storage events are translated to the document's library keys before
retained-history invalidation. Other readers' events do not invalidate its cache.

## Local verification, 2026-12-13

No hosted project or genuine credentials were used. The new browser suite uses
two distinct synthetic Auth UUIDs, emails, access tokens and refresh tokens,
with reader-specific mocked server state and colliding plan/book/session IDs.

| Command | Observed result |
| --- | --- |
| `npm.cmd ci` | Pass; lockfile unchanged |
| `npx.cmd playwright test web-tests/reader-isolation.spec.js web-tests/sync.spec.js web-tests/plan-history.spec.js web-tests/history-sync-verification.spec.js --reporter=line` | 65 passed, 5.4 minutes |
| All other `web-tests/*.spec.js`, using port 4176 and `--output=test-results-regression` | 207 passed, 9.2 minutes |
| `npx.cmd playwright test web-tests/reader-isolation.spec.js --reporter=line --output=test-results-reader`, port 4175 | Latest suite: 12 passed, 1.1 minutes |
| `npm.cmd run build` | Pass; 18 browser scripts checked |
| `git diff --check` | Pass |

Counts overlap: the 65-test run included 11 isolation tests. The final malformed
Auth-response test and response-parser hardening were added afterward, and all
12 isolation tests plus the build were rerun. The entire regression set was not
rerun after that final error-message-only change. Earlier failing TDD runs
demonstrated both missing isolation and credential excerpts leaking through JSON
parser diagnostics; the final implementation passes those checks. Intermediate
history-regression failures exposed a persistent post-login navigation hash
and outdated test setup/fault-injection keys; these were corrected without
removing assertions or adding retries, before the passing 65-test run.

The two-identity suite exercises quarantine/raw recovery, ordinary and interrupted
offline saves, reload, signout/reconnect, lost acknowledgment, successful and
mismatched refresh, cross-tab editors and late RPC responses, failed approval
and connection storage commits, malformed selectors/replies, ZIP export/import,
archive separation, scheduling edits, queued-quarter edits, imported preferences,
forecast inputs and book-data erasure. It confirms the other reader is unchanged.
Existing regression coverage retains own-reader quarter activation, schedule
revisions, all formats, CSV transfers and offline recovery-offer choices.
The complete cross-product of those workflows with two identities is **not**
claimed. The follow-up below adds queued-quarter activation, all-format CSV and
the three supported offer decisions; lost replies, stale choices and every
recovery-creation branch still need a complete two-identity/device matrix.
The unchanged SQL/PGlite suites were not rerun by this browser-only slice.

### Independent-review follow-up

The cited `reader-storage.js` recovery-record exports and `sync-service.js`
legacy-session suppression provide preservation, **not** authoritative
original-reader proof or a legacy-pending recovery/replay mechanism.
No recovered-legacy-pending rehearsal has passed. **Do not mark all #113
acceptance criteria satisfied.** The approved quarantine fallback remains.

New checks, using port 4178 and an external results directory:

```powershell
npx.cmd playwright test web-tests/reader-isolation.spec.js --grep 'both readers' --reporter=line --output=C:/Users/molze/AppData/Local/Temp/opencode/books-readers-113-matrix-results
npm.cmd run build
git diff --check
```

Observed: **5 tests passed (58.7 seconds)**; build and diff checks passed.
Each matrix test exercises both authenticated identities:

- Colliding queued quarters activate independently, carrying progress without
  copying sessions; the other current plan is unchanged.
- Physical, digital and audio CSV data import/export independently, with literal
  CSV assertions and preserved queued quarters, including switching back.
- Ordinary offline offers support both keeping published and using offline;
  the losing copy remains archived and the other reader's offers/archives stay
  unchanged.
- Recovery offers support keeping published only, never activation; recovered
  edits remain independently browsable with colliding offer/archive IDs.

Initial matrix failures were fixture expectations (absent versus null queued
quarter, the explicit "Kept..." completion status) and missing mocked offer RPCs.
The mock now models reader-scoped offers/archives; no application code changed.
The independent verifier's ongoing tests were not duplicated or interrupted.

## Proposed original-reader recovery extension — not implemented

The following is a bounded design proposal, not an accepted migration or a
claim that legacy recovery works:

1. Capture the sole approved original Auth UUID in private, immutable metadata
   during the #111 transaction, before a second approval can exist. #112 must
   require that mapping. A database already containing two approvals must stop:
   neither earliest Auth creation, existing browser connection, next login nor
   arbitrary plan ownership establishes the original reader.
2. Expose a no-argument authenticated RPC returning only whether the approved
   caller is that original reader. Use the existing constrained `reading_rpc`
   role, fixed search path, private RLS table and explicit approval check.
   Clients receive no direct metadata access or mutation privileges. SQL tests
   must prove original=true, second=false, signed-out/unapproved rejection,
   forged arguments rejected and direct table/helper/mutation denial.
3. Offer explicit online recovery only when that proof matches the current
   project/subject/connection epoch. Metadata proves the destination identity,
   **not ownership of arbitrary adjacent legacy bytes**. Require a validated,
   scoped journal with an independently verified server-owned base and an exact
   captured pending snapshot. Missing/contradictory provenance, uncaptured later
   local edits and unrelated archives/settings remain quarantined. Never treat a
   legacy `scope` string alone as authorization or bulk-copy all legacy keys.
4. Preserve all source strings and their integrity hash. Recover only into an
   empty original-reader namespace, using a durable installation envelope that
   blocks editors/sync until completed or safely resumed after a storage failure.
   Do not delete the source records. Reject concurrent source changes, target
   work, stale proof or an account transition; repeat clicks must be idempotent.
   Install recovered work paused, with explicit backup/review before any upload.
5. Before acceptance, rehearse a captured original-reader pending write through
   this path with two identities: original proof, installation failure/restart,
   switch/reload, explicit resume and acknowledged original-only cloud write.
   Compare every original legacy string and the entire second library before
   and after. Also deny second-reader recovery, forged scope, stale proof,
   malformed records and conflicting target data without losing either copy.

This needs a separately reviewed SQL/client patch and tests. Until then, keep
ambiguous data quarantined and treat recovered-pending acceptance as blocked.

## Acceptance still requiring external evidence

- Genuine hosted Auth identities/JWT validation, RPC/RLS authorization and
  multi-connection database concurrency, not just HTTP mocks.
- Production legacy preservation and operator-assisted recovery of ambiguous
  pending queues; no automatic original-owner migration is claimed.
- Installed Windows/Galaxy updates, offline shell eviction/recovery, storage
  quota/permissions on those devices, and stale pre-isolation clients. An old
  installed build cannot honor the new boundary: close/update all old tabs and
  devices before enabling a second production approval.
- Browser data eviction and loss of unsaved form fields are not prevented.
  Keep external backups. No browser-only implementation can make localStorage
  durable against user clearing, disk loss or malicious same-origin scripts.
