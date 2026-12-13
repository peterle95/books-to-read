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
claimed: two-identity queued-quarter activation, all-format CSV workflows and
every offer-resolution branch still need additional matrix/device evidence.
The unchanged SQL/PGlite suites were not rerun by this browser-only slice.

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
