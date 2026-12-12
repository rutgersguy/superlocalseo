# Multi-location and tenant-isolation acceptance — December 12, 2026

This pass starts from deployed/main revision `0182dbc5f1869242b242e9ad6bc135d622665955`
([#247](https://github.com/rutgersguy/superlocalseo/pull/247)). It adds local evidence for
[#196](https://github.com/rutgersguy/superlocalseo/issues/196),
[#207](https://github.com/rutgersguy/superlocalseo/issues/207), and
[#208](https://github.com/rutgersguy/superlocalseo/issues/208). It does not establish
two-profile live acceptance or unrestricted self-service readiness.

## Environment and evidence boundaries

- Isolated worktree `/root/sls-provider-rate-limit`, PostgreSQL database
  `slseo_release_20261212` on port 55432, Redis database 11 on port 56379.
- Workers disabled, placeholder external credentials, provider responses mocked at
  the external adapter. The API, PostgreSQL writes, route resolution and locking,
  review importer, authentication/authorization middleware and Redis cooldowns
  execute normally. Test requests use isolated synthetic tenants.
- No production mappings, business names, readiness records or subscriptions were
  changed. No live invitation, reply, paid scan, charge or provider relinking was
  performed. Existing campaign tests call a mocked invitation adapter only.
- The one confirmed real Google profile is **Light Hawk Studios**, retained in the
  intentional NerdBox QA fixture: client `5abd4ff5-9104-4626-9aaf-bbff9de7ff9e`,
  local location `8e2c9e72-7a72-4963-abe8-61f606b9e81a`, EMR organization/location
  `26/33`. The owner's reconnect and eight-review reconciliation are prior live
  evidence recorded on #247. This pass made no live provider request and did not
  repeat that owner journey. That fixture is not two businesses or two live branches.

## Reproduced archival failures

The scheduled importer enumerated retained explicit mapping records, then asked
the active-location resolver to resolve every record. An archived branch produced
`Location not found` before the active sibling was fetched. The account therefore
retained stale active-branch reviews and reported an import error.

The regression first failed with an active review body still `Fixture review`
instead of `Active branch refreshed`. A second assertion showed that a registry
whose mapped locations were all archived threw 404 instead of returning no active
routes. Route enumeration now excludes archived locations while retaining all
mapping records and organization ownership. An archived registry cannot fall back
to historical client-level provider IDs. The active sibling imports normally;
the archived branch's review UUID, content, timestamp and mapping stay unchanged.

The legacy route had a separate identity failure. After its only local branch was
archived, a later import changed that branch's saved review `location_id` to null.
Creating a different active location before the retry instead reassigned the same
saved review to that replacement location. Both variants failed the regression
before the fix. Historical client-wide provider IDs now require an explicit
mapping inspection when local archival history exists. They cannot establish the
replacement business's identity. Fresh onboarding with no local location history
still uses the checked legacy path.

The release coordinator separately ran a read-only production inventory: **zero
archived locations, zero archived explicit mappings, zero legacy clients with
archived locations**. These reproduced failures therefore require no production
data repair at this point. Keep the guard; new customer archival can reach them.

## Reproduced connection-card lookup failure

The native browser check observed an unscoped connection-status request before the
owned-location list finished loading. If that list failed, the card treated the
missing data as an empty account and displayed **Ready to connect**. The backend
still enforced branch ownership/selection; no cross-tenant disclosure was observed.

The card now waits for an actual location-list response before status reads,
connection creation or automatic imports. A failed lookup disables connection
actions and **Check status** retries the location lookup. A confirmed empty list
still permits fresh onboarding. Browser coverage also switches between a branch
with eight saved fixture reviews and an unconnected sibling: the old review count,
successful-sync status and connection link disappear, and each operation carries
the selected branch ID.

## Local acceptance matrix

| Scenario | Observed result |
|---|---|
| Two explicit branches, a primary local location and historical provider default IDs | GET status, POST connect and POST sync without a selected branch return 409. Provisioning refuses to create/reuse a default across branches. |
| Foreign tenant's local location | Status, link creation, sync, review listing and sync health return 404 before provider calls; no job is enqueued. |
| Provisioned provider IDs and a customer-wide last-pull timestamp | Unselected branch remains `not_started`, with no successful branch import or review count. IDs and integration `connected` are not readiness evidence. |
| Selected branch with zero provider reviews | Real importer records a successful zero snapshot only for that branch. Its count is 0; the untouched sibling's count and last success remain unknown. |
| Five concurrent connection requests across two branches | All five return 200; exactly one link is created for each branch and repeat callers receive their own branch's link. |
| Three concurrent sync requests for one branch | One returns 202 and two return 429; the sibling independently returns 202. The two queued jobs carry the correct client and local location. |
| Two branch imports return one identical external review ID | The second import fails without moving or overwriting the original branch's review. Health exposes the failed branch separately. |
| Location archived while its provider snapshot is in flight | The commit is refused, saved reviews remain unchanged and active-location health excludes the archived branch. |
| Legacy branch archived, with or without a new active business | No provider read occurs and the original review UUID, local-location association and ingestion timestamp remain unchanged. An explicit mapping inspection is required before historical provider IDs can be reused. |
| Local business identity changes after inspection | Connection status returns 409 and sync health reports `mapping_required` with no current successful-source count. |
| Client attempts agency operations | Provider mappings, campaign setup queue and admin client listing return 403. |
| Browser waits for owned-location lookup | No unscoped status request occurs while loading. Lookup failure disables connection actions; retry with a confirmed empty list permits fresh onboarding. |
| Mapping evidence and concurrent mapping saves | Existing database tests cover exact local identity, strict inspection fields, live-membership response validation, foreign claims, database constraints, revision races, stale evidence and retained audit history. |
| Provisioning retries | Existing tests cover ten concurrent callers creating one organization, retained IDs after cosmetic rename failure, refusal after ambiguous creation, and retry after a definite provider rejection. |
| Scoped review and campaign operations | Existing tests cover branch provenance, one campaign sync per organization, stale mapping writes, explicit campaign binding, blocked wrong-branch invitations, and ambiguous webhook refusal. Provider writes are simulated. |

The Google identity in a provider mapping remains an **operator attestation**.
The API membership check establishes organization/location membership, not the
attached Google Place ID. Passing these fixtures does not change that boundary.

## Commands and results

```text
python3 /tmp/sls-release-tests.py multi-location-baseline provider-routing.test.ts provider-mappings.test.ts emr-onboarding.test.ts unit/emr-connection-state.test.ts unit/provider-mapping-evidence.test.ts
5 suites / 71 tests passed

python3 /tmp/sls-release-tests.py multi-location-archive-red provider-routing.test.ts
2 failed / 9 passed: active sibling not refreshed; all-archived routing threw 404

python3 /tmp/sls-release-tests.py multi-location-archive-green provider-routing.test.ts
1 suite / 11 tests passed

python3 /tmp/sls-release-tests.py multi-location-acceptance multi-location-acceptance.test.ts
1 suite / 9 tests passed

python3 /tmp/sls-release-tests.py multi-location-legacy-replacement-red multi-location-acceptance.test.ts
2 failed / 9 passed: archived review reassigned to null or a replacement business

python3 /tmp/sls-release-tests.py multi-location-final-scoped multi-location-acceptance.test.ts provider-routing.test.ts provider-mappings.test.ts emr-onboarding.test.ts unit/emr-connection-state.test.ts unit/provider-mapping-evidence.test.ts review-sync-state.test.ts campaign-setup-recovery.test.ts
8 suites / 102 tests passed

python3 /tmp/sls-release-tests.py multi-location-full
85 suites / 822 tests passed (78.497 seconds)

npm run build                  # backend/
npm run build                  # frontend/
npm run e2e:typecheck           # repository root
All exited 0. Frontend reports existing Browserslist age and bundle-size warnings.

python3 /tmp/sls-multi-browser.py acceptance
7 browser tests passed (12.3 seconds) against the compiled isolated application
```

Logs are `/tmp/sls-release-<label>.log` on the QA host. The baseline and red logs
precede the fix. The branch's full backend suite and production builds pass; the
combined release result and any production deployment must be recorded separately
before treating the change as deployed.

Browser red evidence is retained in `/tmp/sls-multi-browser-location-red.log`:
five existing checks passed and both new checks failed against the pre-fix build
(unscoped initial read and incorrect readiness after a failed location lookup).
The first attempt also exposed a missing isolated admin fixture; the runner now
ensures both ordinary and admin fixture users before testing. That setup failure
was not an application defect.

Final browser evidence is `/tmp/sls-multi-browser-acceptance.log`; the successful
branch-switch screenshot is `test-results/multi-location-readiness.png`. The run
also checks the native mapping form's inspection fields/error handling and a
390-pixel viewport. Browser provider responses remain simulated, and the server
blocks external fetches. The temporary localhost server is stopped after the run.

## Current operator work and remaining live acceptance

The existing admin tools are separate views: provider mappings, campaign setup,
invitation history, free reports, customers and queues. There is no combined
per-customer/per-location readiness screen containing Google selection, first/last
import, campaign/template evidence, report state and unresolved recovery tasks.
The customer connection panel offers scoped reconnect/import; an administrator's
generic queue trigger is not the requested scoped, audited onboarding recovery
workflow. Do not count #207 as complete from those screens alone.

The missing combined view is primarily an operator navigation/visibility gap,
not evidence that correctly scoped assisted onboarding is impossible. The smallest
useful follow-up is a read-only per-location section in the existing provider
mapping screen showing current mapping validity, review sync status/last success,
and a link to that branch's campaign task. Those facts already exist locally and
must keep unknown/failed/stale distinct; a historical successful import must not
be relabelled current Google authorization. A broad new readiness score or another
provider query on every admin page load is unnecessary.

The substantive recovery gap is narrower: the app does not provide a safe operator
workflow to reconcile ambiguous external provisioning and record the resolved
organization/location IDs, or a location-scoped, audited admin import retry. The
generic job trigger accepts an optional client but has no local-location field or
recovery evidence. Until that workflow is implemented and tested, use assisted
source inspection and the existing mapped customer connection flow. A read-only
status addition alone would not complete #207's recovery acceptance.

For a new multi-location customer, an operator still needs to:

1. Establish each intended branch and owned Google identity. The customer completes
   Google authorization through the branded connection link; the provider default
   organization/location alone proves neither identity nor readiness.
2. Inspect the attached source in the provider dashboard, record exact branch,
   Place ID, provider IDs and recent inspection evidence in **Admin → Provider
   mappings**. API membership verification runs on save. Missing or ambiguous IDs
   require reconciliation; a provisioning timeout must not be blindly retried.
3. Confirm a successful scoped import, including valid zero-review results, and
   inspect branch errors. Saved reviews are retained when a source or mapping fails.
4. Configure/inspect vendor-only campaign fields and record current template,
   destination and branch evidence in **Admin → Campaign setup**. A synced campaign
   is not configuration verification or delivered-mail evidence.
5. Rehearse two distinct authorized live profiles/branches and a second isolated
   tenant. The remaining owner-controlled live matrix must include correct source
   selection, cancellation/permission denial, revocation/reconnect, a successful
   initial import and vendor-only recovery. Existing-account Light Hawk Studios
   evidence cannot replace the missing second live profile.

See [provider mapping inspection](provider-location-mappings.md),
[provider routing](provider-routing.md), and the dated
[recovery release evidence](QA-RECOVERY-2026-12.md). No production inspection or
readiness attestation should be invented to complete this checklist.
