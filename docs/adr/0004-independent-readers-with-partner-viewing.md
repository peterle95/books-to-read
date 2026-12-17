# Independent readers with read-only partner viewing

Accepted design; implementation is pending.

Expand the existing Supabase project to support two invite-only readers with separate logins and independently owned reading libraries. Each reader may change only their own data; the two designated reading partners may view each other's entire reading library. Ownership and partner authorization must be enforced by database operations, not just interface controls. This avoids separate deployments while preserving independent plans, progress, history, and preferences rather than turning the existing single-reader library into a jointly editable plan.

## Boundaries

- Partner viewing covers all existing reading features and data, including current and saved plans, books, progress, history, notes, ratings, and reading preferences where supported. Credentials and security tokens remain account-private.
- Partner mode is online-only and view-only: editing, exports, backup downloads, and copying into the viewer's library are outside the initial scope. Read access is not a guarantee against manually copying visible information.
- Each reader's own library remains offline-capable. Account switching requires internet; locally stored data, pending edits, recovery records, and deletion markers remain associated with their original reader.
- Existing data remains owned by the original reader, preserving identities, revisions, history, and deletion semantics. The second reader starts with an empty library.
- Public registration, subscriptions, household administration, per-item privacy controls, and a shared editable library are outside scope.

## Delivery constraints

Verify the deployed schema and installed-client compatibility before migration; repository SQL does not establish live deployment state. Back up and verify restoration before changing ownership. Temporary sync downtime is acceptable.

Roll out reader ownership while preserving the original reader's behavior, then enable the second independent account, then partner viewing. Verification must cover every read/write entry point, forged identifiers, reader-scoped deletion and forecasts, offline pending writes, same-browser account switching, and stale installed clients. The existing privileged database functions require explicit ownership checks; row policies alone do not establish isolation.

Record implementation work as separately approved tickets. This decision authorizes neither application changes nor a live database migration.
