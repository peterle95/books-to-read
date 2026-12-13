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

The #113 candidate now adds immutable original-reader metadata and a proof RPC.
A saved legacy connection owner, even followed by a successful login, still
does not establish that every old bundle, archive and recovery record belongs
to that reader. Therefore **no legacy library is automatically migrated or
uploaded**. The old session is not resumed. All old library bytes remain under
their original keys; new authenticated namespaces start empty. Explicit recovery
is limited to the captured operations described below.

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
There is deliberately no arbitrary raw-recovery file import or automatic
pending-journal replay into an authenticated namespace. The recovery button
handles only the proven subset below. Other legacy queues require
operator-assisted recovery; bytes are retained, not discarded.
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

## Initial browser verification checkpoint, 2026-12-13

No hosted project or genuine credentials were used. The new browser suite uses
two distinct synthetic Auth UUIDs, emails, access tokens and refresh tokens,
with reader-specific mocked server state and colliding plan/book/session IDs.

| Command | Observed result |
| --- | --- |
| `npm.cmd ci` | Pass; lockfile unchanged |
| `npx.cmd playwright test web-tests/reader-isolation.spec.js web-tests/sync.spec.js web-tests/plan-history.spec.js web-tests/history-sync-verification.spec.js --reporter=line` | 65 passed, 5.4 minutes |
| All other `web-tests/*.spec.js`, using port 4176 and `--output=test-results-regression` | 207 passed, 9.2 minutes |
| `npx.cmd playwright test web-tests/reader-isolation.spec.js --reporter=line --output=test-results-reader`, port 4175 | Checkpoint suite: 12 passed, 1.1 minutes |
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

At this checkpoint the exports and legacy-session suppression provided
preservation only. The later implementation/rehearsal below adds original-reader
proof and bounded pending recovery. Unbound data remains quarantined.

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

## Implemented original-reader recovery candidate

This remains a local candidate, not authorization for a live migration:

1. Capture the sole approved original Auth UUID in private, immutable metadata
   during the #111 transaction, before a second approval can exist. #112 now
   requires that mapping and the proof RPC. A database already containing two
   approvals without a mapping must stop:
   neither earliest Auth creation, existing browser connection, next login nor
   arbitrary plan ownership establishes the original reader.
2. Expose a no-argument authenticated RPC returning only whether the approved
   caller is that original reader. Use the existing constrained `reading_rpc`
   role, fixed search path, private RLS table and explicit approval check.
   Clients receive no direct metadata access or mutation privileges. The
   `is_original_reading_reader()` RPC returns a boolean only. SQL tests prove
   original=true, second=false, signed-out/unapproved rejection, forged
   arguments rejected, immutability and direct table/helper/mutation denial.
3. Offer explicit online recovery only when that proof matches the current
   project/subject/connection epoch. Metadata proves the destination identity,
   **not ownership of arbitrary adjacent legacy bytes**. Require a validated,
   scoped journal whose base revision and snapshot match the authenticated
   current `read_plan` row. Eligible states are a captured conditional-write
   attempt whose local bytes match its captured snapshot, or an interrupted
   offline-start `from`/`to` installation with a consistent captured queue chain.
   Bundles pass schema/checksum validation. Only deletion markers already in
   the captured operation are eligible. Missing/contradictory provenance,
   uncaptured later edits, uncaptured schedules, unsupported journal states and
   unrelated archives/settings remain quarantined. A legacy `scope` string
   alone is not authorization. Interrupted queues require the existing
   history-capable page; this does not enable experimental history elsewhere.
4. Preserve all source strings and their integrity hash. Recover only into an
   empty original-reader namespace. One atomic localStorage envelope contains
   all live logical storage values, a SHA-256 source identifier and exact source
   strings. It replaces a multi-key copying stage: quota failure leaves the
   destination empty; interruption after commit leaves a complete paused
   library. The shared storage boundary transparently writes that envelope
   thereafter and raw downloads retain its immutable source. Legacy keys are
   never changed/deleted. Identical retries do not reset reader work. Source
   changes, conflicting target data, stale proof and account transitions fail
   closed. Same-reader tabs opened before installation are blocked too.
5. Local two-identity browser rehearsals now cover captured pending-write and
   interrupted-queue recovery, quota interruption/reload/retry, idempotence,
   switching away/back, explicit resume and acknowledged original-only cloud
   writes. They compare source strings/tombstones/queues and the second library,
   and deny wrong/second/unapproved readers, forged scope/base/captures/markers,
   stale proof, invalid queues and conflicting target data.

For an **older already-migrated #111 with exactly one approval**, the separate
`reading-original-reader.sql` additive transaction installs metadata/proof after
the normal inventory/backup/restore gates. Its UUID placeholder must come from
verified pre-#111 ownership/backup evidence and match the sole current approval;
one remaining approval alone is not historical proof. Never rerun #111. The additive script
refuses an existing mapping, an unmigrated schema or multiple approvals; its
failure rolls back without guessing. If two approvals already exist without
provenance, stop for separately reviewed historical/operator evidence.

Local journals are not cryptographically signed. Proof establishes the original
destination and verifies the server-owned ancestor, not authorship of arbitrary
adjacent bytes or protection against deliberate same-origin storage tampering.
There is no general anonymous-library-to-reader claim path. Current-server-base
mismatches, uncaptured edits and unsupported recovery states still require
operator-assisted recovery with raw backups. Hosted/device acceptance is open.

### Recovery implementation evidence, 2026-12-13

Synthetic local checks only; PGlite remains installed outside this repository.

| Commands | Observed result |
| --- | --- |
| `node supabase/test-original-reader.cjs` | Pass: immutable mapping, wrong/second/unapproved access, additive upgrade refusal, existing-wire preservation |
| `node supabase/test-reader-ownership.cjs` | Pass: preservation, role boundaries and all three offer-resolution cases |
| `node supabase/test-plan-history.cjs` | Pass |
| `node supabase/test-retained-sessions.cjs`, with and without `TEST_READER_OWNERSHIP=1` | Both pass |
| Playwright: `reader-isolation`, `sync`, `plan-history`, `history-sync-verification`, `supabase-access` specs, port 4178 | 83 passed, 7.2 minutes |
| Playwright: `settings-parity`, `editor-atomicity`, `backup-identity`, `release`, `updates-and-backups` specs, port 4181 | 24 passed, 1.3 minutes |
| Playwright: `reader-isolation.spec.js --grep 'recovered library fails closed'`, port 4181 | 2 passed after final envelope-shape checks |
| `npm.cmd run build`; `node --check web/legacy-recovery.js`; `git diff --check` | Pass; 19 browser scripts |

The 83-test run includes the seven new successful/denied/interrupted recovery
rehearsals. The two subsequent corruption/conflicting-key tests cover the final
shape checks. The entire previous 207-test regression set was not rerun in this
follow-up; the 24 relevant UI/storage regressions above were rerun instead.
Initial TDD runs failed on the absent SQL proof, absent recovery UI and missing
same-reader-tab installation blocking, then passed after implementation.
No real bundles, credentials, hosted database or production Auth were used.

The deliberate plan adjustment is one atomic storage envelope rather than
multi-key staged copying. It preserves the same raw-source/paused-work contract
with no half-installed state. Its retained source increases localStorage usage;
large libraries can hit quota and remain quarantined without losing data.
Unbound/uncaptured data cannot acquire provable ownership from this mechanism.

## Acceptance still requiring external evidence

- Genuine hosted Auth identities/JWT validation, RPC/RLS authorization and
  multi-connection database concurrency, not just HTTP mocks.
- Production legacy preservation and operator-assisted recovery of ambiguous or
  unsupported pending queues; no automatic whole-library migration is claimed.
- Installed Windows/Galaxy updates, offline shell eviction/recovery, storage
  quota/permissions on those devices, and stale pre-isolation clients. An old
  installed build cannot honor the new boundary: close/update all old tabs and
  devices before enabling a second production approval.
- Browser data eviction and loss of unsaved form fields are not prevented.
  Keep external backups. No browser-only implementation can make localStorage
  durable against user clearing, disk loss or malicious same-origin scripts.
