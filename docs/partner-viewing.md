# Partner viewing (#114 local candidate)

Not deployed. This candidate does not satisfy the live acceptance gates for
#111–#113 or authorize production changes. #115 must verify inventory,
backup/restoration, Auth configuration, real Data API authorization, stale
installed clients and both installed devices before rollout.

## Authorization

`supabase/reading-partner-viewing.sql` follows reader ownership and second-reader
onboarding. It creates an **empty** `reading_sync.partner_pair`. An administrator
must separately verify the two intended approved UUIDs and explicitly insert
the singleton pair in a private, reviewed operator transaction:

```sql
-- Template only. Substitute verified approved UUIDs privately after #115 gates.
insert into reading_sync.partner_pair (first_reader, second_reader)
values ('VERIFIED_FIRST_READER_UUID', 'VERIFIED_SECOND_READER_UUID');
```

Approval is not partnership. A third approved account has no partner access.
Clients cannot inspect or edit the mapping. Removing its row revokes subsequent
partner reads. The schema remains unexposed.

The new RPC `read_partner_reading_library()` takes no target identifier. Its
separate `reading_partner` role is non-login, non-bypass, not a table owner and
has SELECT only. RLS permits only the explicitly paired reader's rows. Existing
`reading_rpc` policies, grants and writer functions are unchanged and remain
own-reader-only; widening their SELECT scope would make writer guards unsafe.
The response contains current/saved plans, resolved recovered edits and retained
history, not Auth identities, passwords, sessions or security tokens.

## Browser boundary

Settings → **View reading partner** opens online, read-only mode with the
partner's UUID shown and a persistent **Return to my library** action. The plan
picker covers current, saved and recovered plans. Each selection reuses Session,
Books, Plan, scheduling/revisions, queued-quarter browsing, Charts and all
Metrics views (including format forecasts and timeline). Preferences and
additional supported plan/book/history metadata are readable in viewer Settings.

The reusable screens run in an opaque-origin sandbox (`allow-scripts` only).
They receive only memory data, a read-only storage adapter, partner-specific
deletion markers and retained history. They cannot access browser storage,
the parent, account credentials or the network. Account/sync, import/export,
backup and recovery scripts are not loaded. A browsing-control allowlist hides
and blocks mutation actions; forms are blocked and editable fields disabled.
The adapter rejects writes even when handlers are called directly.

Partner snapshots are never installed into the own library, its sync journal,
offline queue, deletion cache or recovery records. Own saved work and unsaved
fields remain in the original document. The service worker caches static code
only, not POST responses or frame contents.

Returning, network-offline events, account changes, hiding/backgrounding the
document and page navigation discard the frame and its library data. Late
callbacks are generation-checked. While visible, an authorization/network
heartbeat runs every 30 seconds; rejection or changed library content discards
the viewer and requires an explicit online reopen. A browser's online hint is
not proof of connectivity: an undetected disconnection or server revocation is
detected by that heartbeat (plus the existing request timeout). No automatic
offline fallback or partner-data retry is provided. Read access cannot prevent
manual copying of visible information.

## Local checks and remaining evidence

`node supabase/test-partner-viewing.cjs` runs on a disposable PGlite database
with the same external test-only dependency used by existing SQL checks.
`npx playwright test web-tests/partner-viewing.spec.js` exercises browser
isolation and reading-view coverage with synthetic RPC responses. Neither is
evidence of hosted PostgREST/Auth configuration, production schema state,
installed-client compatibility or physical-device behavior. Keep the #115
operational gate separate; do not deploy, clear storage, share tokens or copy
one reader's library to make acceptance pass.
