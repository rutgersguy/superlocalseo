# Provider review removal and restoration (#206)

The [EmbedMyReviews API documentation](https://www.embedmyreviews.com/docs/api/)
was checked on 2026-12-13. Reviews expose `source_status` (`live` or `removed`),
`source_removed_at`, `source_last_seen_at`, and `source_restored_at`. Restoration
is a subset of `live`, supported by `source_restored_at`; it is not a third stored
status. The provider checks supported Google sources periodically. Sources it
does not check still report `live`. None of these fields establishes fresh Google
connection health.

## Storage and synchronization

Migration `20261213000000_review_source_presence.ts` adds nullable columns for the
four provider fields and `source_presence_observed_at` (our observation time for
concurrency ordering, not a Google check time). There is no backfill, default live
state, deletion, or rewrite of historical reports. Existing rows remain unknown
until provider evidence arrives. The database restricts non-null source statuses
to `live` or `removed`.

The existing bounded, location/organization-scoped snapshot parser validates the
presence fields before any import transaction. Invalid states or timestamps fail
the snapshot. An omitted/null source status does not overwrite previously saved
presence evidence. A row absent from even a complete snapshot remains unchanged.
Explicit source status replaces the previous status. Omitted timestamps retain
previous evidence, while explicit null timestamps clear it. Only a provider
restoration timestamp produces the Restored label. The importer preserves the local review ID, external review ID, and reply
record across removal and restoration.

`review-removed` and `review-restored` follow the same authenticated, tenant-scoped
queued re-read as `review-created` and `review-updated`. Event payloads do not
directly mutate review state. Existing complete-snapshot generation checks and
route revalidation apply. A later authoritative reply check is protected from an
older in-flight list import, and a later import is protected from an older reply
check, using the local observation timestamp.

## Inbox, metrics, exports, and replies

The review API returns nullable `sourceStatus`, `sourceRemovedAt`,
`sourceLastSeenAt`, and `sourceRestoredAt`. `sourceStatus` filtering accepts `live`,
`removed`, `restored`, and `unknown`. All source states remain in the default inbox;
restored rows are also returned by the live filter. Inbox badges distinguish
Reported removed, Restored, Provider reports live, and Presence unverified.

Current metrics, review trends, competitor comparisons, newly gathered report
calculations, and public widgets exclude only explicit `removed` rows. Unknown
legacy rows preserve their prior counting behavior. Source and stored import
counts remain counts of all rows, with separate removed and unknown counts.
Identity recovery and onboarding import-evidence checks continue to retain and
count historical reviews. Existing PDF reports are untouched.

Both review CSV paths retain all review history and append the provider status
and three timestamps. Unknown status exports as `unknown`; nullable timestamps
remain empty. Existing CSV columns keep their ordering.

Known removed reviews cannot start a draft, approve/edit a draft, or publish a new
public reply. Publication also checks the authoritative provider read and current
local state immediately before sending. If the preflight discovers removal, the
observation is retained unless a newer observation already won the persistence
race. The preflight removal still blocks the public write in either case. A draft or existing reply is
never deleted. Uncertain publications remain readable and can still use Check
publication status on removed reviews; reconciliation never resends a reply.

## Verification and rollout

Initial tests failed against the original code: 8 failures across parser,
imported-state, reply-preflight, and webhook event cases. Focused integration tests
cover removal/restoration identity preservation, unknown/omitted/empty snapshot
behavior, filtering, totals/trends/report data/widgets, both exports, draft and
publication safeguards, read-only reconciliation, and both overlapping-read
orders. Broader existing reply, snapshot, sync-state, and identity regression
suites run with workers disabled in an isolated test database.

Deploy with the standard migration workflow before starting the new application
image. The migration only adds nullable columns and a check constraint; it needs
an ordinary brief schema lock. Application rollback retains the new columns and their evidence: `down()` is
intentionally a no-op. Reapplying checks for the existing columns before creating
them. Older application versions ignore the nullable fields.
No production backfill, provider mutation, email, or paid scan is part of this
change. Browser acceptance and production rebuild verification are part of the
combined release handled by the integrating agent.

Focused verification on 2026-12-13:

```text
python3 /tmp/sls-google-tests.py presence-reviewed-green review-source-presence.test.ts reply-publication.test.ts review-sync-state.test.ts review-identity-import.test.ts review-identity-recovery.test.ts review-snapshot.test.ts
Test Suites: 7 passed, 7 total
Tests:       71 passed, 71 total

cd backend && npm run build       # exit 0
cd frontend && npm run build      # exit 0 (existing bundle-size/Browserslist warnings)
```

The independent-review race regression first returned HTTP 200 when HTTP 409 was
expected: an older list read committed live while the reply preflight was pending,
then the preflight reported removed. Publication now checks both the preflight's
explicit state and current stored state, so persistence ordering cannot authorize
that write. The regression asserts the provider reply function is never called.
