# Fresh-customer rehearsal — December 12, 2026

This track starts at release `0182dbc5f1869242b242e9ad6bc135d622665955`
(#247). It covers fresh registration, native onboarding, service-area locations,
provider setup/status, and empty campaign/link/report states for #196/#208.
It does not certify fresh-owner Google consent or unrestricted launch.

## Isolation and evidence boundary

API/database checks use PostgreSQL `slseo_google_20261211` and Redis database 9.
The local browser uses API port 3017 and compiled frontend port 5177. The API
harness rejects external fetches, stubs outgoing email, and disables workers.
Backend provider-boundary tests simulate organization/link creation and provider
reads while exercising real controllers, provisioning, routing, and database writes.
Browser registration uses new local accounts. The full journey registers through
the signup screen and signs in normally with verification still pending; the
smaller regression helpers mark local fixtures verified to remove that banner.
Neither path is evidence of email delivery.

No production records, live business mapping, customer invitations, public replies,
paid scan, or charge are changed by these tests. No external fixture was provisioned.
The owner's existing NerdBox/Light Hawk reconnect is separate live evidence; it
does not demonstrate new-customer provisioning or new-owner consent.

## Initial observations

`python3 /tmp/sls-google-tests.py fresh-baseline emr-onboarding.test.ts qa241-place-onboarding.test.ts provider-routing.test.ts`
passed **36 tests / three suites**. The baseline frontend production build passed.

The focused regression checks cover:

- An invalid business name must leave the customer on the current onboarding step.
- An addressless service-area location must save without inventing a private street
  address, map coordinates, or Google Place ID.
- Refusing deletion of the only location must keep that saved location visible.
- Rejected completion must keep the customer in onboarding with a retryable error.
- Missing configuration, definite rejection, and ambiguous provisioning must not
  report successful provider setup.
- Blank location names and blank service-area labels must be rejected before saving.
- Incomplete consent cannot permit import; OAuth return alone is not profile selection;
  expired links can be replaced without reprovisioning.
- An addressless location remains unavailable for native review links pending exact
  identity confirmation. Assisted campaign setup is idempotent and remains requested.
  A completed scoped empty provider import reports zero reviews; no report or campaign
  is fabricated from that empty state.

## Reproduced defects and fixes

The seven browser cases all failed against the baseline. Addressless onboarding
was blocked by the street-address requirement. Invalid business details advanced
to the next step despite a 422 response. Removing the only saved location made it
disappear locally despite the server's refusal. Rejected Finish, Finish later,
and keyword deletion likewise advanced or changed the UI without a successful save.
The shared API helper returns JSON failure envelopes rather than throwing them;
these onboarding callers now check those envelopes and preserve current data and
progress, displaying validation or retry errors. The address field now explains
how a service-area business can leave it blank and confirm its listing later.

The focused API regression had **four failures / six cases** before backend fixes:
unconfigured, rejected and ambiguous provider setup each returned
`{"success":true,"data":{"provisioned":true}}`; a whitespace-only location
name returned 201. Provisioning now returns its actual result, including false
when configuration is absent or creation fails. Ambiguous creation markers remain
protected against duplicate provisioning. Location names and service-area labels
are trimmed before validation.

Review then reproduced a partial-setup recovery defect: a saved `provisioned`
status and provider IDs with no local integration row made the retry endpoint
return true without restoring credentials. The new regression failed with the
integration still absent. Retry now runs the idempotent provisioning service,
restoring the connected encrypted credential while reusing the existing provider
organization and location. No organization-create call occurs in this recovery.

The initial browser setup had an incorrect add-form button selector, and the first
backend attempt had a read-only configuration assignment in the test fixture.
Both were corrected before counting the genuine application failures above.

## Validation

- `python3 /tmp/sls-google-tests.py fresh-green fresh-customer-onboarding.test.ts emr-onboarding.test.ts qa241-place-onboarding.test.ts provider-routing.test.ts`:
  **42 tests / four suites passed**; `/tmp/sls-google-fresh-green.log`.
- `python3 /tmp/sls-google-tests.py fresh-full`: **815 tests / 85 suites passed**;
  `/tmp/sls-google-fresh-full.log` (before the final retry-shortcut regression).
- `python3 /tmp/sls-google-tests.py fresh-retry-green fresh-customer-onboarding.test.ts`:
  **seven tests passed**, including the additional partial-setup recovery;
  `/tmp/sls-google-fresh-retry-green.log`. Its before-fix run had one failure in
  `/tmp/sls-google-fresh-retry-red.log`.
- Final `python3 /tmp/sls-google-tests.py fresh-final-full`: **816 tests / 85 suites
  passed**, exit 0 in 75.82 seconds; `/tmp/sls-google-fresh-final-full.log`.
- Backend and frontend `npm run build`: passed. The frontend retained its existing
  bundle-size and Browserslist-age notices.
- Focused browser test TypeScript compilation and `git diff --check`: passed.
- `python3 /tmp/sls-fresh-browser.py green`: **seven browser scenarios passed** in
  17.7 seconds against the rebuilt frontend and restarted API;
  `/tmp/sls-fresh-browser-green.log`. The first green invocation could not access
  the isolated Docker database; the completed run used the approved local runner.
  Screenshots `test-results/fresh-service-area.png`,
  `test-results/fresh-customer-campaigns.png`, and
  `test-results/fresh-customer-reports.png` were visually inspected. The final
  retry-endpoint adjustment is covered by its API/database test; the combined
  release reruns browser acceptance after integration.

Before-fix application failure logs: `/tmp/sls-fresh-browser-red.log` and
`/tmp/sls-google-fresh-red.log`. Provider responses in API tests are simulated;
these counts do not establish external consent, delivery, or business identity.

## Remaining owner/vendor acceptance

A designated fresh customer must complete their own Google consent and select the
intended profile in its newly provisioned organization/location. Observe actual
provider IDs, selected business identity, and the resulting scoped import. Rehearse
cancellation, permission denial, revocation and reconnect with owner control.
The provider history does not expose distinct reasons for every cancelled/denied
consent screen; an unfinished link must remain incomplete rather than be called revoked.

For a service-area business without a public street address, an owner/operator must
confirm the exact Google listing identity before saving its Place ID or mapping and
creating native review links. An absent address cannot establish that identity through
the street-address matching helper. Two-business campaign configuration/destination
and explicitly authorized delivery acceptance remain separate work.
