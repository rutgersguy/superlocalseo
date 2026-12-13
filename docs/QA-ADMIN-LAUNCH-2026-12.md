# Assisted launch and admin recovery — December 12, 2026

**December 13 follow-up:** The previously pending production-native disposable
signup and QR/private-feedback pilot now passed. See
[the new acceptance record](QA-DISPOSABLE-LAUNCH-2026-12-13.md). The December 12
inventory and pending-pilot statements below remain dated observations.

This release targets assisted, single-location onboarding and email campaigns.
The owner confirmed that Light Hawk Studios is the only available managed Google
profile. The second-profile live test is deferred; it is not a prerequisite for
this supported launch scope. No claim of unrestricted self-service or multi-profile
acceptance follows from the automated checks.

## Evidence carried forward

- PR #248 deployed at `718fc20` with 829 backend tests in 86 suites and 16 browser
  scenarios. Fresh-customer, addressless-business, rejected-save recovery and
  multi-location isolation checks are recorded in the dated QA documents.
- The owner completed Google consent and selected Light Hawk. Reconciliation
  retained eight reviews and two existing replies. Historical connection-link
  state does not establish current Google credential health.
- Campaign issues #203 and #204 are complete for assisted email: two businesses,
  all rating paths, owner receipt, delivered-link unsubscribe and the vendor-only
  setup exception. The real provider exception fixture has no invitees.
- The December 9 acquisition and monthly-report checks include mailbox receipt.
  The December 10 report audit reconciled 44 periods and 66 populated exports.
  These are dated acceptance results, not new delivery tests for this release.
- Stripe #200 is complete for the documented hosted TEST checkout/webhook/portal
  acceptance. This release does not create a live charge.

The fresh pre-change normal-admin check at 12:29 UTC found the two production
campaign attestations unchanged: Legacy Fitness revision 3 and Aire Serv revision
1, both bound to their original campaign IDs and `honest-email-v1`. Invalid blank
location input returned 422 without changing the location list.

## Launch scope and remaining acceptance

| Area | Supported now | Separate follow-up |
| --- | --- | --- |
| Google | Assisted identity check, owner authorization and scoped import | Fresh-new-owner denial/revocation and second-profile live acceptance (#196) |
| Campaigns | Operator-configured and verified email campaign | Automatic templates and other channels; provider editor workarounds remain in #249 |
| Reports | Native acquisition and monthly reports with distinct generated/accepted/unknown states | Historical email outcomes remain unknown; no blind resend |
| Native links and feedback | Implemented direct-sharing/QR and private-feedback controls | Real-business live pilot and vendor campaign migration (#205/#206) |
| Review monitoring | Imported review history and existing replies | Deleted-source reconciliation, vendor history/edit coverage and authorized public-reply testing (#206) |

Read-only production inventory found no native collection links or native feedback
records. NerdBox's local Light Hawk test location still lacks a saved Place ID;
Google consent alone does not enable its native QR. The initial email launch uses
the verified vendor collection destination. No real public review, reply, customer
invitation or native-feedback submission is part of this release.

The homepage's shipped claim that every plan is self-serve is corrected to explain
assisted Google connection and email-campaign setup. The native collection runbook
now accurately describes its implemented prerequisite: an active owned location
with a valid saved Place ID. Provider mapping is optional for direct native links;
the operator must inspect the intended destination before sharing or printing.

## First assisted customer checklist

1. Confirm the exact business, location and Google listing. Preserve an addressless
   service-area business's chosen address scope.
2. Have the owner authorize Google through the app. Inspect the selected source,
   scoped import and saved-versus-source counts before calling setup ready.
3. Configure one neutral email campaign. Inspect the destination and all five
   rating paths after the final provider save, then record native verification.
4. Use an expressly approved test recipient only when delivery acceptance is
   needed. Inspect request history and opt-out; do not replay uncertain attempts.
5. Check first data and report states. Follow the recovery runbooks for unknown
   email or provisioning outcomes.

## Release verification

The combined branch passed `python3 /tmp/sls-broader-tests.py admin-launch-full`:
**850 tests in 87 suites**, zero failures, 96.529 seconds. Backend/frontend builds,
E2E typechecking, deployment preflight, plan literals and 16 API-error checks pass.
Existing frontend bundle-size and Browserslist notices remain.

The focused API suite first failed against the old routes (404 instead of the
required authorization response), then passed with the implementation. Its final
57-test run includes 21 new readiness cases, 12 concurrent recovery requests,
lost acknowledgements and replaced queue jobs, bounded queue failure, stale
credentials, source changes during empty imports, and an actual isolated Redis
producer initialization. Independent backend and UI review has no remaining
substantive findings.

The combined compiled API/frontend passed **28 browser scenarios** in 55.8 seconds
using `python3 /tmp/sls-broader-browser.py admin-launch-verified` with specs 29/30,
native collection, feedback follow-up and report status added to the existing
broader set. The harness uses a separate database, disabled workers, a dummy
provider key and blocked external services.

The real-API browser case restores a synthetic customer's existing integration,
drops the response after the database commit, and retries through the UI. It
observes the same event ID, one audit record, unchanged provider IDs and no second
credential write. Mock browser cases additionally cover network/503/500 ambiguity,
refresh failures, search/pagination, scoped actions and non-admin exclusion. Native
QR, private-feedback follow-up and report-state scenarios also pass locally; this
does not replace their deferred real-business pilot. Stale feedback-copy selectors
and native option assertions were corrected during the browser run; no production
behavior change was needed for those test failures.

Production deployment uses the standard script with the additive audit migration.
The release PR must record the actual backup, final commit, service health and
post-rebuild normal-admin readiness/recovery check before completion. The protected
Light Hawk baseline is eight reviews and two existing replies; campaign pilot
attestations must remain unchanged.
