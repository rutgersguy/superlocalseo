# Broader launch checks — December 12, 2026

This pass follows deployed release `0182dbc` (#247). Fresh-customer onboarding,
multi-location isolation, and vendor-only campaign recovery were examined in
parallel. The individual evidence documents distinguish real API/database/browser
checks, simulated external responses, and actual provider configuration.

## Reproduced application failures

- Onboarding advanced or removed saved items after the API rejected the request.
  It now preserves the current step and saved data and displays the failure.
- The onboarding form required a street address even though service-area locations
  are supported by the backend. An addressless business can now save its location;
  exact Google identity still needs confirmation before collection links are enabled.
- Missing or failed provider provisioning returned a successful provisioning flag.
  The response now reflects the actual provisioning result. Retrying already saved
  provider tenancy also restores missing local credentials instead of trusting a
  status field and skipping the repair.
- An archived explicit mapping could prevent an active sibling's reviews from
  importing. Active routes now exclude archived locations while preserving history.
- Historical account-level provider IDs could reassign an archived location's
  reviews to no location or to a newly created replacement. Reusing those IDs now
  requires an explicit mapping inspection.
- Google connection status could be requested before the owned-location list had
  loaded. The connection panel now waits for that list and requires branch selection
  when appropriate.

A read-only production inventory found zero archived locations, zero archived
explicit mappings, and zero legacy clients with archived locations. No production
review repair is required for the archival failures reproduced in this pass.

## Evidence and release gate

- [Fresh-customer and service-area rehearsal](QA-FRESH-CUSTOMER-2026-12.md)
- [Multi-location and tenant isolation](QA-MULTI-LOCATION-2026-12.md)
- [Actual provider campaign exception](QA-VENDOR-EXCEPTION-2026-12.md)

Combined verification at `e77d7ec` passed:

```text
python3 /tmp/sls-broader-tests.py combined
86 suites / 829 tests passed (117.933 seconds)

python3 /tmp/sls-broader-browser.py combined
16 browser scenarios passed (38.8 seconds)

backend npm run build; frontend npm run build; npm run e2e:typecheck
All passed. Existing frontend bundle-size/Browserslist notices remain.

node scripts/check-plan-literals.cjs
node scripts/test-api-errors.cjs
./scripts/deploy-preflight.sh
Passed; 16 API response checks passed.
```

The browser run used the compiled combined API/frontend, a separate test database,
disabled workers and outbound services, and normal fixture registration/login.
Root inspected service-area, pending-campaign and selected-branch screenshots.
Independent cross-review of the two code tracks reported no substantive findings.
No migration is included.

[PR #248](https://github.com/rutgersguy/superlocalseo/pull/248) records the final
GitHub checks, deployment revision and post-rebuild verification. The existing
Legacy Fitness and Aire Serv pilot campaigns remain protected fixtures; the new
campaign rehearsal uses provider organization/location `33/40` and isolated native
accounts, not a production customer mapping.

The actual vendor-only recovery completed at 12:07:11 UTC. Native request
`410c7def-e633-4b6e-983e-366ed4af2e1d` advanced from blocked revision 1 to verified
revision 2, retaining both audit events and binding campaign
`4ad79ff5-66e6-4638-9eb7-d5ad8caa938d` to provider `33/40` and the confirmed Light
Hawk Studios Place ID. Root independently inspected the reloaded attestation and
all-five-rating evidence. A provider form-editor link returned 404; opening the
same form from the forms list recovered it without creating a duplicate. A later
edit reset the rating threshold, so the documented save sequence and five-path
recheck were repeated before verification. Provider invitees and sending activity
remained empty. Both production pilot attestation records matched their before
snapshots exactly.

Together with the two live pilot campaigns and prior owner receipt/unsubscribe
acceptance, this completes #204's supported **assisted email configuration**
scope. It does not enable automatic blueprints or establish fresh Google OAuth,
new message delivery, or a production-native recovery rehearsal for this fixture.

The deployment uses `scripts/deploy.sh`, including its database backup, preflight,
API/frontend rebuild and public checks. It includes no migration. If rollback is
needed, rebuild the prior `0182dbc` release with that same script; retain provider
IDs and review history. No data restore or campaign deletion is part of a code
rollback. The PR deployment comment records the actual backup and final checks.

## Remaining external acceptance

Automated tests do not establish fresh-owner Google consent, cancellation,
permission denial, revocation, or two-profile live mapping. The owner-controlled
steps require the actual Google account and a second managed business profile.
Previously proven Light Hawk Studios reconnect remains existing-account evidence.
Connection-link history is not current credential-health evidence.

The supported launch remains assisted onboarding. Campaign creation/configuration
still requires operator work in the provider dashboard. The broader admin recovery
workflow, including reconciliation of ambiguous external provisioning, remains
open in #207. Do not label unrestricted self-service acceptance complete from these
local checks or from an isolated-native/live-provider rehearsal.

No customer invitations, public reviews/replies, or charges were created in this
pass. The campaign recovery rehearsal contains no contacts.

