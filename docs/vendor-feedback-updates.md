# Vendor private-feedback updates

The shared authenticated `/webhooks/emr` and `/api/reviews/webhook` handler saves both `private-feedback-created` and `private-feedback-updated` deliveries. These are provider payload simulations in tests, not live vendor receipts or a claim that historical feedback has been imported.

The [provider webhook documentation](https://www.embedmyreviews.com/docs/api/) (checked 2026-12-13) describes the same top-level fields on both events, including `author`, contact details, rating, message, reply details and timestamps. Top-level fields are the contract. Variable `meta` form keys are ignored. For older integrations, a complete `first_name`/`last_name` pair is accepted when `author` is absent; an explicit `author: null` clears the name on a newer version. A first-name-only or last-name-only legacy submission can create a new row, but a partial name pair cannot replace an existing name or establish a matching legacy baseline.

## Ordering and field ownership

`vendor_updated_at` records the accepted source `updated_at`, with PostgreSQL microsecond precision. Either event type may be the first known snapshot. A valid new snapshot with a rating or message creates a row, using valid source `created_at` for `received_at`, or the local receipt time if `created_at` is absent. A later event only changes the row when its source timestamp is strictly newer. Duplicate, delayed and equal-timestamp conflicting events leave the row unchanged. Provider deliveries and mapping changes are serialized by the existing route transaction; the row lock and SQL timestamp comparison retain the newest source version under concurrent delivery.

Only provided source fields change. An absent field is retained; explicit null clears a nullable source field on a valid newer event. Source-owned fields are name, email, phone, rating, message and optional campaign ID. Vendor reply flag/text/time and vendor source/name are stored separately for source evidence. They are not local follow-up status, are not published, and are not added to the current inbox/CSV projection. Raw metadata is not stored. A sparse reply-only delivery can update an existing versioned row but cannot create an empty inbox record.

The webhook never changes local status, assignment, internal notes, follow-up version/editor/time, contact consent, submission identity, original receipt time or row creation time. Inbox/CSV privacy masking is unchanged. Native submissions are excluded entirely, even if a vendor feedback ID collides with one.

## Existing rows without a vendor version

Migration does not infer source dates from local `created_at`, `updated_at` or `received_at`. A legacy row can acquire a baseline only when a valid event explicitly supplies all saved core source fields (name, email, phone, rating and message), those values match exactly, campaign ID matches (absent means null for this comparison), and source `created_at` matches the saved receipt time. Only vendor version and routing provenance are written for this matching baseline; source content and local follow-up stay untouched. A subsequent strictly newer event can then apply source changes.

A mismatching or sparse first event cannot prove which source snapshot is newer. It leaves the legacy row unchanged and logs `legacy_needs_reconciliation`. This release does not fetch a historical API, backfill feedback or manufacture a version from the new delivery. Such rows need authoritative reconciliation outside this change. Old rows whose name was never captured, whose source fields are incomplete, or whose receipt time used a fallback may therefore remain unchanged.

## Validation and binding

Every accepted event needs a nonempty feedback ID and valid `updated_at`; timestamps require a real calendar date, explicit timezone, at most six fractional digits, and no more than five minutes of future clock skew. A supplied `created_at` must be valid and cannot follow `updated_at`. Invalid known fields reject the entire event without advancing the source version. Ratings must be integers 1–5 or null, reply flags boolean or null, and text fields string or null within their database limits. Missing version timestamps are not treated as now. Invalid source values never clear trusted data.

Both the envelope and nested payload organization/location IDs, when present, must match the resolved route; effective organization and location IDs are required. An existing feedback ID must still belong to the same client, local location and `emr` source. Stored vendor organization/location provenance must match too, including after a local branch is remapped. Unknown-location legacy rows cannot be moved into a known branch. Source `source` describes the vendor channel and is stored as `vendor_source`; it cannot change the local row origin from `emr`.

Ignored invalid, conflicting binding and unbaselined legacy events are acknowledged with `{ "received": true }` and a reason-only warning, without logging contacts/messages. Retrying an unchanged invalid payload cannot repair it. Storage/transaction failures return 503 so delivery can be retried. Successful processing logs its outcome. Equal/stale deliveries log `duplicate_or_stale` and cannot overwrite current content.

## Migration, rollback and validation

Apply `20261213010000_vendor_feedback_updates` before starting the new application. It adds nullable version/provenance/reply/source columns and leaves existing rows unchanged. Its down migration preserves these columns and evidence; reapplying is safe. Rolling back application code restores first-seen-only processing but retains data for a later re-enable. Do not drop or clear version/provenance columns during rollback: that would discard ordering evidence.

Focused tests use real authenticated routes, isolated PostgreSQL, and synthetic provider payloads. They cover both webhook URLs; source edits reflected in the masked inbox and CSV; local workflow preservation; first-known update, duplicates, delayed creates and equal-version conflict; concurrent microsecond timestamps; sparse/null semantics; top-level author and legacy name compatibility; malformed timestamps/fields; matching legacy baseline; tenant/branch/native collisions; nested routing contradictions; and provider remapping. No production feedback mutation, outbound message, public reply, Google action or vendor API read is required.
