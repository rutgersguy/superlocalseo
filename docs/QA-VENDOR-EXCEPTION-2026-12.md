# Vendor campaign exception acceptance — December 12, 2026

The real provider configuration recovery passed. The same native request moved
from requested revision 0 to blocked revision 1, then verified revision 2 after
correction in the provider dashboard. Both audit events remain visible after
reload. This closes the remaining vendor-only recovery check for the supported
assisted-email scope of #204, alongside the earlier two-business delivery and
unsubscribe evidence. It is **isolated native / real provider** acceptance, not a
production-native signup or fresh Google OAuth acceptance.

The application under test was `0182dbc5f1869242b242e9ad6bc135d622665955` (#247).
There are no application source changes in this acceptance record. Related
lifecycle coverage is in [campaign setup recovery](campaign-setup-recovery.md);
operator requirements remain in [campaign setup verification](campaign-setup-verification.md).

## Fixture and boundaries

Production inventory had no suitable unused fixture. Existing NerdBox provider
organization 26/location 33 was preserved. With explicit authorization, the
rehearsal created one clearly named QA provider organization and its automatic
default location through the documented API, then renamed that location. It did
not create a provider customer subscription or apply an automatic blueprint.

| Identity | Recorded value |
| --- | --- |
| Provider organization | `33`, QA Vendor Recovery 2026-12-12 - Light Hawk Studios |
| Provider location | `40`, QA Vendor Recovery - Light Hawk Studios |
| Google public source | `6`, exact Place ID `ChIJnUBk_1kP9YgRfyGuF-BkCFk` |
| Feedback form | numeric `4`, UUID `dd141ff2-928f-4c42-be7b-0b43bad52e56` |
| Campaign | `4ad79ff5-66e6-4638-9eb7-d5ad8caa938d`, QA Vendor Recovery - Honest Email |
| Isolated native client | `5d63f262-fe82-4677-a70f-0bc7d0e1af60` |
| Isolated native location | `a1f756e3-2c8a-4582-bd40-fb18d951e37a` |
| Native setup request | `410c7def-e633-4b6e-983e-366ed4af2e1d` |
| Isolated operator | `6f20b17f-f45a-4334-a711-780ff25fe216` |

The native fixture used normal registration, location creation, setup request,
login, mapping, onboarding completion and campaign setup routes against database
`slseo_campaign_20261211` on port 3115. Only the disposable administrator role
was assigned in the test database. No mapping, campaign, setup status or
verification evidence was inserted directly into the database. Mail delivery was
stubbed; workers were disabled. Paid-provider access and external writes from
the native server were blocked. The actual review job ran only for the exact
fixture client/location, with real provider GETs scoped to organization 33/location
40. No queue worker was started; the test queue connection does not honor the
Redis URL's database suffix, so it must not be treated as an isolated worker pool.

Normal owner login was used for both dashboards. No existing user session was
borrowed. Provider configuration used actual controls in the supported dashboard;
no internal dashboard mutation endpoint was replayed. The current
[provider API reference](https://www.embedmyreviews.com/docs/api/) documents
campaign listing and invitations, but no campaign/form editing API.

## Observed recovery

All times below are UTC on December 12, 2026.

| Time | Observation |
| --- | --- |
| 11:27:54–11:27:57 | Created organization 33 with location 40; membership confirmed, initial campaigns empty, rename HTTP 200. |
| 11:33:50 | Native customer requested setup, revision 0. |
| 11:36:00 | Admin recorded blocked revision 1: the real provider location had no Google source and no campaign. |
| 11:37 | Connected the confirmed Place ID using Google **Public Access**, without Google authorization or publishing permissions. |
| 11:40 | Inline form creation's **Customize form first** link opened `/collect-reviews/4/edit` and returned 404. |
| 11:47 | Recovered the same form through Review Tools → Feedback Forms, using its UUID edit link; corrected business identity and review access. |
| 11:48:41 | Created the single campaign with form 4 and no customer list. |
| 11:49:06–11:49:15 | Inspected source details, including the exact Place ID, then recorded native mapping revision 1 to organization 33/location 40. Provider membership validation returned 200. |
| 12:01:56 | Campaign reload confirmed one immediate email, no follow-ups/SMS/WhatsApp, neutral business copy, subject, heading, CTA and signature. |
| 12:04:51 | A later form edit reproduced the known vendor minimum-rating reset: saved configuration was 4, so native verification remained blocked. |
| 12:05:45 | Narrow Stars/minimum-1/save → Review sites/save recovery persisted `review_sites`, minimum `1.00`, automatic redirect off and AI review helper off. |
| 12:06:00–12:06:20 | All five anonymous rating paths passed with the business's own Google action and equal placement. |
| 12:06:30 | Normal provisioning returned `provisioned: true`; the scoped review job imported the real campaign using only organization 33/location 40 reads. |
| 12:07:11 | Native verification PATCH returned 200 with the original request ID and revision 2. |
| 12:07:55–12:08:30 | Admin history and customer view reloaded successfully; exact campaign attestation and both audit events confirmed. |
| 12:09:03 | Read-only recheck of the numeric form edit URL still returned 404, confirming the upstream shortcut defect persists. |

Actual dashboard work included Integrations → Google Public Access and source
Details; Campaigns → Request Reviews; the first-campaign and inline-form dialogs;
Review Tools → Feedback Forms; the UUID form editor's Setup, Content & Flow and
Appearance sections; campaign message editor, sender settings and advanced
settings; campaign totals and Invitees. The append-only browser evidence contains
28 completed provider visits from 11:47:49 onward, in addition to the earlier
creation/recovery visits. Native browser work covered provider mappings, blocked
setup, verification history and the customer's Campaign setup dialog.

The campaign initially had four messages and SMS on message 1. The three unused
follow-ups were removed. Final saved settings were:

- One immediate email; SMS and WhatsApp disabled; no enrolled customer list.
- Subject “Share your experience with Light Hawk Studios”; heading “Your honest
  feedback is welcome”; neutral optional-review wording; CTA “Leave an honest
  review”; signature and From Name “Light Hawk Studios”.
- Approved owner mailbox saved and reloaded as reply-to and optional private
  feedback recipient. No mailbox value is published in this record.
- Duplicate requests ignored for 14 days; sequence stops upon clicking the review
  link. The email preview includes Unsubscribe. No live unsubscribe or delivery
  test was performed for this empty fixture.
- Public form displays Light Hawk Studios, has no automatic redirect or AI review
  suggestions, and offers clearly optional private feedback.

The final public URL was
[the QA honest-review form](https://app.superlocalseo.com/review/qa-vendor-recovery-2026-12-12-light-hawk-studios).
Fresh anonymous browser contexts opened `?rating=1` through `?rating=5`. Every
request returned 200 and showed exactly
`https://search.google.com/local/writereview?placeid=ChIJnUBk_1kP9YgRfyGuF-BkCFk`.
At a 1280×900 viewport, each public action had the same rounded bounds
`[376, 295, 528, 58]`. Each also displayed **Optional private feedback**. No public
review, private message, Google authorization or review-link submission occurred.

The form reset requires waiting for each control/save to finish and inspecting
persisted state, not trusting the slider's visible value. The successful narrow
retry moved the slider to its maximum and back to minimum 1, saved Stars, then
saved Review sites and reloaded. Later form edits still require this inspection
and all five public checks. The broken numeric shortcut is recovered through the
normal form list's UUID link; do not create a duplicate form.

## Native evidence and absence of sends

The reloaded admin GET returned `status: verified`, `revision: 2`,
`mappingReady: true`, and current `honest-email-v1` evidence. Its attestation
contains the exact campaign UUID above, organization `33`, provider location `40`,
confirmed Place ID and matching public review URL. History contains exactly:

1. Revision 1, blocked, 11:36:00.848, with the original missing-configuration note.
2. Revision 2, verified, 12:07:11.172, with the correction and configuration-only
   scope recorded by the same disposable operator.

The customer view says: “Email campaign setup checked on 12/12/2026: QA Vendor
Recovery - Honest Email. This confirms configuration, not delivery.” It exposes
no internal operator note. Invitation history is empty.

At 12:06:40 the real provider campaign list showed Sent 0, opened 0, clicked 0,
Completed 0 and Opt-out 0. At 12:06:54 Invitees displayed **Add Your First
Invitee**. The documented campaign list API omitted statistics; native metrics
correctly remained null and the customer saw **Unknown provider invitations**
and **Delivery unconfirmed**. Those missing API fields were not interpreted as
zeros; zero activity was independently inspected in the provider dashboard.

A read-only native database check at 12:09:40 confirmed one setup request,
zero invitation batches, zero invitation attempts, and all six initial-scan
ledger rows still waiting. No contacts, enrollments, invitations, emails, SMS,
public reviews/replies, paid scans, subscriptions or charges were created by this
rehearsal. The empty, clearly labeled provider fixture is retained for review.

## Protected pilots and checks

Normal production admin reads at 11:22:52 and 12:08:14 returned identical full
setup-request arrays for both working pilots, including verification and events.
Neither pilot nor the existing NerdBox fixture was mutated.

| Business | Provider organization/location | Verified campaign | Revision / events |
| --- | --- | --- | --- |
| Legacy Fitness Solutions Inc | 28 / 35 | `8ba9bc73-cff0-4131-8f0b-f284319482c0` | 3 / 3, unchanged |
| Aire Serv of South Tulsa | 23 / 30 | `02ba448a-eb75-4fc2-80ea-d0cbd3121c6f` | 1 / 1, unchanged |

Focused regression command:

```text
python3 /tmp/sls-campaign-tests.py vendor-exception-baseline campaign-setup-recovery.test.ts campaign-setup.test.ts
Test Suites: 2 passed, 2 total
Tests:       13 passed, 13 total
```

Backend and frontend `npm run build` passed. No source change required another
regression run. Browser assertions confirmed persisted provider configuration,
five anonymous public paths, exact native campaign binding, both audit events,
customer configuration wording and unchanged production pilots. The initial
native verification browser wait used an overly exact text selector; the save
had already returned 200. A fresh GET and history reload proved revision 2, so
the verification write was not repeated.

Sanitized conclusions are recorded here. Private host evidence is under
`/tmp/sls-vendor-exception-*`, including `form-saved.json`,
`campaign-saved.json`, `public-paths.json`, `provider-counters.json`,
`provider-invitees.json`, `vendor404.json`, `native-queue-read.json`,
`native-verified-save.json`, `native-owner.json`, `native-audit.json` and
`pilots-unchanged.json`, with screenshots and the provider visit log. Credentials
and browser storage are excluded from the repository.

## Acceptance decision

Recommend closing #204 for supported **assisted email campaign setup**. The
[earlier two-business pilot](https://github.com/rutgersguy/superlocalseo/issues/204#issuecomment-7634880732)
provides distinct live destinations, owner receipt and delivered-link unsubscribe;
#247 supplies request idempotency, blocked/retry, template and archive recovery;
this rehearsal supplies real vendor configuration failure and correction followed
by native verification. No campaign-specific criterion remains unproven within
that supported scope.

Automatic blueprint application remains disabled; assisted setup is the supported
fallback. The provider's numeric edit-link defect and rating reset remain upstream
hazards covered by manual recovery and mandatory verification. This result does
not close fresh owner-controlled Google consent/revocation acceptance in #196,
all operations acceptance in #207, unrestricted launch, SMS, or automatic campaign
provisioning. No further owner action or provider capability is required for this
completed assisted-email recovery check.
