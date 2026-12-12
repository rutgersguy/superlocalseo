# December 12 recovery release

This release covers campaign setup evidence, conflicting Google review sources,
and replacement provider review IDs discovered during the owner's live reconnect.
It does not establish unrestricted self-service launch readiness. Remaining
acceptance is tracked in #196, #204, #206, #207, #208 and #242.

## Reproduced failures and changes

- Old or missing campaign template evidence remained verified; archived setup
  requests caused status errors and incorrect queue totals. Current requirements
  now invalidate stale evidence without changing working campaigns or their history.
- A legacy direct Google token could cause all EMR Google reviews to be skipped
  while the import was recorded as successful. Source conflicts now stop that
  import, retain reviews, and provide deliberate recovery for unused direct access.
  Concurrent refreshes, status checks, and stale failures cannot undo disconnects
  or clear replacement authorization.
- The owner reconnected Light Hawk Studios, the original source in the NerdBox
  test workspace. Provider selection completed at 10:21:31 UTC and the provider
  returned eight reviews with replacement IDs. Local imports retained both sets.
  A complete snapshot can now rebind an exact, unambiguous replacement to the
  original local review UUID. Reply history is retained and unresolved publication
  blocks a rebind. No public reply is sent by reconciliation.

## Combined validation

- Isolated PostgreSQL database `slseo_release_20261212`, Redis database 11,
  placeholder external credentials and disabled workers.
- `python3 /tmp/sls-release-tests.py full`: **809 tests / 84 suites passed**.
- The actual importer regression failed with 16 rows where eight were expected,
  then passed with the hook in place. Repeated complete imports and a failed fetch
  retained eight original UUIDs, manual state, draft history and eight audit events.
- Backend and frontend production builds, E2E TypeScript, deployment preflight,
  plan-literal check, and all 16 API-error checks passed.
- `python3 /tmp/sls-release-browser.py green`: **six browser checks passed**
  against the compiled isolated application with simulated provider responses.
- Independent review covered source switching, publication identity and the
  guarded repair. No unresolved release blocker was found in the changed code.

## Deployment and live verification

Deploy through `scripts/deploy.sh` without migrations. Record the resulting
revision, database backup, site/API checks and observed native UI on the PR.
Legacy Fitness revision 3 and Aire Serv revision 1 must remain verified with
their existing campaign IDs and history after the rebuild.

The existing sixteen-row NerdBox incident requires the separate guarded repair
in [the identity recovery runbook](review-identity-recovery.md). Its read-only live
preview passed; ten isolated repair tests cover changed assumptions and atomic
rollback. Apply only after deployment, keep the private full-row backup outside
the container, and compare all eight original UUIDs and two replies with the
fresh provider snapshot. Do not infer live repair completion from these tests.

Rollback uses the previous deployed source `e16a641` and the same deploy script.
Retain the database backup and repair backup; reverting application code does
not restore removed duplicate rows or require replaying invitations. Restore the
temporary test trial window through the normal admin controls after rehearsal.
