# Review presence and vendor feedback updates — December 13, 2026

This release addresses two concrete #206 gaps: provider-reported review removal /
restoration and updates to already saved vendor private feedback. Assisted
single-location launch remains supported. Actual Google removal/restoration and
an expressly authorized public reply remain external acceptance follow-ups.

## Behavior

- Keep review history, native IDs, drafts and saved replies. Record the provider's
  explicit source state; absent metadata stays unknown. Missing snapshot rows do
  not imply deletion. Removed rows remain filterable/exportable but are excluded
  from current totals, report aggregates and public widgets.
- New reply publication checks both saved presence and the authoritative provider
  result. Read-only reconciliation of an uncertain publication remains available.
  An overlapping import cannot authorize publication of a review just reported
  removed. A restored label requires provider restoration evidence.
- Authenticated vendor create/update events establish source versions and routing
  provenance. Only a strictly newer valid version changes source-owned fields.
  Local assignment, notes, follow-up status/version, consent and original receipt
  are preserved. Sparse updates retain absent fields; explicit null is deliberate.
- Native feedback and foreign tenant/location/provider bindings are protected.
  Legacy unversioned feedback needs a complete matching snapshot before accepting
  later edits. Mismatching history remains pending authoritative reconciliation;
  this release does not backfill historical feedback.

See [source presence](review-source-presence.md) and
[vendor feedback updates](vendor-feedback-updates.md) for operational details.

## Evidence boundaries

The regression suites simulate documented provider payloads against isolated
PostgreSQL and authenticated application routes. Browser acceptance uses normal
fixture sign-in and the real application; provider calls are disabled. Its removed
review reconciliation response is explicitly stubbed, while webhook ingestion and
saved follow-up exercise the real isolated backend. No external review, reply,
invitation, paid scan or customer message is created by these checks.

A read-only provider request at **20:20:50 UTC** returned the eight existing Light
Hawk reviews from organization **26**, location **33**. All eight explicitly
reported `source_status: live`; removal, last-seen and restoration timestamps were
null. That confirms the real field shape, not current Google credential health or
an actual Google deletion/restoration event.

Before deployment, production contained **15 reviews**, including Light Hawk's
**8 reviews / 2 saved provider replies**, **0 local reply-response rows**,
**1 private-feedback row** and **44 stored reports**. Sanitized hashes also record
all review IDs, feedback content/follow-up, stored reports and both verified
campaign setup records for comparison after deployment.

## Validation and deployment

Focused failures were observed before fixes: review metadata/webhook regressions,
invalid timestamp handling, omitted timestamp preservation and the overlapping
reply-preflight race; feedback tests initially had **19 failures / 4 passes**.
Feedback's final focused run passed **53 tests / 4 suites**, with backend
typechecking. Combined regression, builds, browser acceptance, CI and post-rebuild
production evidence are recorded on the release pull request after execution.

Apply migrations `20261213000000_review_source_presence` and
`20261213010000_vendor_feedback_updates` using `scripts/deploy.sh --migrate`.
The standard deployment creates and checks a database backup before migration.
Both migrations preserve evidence on rollback; roll back application images
without deleting review history, feedback versions, drafts or stored reports.
