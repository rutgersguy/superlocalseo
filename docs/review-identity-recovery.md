# Provider review ID replacement

The 2026-12-12 owner reconnect of NerdBox's existing Light Hawk Studios source
replaced the provider's eight review IDs (`9`–`16`) with `257`–`264`. The provider
returned eight reviews; importing by provider ID alone produced sixteen local
rows. This is the same intentional QA source recorded in
[the account verification](review-account-verification-2026-09-09.md).

`reconcileEmrReviewIds` runs only with a successful **complete** `fetchAllReviews`
snapshot, inside the current provider route transaction and after source and
generation checks, before normal inserts. It changes only `external_review_id`
when exactly one old and one incoming review have the same platform, author,
rating, body and timestamp. The old ID must be absent from the entire snapshot;
the new ID must be absent from the customer's stored reviews. Both local and
provider location provenance must match. It uses no whitespace trimming, fuzzy
text comparison, date rounding or inferred route for historical rows.

The rebind leaves the original local UUID, ingestion date, manual status/sentiment
and reply records intact. The following normal import can still refresh provider
fields and `ingested_at`, as it already does for unchanged IDs. Each rebind records the old/new provider IDs and route in
`audit_logs` without copying review content. Repeating the same snapshot creates
no further rebinds or audit records. Ambiguous or incomplete identities are left
alone; existing duplicate rows require a separately reviewed operator repair.

A `publishing` or `uncertain` reply aborts the whole import transaction if its
review needs a rebind. It must be reconciled by support; importing another copy
is not a recovery. Publication rechecks the external ID under the route lock
before recording approval, applying a remote observation, or sending a reply.

Regression evidence: the initial targeted run had six expected failures (missing
recovery/blocked-publication handling and two stale-publication races); the fixed
run passed all 28 tests in `review-identity-recovery.test.ts` and
`reply-publication.test.ts`; the full backend suite passed 783 tests in 82 suites,
and the backend build passed. These use isolated PostgreSQL fixtures and mocked
provider calls; no replies or provider changes are sent.

## Existing NerdBox duplicates

Read-only inspection found exactly sixteen EMR/Google rows on provider location
33 and local location `8e2c9e72-7a72-4963-abe8-61f606b9e81a`. The original eight
were ingested at `2026-12-12T06:00:48.709Z`; the new eight at
`2026-12-12T10:21:45.135Z`. Only `review_responses.review_id` has a database FK to
`reviews`, and all sixteen have zero response records and zero audit references.
All have status `new`, null sentiment and platform URL; each set has two replies.

No production repair is performed by the importer or this change. An operator
repair must recheck the full provider snapshot, exact UUID pairs and timestamps,
route, all FK dependencies and manual state, write a private full-row backup,
and atomically discard only the eight newly inserted untouched duplicate rows
while rebinding the original eight UUIDs. Preserve a durable audit of the removed
and original IDs plus the private backup hash. Abort on any changed assumption. Verify eight rows with
provider IDs `257`–`264`, two replied, and all original UUIDs after commit.

The incident-specific [repair script](../scripts/repair-nerdbox-review-ids.cjs)
defaults to a read-only transaction. Its production preview passed on 2026-12-12:
all eight explicit UUID pairs, exact ingestion timestamps, every saved column
other than IDs/ingestion time, provider content and reply flags, current route,
current FK catalog and absence of reply/duplicate audit references matched.
No production mutation was performed during that preview.

Run from the release checkout after deploying the importer fix:

```sh
docker exec -i superlocalseo-api node < scripts/repair-nerdbox-review-ids.cjs
```

Only after reviewing the preview and taking the deployment DB backup, the
authorized operator may apply with a **fresh** absolute backup filename:

```sh
docker exec -i superlocalseo-api node - --apply /tmp/nerdbox-review-id-repair-private.json < scripts/repair-nerdbox-review-ids.cjs
docker cp superlocalseo-api:/tmp/nerdbox-review-id-repair-private.json /root/.secrets/nerdbox-review-id-repair-private.json
```

The script takes the same route lock as imports/publications and locks all target
rows. It repeats every guard, exclusively creates a mode-0600 full-row backup,
fsyncs it before any SQL mutation, and records its SHA256 with IDs and route in
eight audit entries. Review text remains only in the private backup. Any failed
guard or mutation rolls back the whole database transaction; a second apply is
refused. Copy the backup out of the container immediately and retain it with the
deployment database backup. Compare its SHA256 with the printed/audited value.

The isolated repair rehearsal passes ten tests covering original fields and UUIDs,
changed-assumption refusals, a second-pair rollback, and no writes
during planning. After live application, verify count 8, IDs `257`–`264`, replied
count 2, original UUIDs, eight audit entries, and the owner's normal Reviews view.
Run another normal refresh to prove the fixed importer keeps eight rows. No
invitations, public replies, campaign changes or billing changes are involved.
