# Google connection recovery — issue #196

Settings and onboarding share the same connection UI. Status reads never provision a business. OAuth completion means authorization returned; only a used connect link with used_at establishes that a profile was selected. This historical event does not prove that Google credentials remain valid. Imported Google review count and last successful import are separate evidence; zero reviews is valid and an unperformed import is unknown.

A customer can reconnect, resume an active link, recover from a blocked popup with an ordinary link, check status, and request a scoped review import. Polling runs every 30 seconds for at most ten minutes. Provider link history is cached for 30 seconds. Initial selection requests an import automatically; refresh is rate limited to once per minute. Neither action publishes replies nor sends review invitations.

Provisioning serializes requests per client. External IDs are committed before cosmetic naming. Ambiguous external creation failures retain the creating marker so retries cannot silently create duplicate organizations. Definite provider 4xx rejections except request timeout permit retry. Provider writes are never automatically replayed after rate limiting. Reads have bounded rate-limit retries and request timeouts.

## Operator recovery

For needs_attention or CONNECTION_MAPPING_REQUIRED, inspect the stored organization and location and compare them with the provider before changing anything. A partial mapping or creating marker may represent a successful external creation whose response was lost. Find and reconcile that existing resource; do not blindly force creation. Confirm neither organization nor location belongs to another client. Existing shared mappings are refused rather than automatically moved.

## Validation and remaining work

309 backend tests passed across 30 suites including the final import-readiness guard. Two browser scenarios passed against the isolated stack with provider API responses simulated: Settings recovery/blocked popup/business selection/zero reviews and onboarding recovery. Builds passed. The AI visibility test fixture now gives engines from the same scan one timestamp.

Live Google consent and revocation still require a business owner to exercise them. Full multi-location provider mapping is not delivered by this change; the existing client-level provider location remains. EMR connect-link history is not a live credential-health API. Stripe activation remains deferred.

Provider semantics: https://www.embedmyreviews.com/docs/api/ (connect-links used_at, completed_oauth_at and newest-first listing).

## December 2026 source-conflict recovery

The legacy importer could skip every Google review because an old direct Google integration still had a connected status and token, then record a successful full provider snapshot. A recorded provider count is not proof that those Google rows were stored. A historical API configuration error also does not prove that Google authorization has expired.

Before recovering this condition, confirm the intended business and provider organization/location. Do not reconnect a different business into an existing customer's route. The owner must select the intended Google profile. When direct Google access has never stored reviews, the intended recovery is an explicit local disconnect followed by a new scoped EMR import or owner-controlled Google connection. If direct Google reviews already exist, retain them and reconcile their source before importing EMR copies; the providers use different review identifiers.

Disconnecting local direct access does not revoke the owner's Google account authorization or delete saved reviews. Used connect-link history proves a past business selection, not current credential health. A cancellation or permission denial can leave an active link unfinished; the API does not provide a distinct reason for every interrupted Google consent screen.

The connection panel distinguishes source conflicts and offers an explicit, confirmed disconnect only when direct access has no saved Google reviews. The action applies to the customer's entire direct Google integration. Importers serialize source-sensitive commits; delayed results and status checks cannot restore disconnected tokens or replace saved reviews from the other source. Previous import history stays stored, but imports older than the direct disconnect cannot establish current readiness.

On December 12 the owner completed a real reconnect in the existing NerdBox fixture and selected Light Hawk Studios, the same source documented in the September 9 account verification. The release operator observed `used_at` at 10:21:31 UTC and a fresh scoped provider read with eight unique reviews. This is live existing-account consent/selection evidence, not a fresh-customer provisioning acceptance. The reconnect changed provider review IDs and exposed duplicate local rows; reconciliation is a separately tested release fix and must be verified before this rehearsal is called complete.

| Scenario | Required evidence | December status |
| --- | --- | --- |
| Legacy direct/EMR source conflict | Failed import, no misleading successful zero; explicit recovery | Passed API/database regressions and browser confirmation/cancel/recovery |
| Direct import or refresh already in flight during disconnect | No token restoration, no direct rows committed after recovery | Passed, including concurrent status refresh and stale worker authentication failure |
| Stored direct Google reviews | Retain rows and require reconciliation before EMR Google import | Passed; direct import also refuses to replace retained EMR Google rows |
| Legacy non-Google snapshot with direct Google access | Continue importing non-Google reviews | Passed, including coalescing already-covered webhook notifications |
| Fresh tenant, repeated connect, ambiguous provisioning, empty import | Local API/database regressions; owner Google consent separately | Existing local suites rerun; provider calls simulated |
| Existing-owner consent, business selection and reconnect | Designated owner-operated Google session and provider evidence | Owner reconnect completed December 12; eight unique provider reviews; local ID-change reconciliation still needs release verification |
| Fresh owner consent, cancellation, permission denial and revocation | Designated owner-operated Google session and provider evidence | Not demonstrated by this rehearsal; do not infer from mocks |
| Multiple local locations and tenant isolation | Correct selected route, foreign/stale mappings rejected | Routing regressions and browser branch selection passed |

No customer message, public review/reply, provider relink or credential revocation is part of the local test matrix. Production recovery and rollback are coordinated by the release operator.

### Validation on December 12

`python3 /tmp/sls-google-tests.py review-green emr-onboarding.test.ts review-sync-state.test.ts provider-routing.test.ts` passed **46 tests in three suites**. The initial source regressions failed eight of 19 tests; the status/coalescing follow-up failed five of 24; the final reviewer races failed two of 26 before their fixes. Those final races cover campaign completion incorrectly advancing review freshness and a stale worker clearing a token refreshed by a concurrent status check. Logs are `/tmp/sls-google-red.log`, `/tmp/sls-google-followup-red.log`, `/tmp/sls-google-review-red.log`, and `/tmp/sls-google-review-green.log`.

Backend and frontend `npm run build` passed. `python3 /tmp/sls-google-browser.py green` passed **four browser scenarios**, after the new recovery scenario failed against the missing UI. Browser provider responses are simulated; the API/database tests use the isolated `slseo_google_20261211` database and Redis database 9. Browser screenshots include `test-results/google-source-conflict.png` and `test-results/google-source-recovered.png`. The full backend suite and deployed checks are performed on the combined release; these focused results do not replace those gates.

For unused direct access, open Settings → Integrations → Google review connection, choose **Disconnect unused direct Google access**, and confirm its customer-wide scope. Then connect the intended business or request a fresh import if its selection is already recorded. When direct reviews already exist, contact support for source reconciliation; disconnecting alone does not authorize deleting or duplicating them. Compare the resulting review count and business identity with a fresh scoped provider read before recording live acceptance.
