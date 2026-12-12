# Assisted campaign setup recovery acceptance

Scope: the supported assisted campaign path in #204/#207. The provider's documented API does not create/edit campaigns. A “failed apply” here means an interrupted or rejected manual configuration/attestation, not an automatic provider apply job. No dashboard-session endpoints or broad template application are used.

## Acceptance matrix

| Scenario | Required result | Automated coverage |
| --- | --- | --- |
| Concurrent/repeated setup request | One task for the location; same ID and revision; no campaign or invitation created | `campaign-setup.test.ts`, `campaign-setup-recovery.test.ts` |
| Retry requested, in-progress, blocked or verified setup | Preserve current status, campaign/counters and audit events; resume the existing task | Recovery integration lifecycle and browser test |
| Verification fails on a missing/incorrect campaign | HTTP 409; no revision/evidence changed; correction can succeed on the same revision | Recovery integration test |
| Successful save response lost, or two operators save the same revision | One successful revision/event; retry receives 409 and operator refreshes | Setup and recovery integration tests |
| Older/missing template evidence with otherwise matching identity | Needs re-verification in both views; invitation route rejects; retain existing campaign and historical evidence | Recovery integration template test |
| Fresh verification after template change | Same task/campaign; a new revision records current proof; prior proof remains in history | Recovery integration and browser tests |
| Template requirement changes while admin form is open | Show the server's new requirement and clear old checklist selections before saving | Browser template contract test with simulated future versions |
| Local identity/provider mapping revision changes | Needs re-verification; wrong branch/stale route cannot send | Existing setup and provider-routing integration tests |
| Verified location archived while another location is active | Customer status remains available; active queue/count omit archived request; invitation route rejects; records/history retained | Recovery integration archive test |
| Unauthenticated/customer/foreign-client access | 401/403/404 as appropriate; no agency evidence or internal notes exposed | Existing setup integration tests |

`backend/src/__tests__/campaign-setup-recovery.test.ts` uses real local HTTP handlers and PostgreSQL, with external fetch blocked. Its campaign cache includes pre-existing activity counters, so lifecycle assertions check preservation rather than merely an empty account. `tests/e2e/27-campaign-setup-recovery.spec.ts` registers disposable accounts and signs in normally. The template contract case simulates only queue/update responses; backend version enforcement is exercised independently by the integration test.

## Local validation — December 11, 2026

The baseline reproduced five failing assertions: old and missing template versions still reported verified; archived setup status returned HTTP 500; the active queue counted an archived request; and the archived invitation route threw a TypeError instead of a 409 readiness conflict. The remaining 756 tests passed. Both new browser tests failed on the old build at the expected stale-template/hardcoded-version assertions.

After the fixes, the isolated database `slseo_campaign_20261211` and Redis database 10 produced:

- Backend `npm test -- --runInBand --forceExit`: **761 tests / 81 suites passed**.
- Backend and frontend `npm run build`, and root `npm run e2e:typecheck`: passed.
- Rebuilt local browser acceptance, `27-campaign-setup-recovery.spec.ts --retries=0`: **2 passed**, including normal account login, blocked retry, preserved campaign/history, current-template re-verification, changed-template checklist reset and mobile overflow check.
- Static deployment guard, plan-literal check and all 16 API-error checks: passed.

The browser harness served only the isolated build on `127.0.0.1:3115` and blocked external fetches. No provider campaign, real invitation or public review was changed by these checks. Production deployment and the post-rebuild reads below are separate acceptance steps.

## Remaining operator acceptance

The two live provider campaigns are already verified: Legacy Fitness `honest-email-v1` revision 3, Aire Serv `honest-email-v1` revision 1. Preserve those configurations, contacts, opt-outs and invitation history. Do not re-run delivery testing or reopen a working campaign merely to exercise a recovery control.

After the release rebuild, normal admin/customer reads must still show those verified states and IDs. An unchanged current-template campaign must not require re-verification. Repeating an already-authorized customer setup request may confirm the same ID/revision without creating work. Real vendor-only failure recovery must be observed when a legitimate configuration failure/change occurs, or rehearsed on an explicitly designated disposable provider campaign; the isolated tests cannot prove recovery of a vendor dashboard save failure. Record each remaining provider-dashboard visit and the saved configuration inspected. After any form edit, follow the rating-reset recheck in the [operator runbook](campaign-setup-verification.md).

No automatic blueprint application, new template release, production campaign edit, or invitation is included in this recovery change. Broader Google provisioning/reconnect/sync controls remain the separate #196/#207 track.
