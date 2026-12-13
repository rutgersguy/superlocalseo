# Disposable-account launch rehearsal — December 13, 2026

The live signup/onboarding and native QR/private-feedback rehearsal passed on
production release `0bcfcdeb18400c58e77bd1f3aab89da1572f35ee`. Two disposable
accounts were registered and signed in through the normal customer browser flow.
No database flags, borrowed sessions, or fabricated authentication were used to
make those customer journeys pass.

This advances #196/#205/#206/#208. It proves new production-native accounts,
real provider tenancy creation and the native collection workflow. It does not
prove a new owner's Google consent, actual email receipt, public reply publishing,
or complete Google review edit/deletion propagation.

## Live fixtures and isolation

| Fixture | Native client | Native location | Provider organization / location |
| --- | --- | --- | --- |
| QA Disposable 20261213 — Light Hawk Studios | `11e9e86f-c646-4f9f-a338-fe60219931d3` | `4e816898-1c10-42ba-b2e0-41f9b806b800` | `34` / `41` |
| QA Disposable 20261213 — Isolation | `8e0a12f1-3f4c-4093-a4b7-ab2d2a919427` | `785d3c03-3ac0-4afe-8f6a-034c4fcf7132` | `35` / `42` |

Emails use the reserved `superlocalseo.test` domain. Registration performs its
normal transactional-email attempts; these non-deliverable accounts provide no
mailbox-receipt evidence. Neither user has a Stripe customer ID. No checkout,
charge, campaign invitation, Google review or public reply was submitted.

Locations deliberately omit city/state, website and street address. All twelve
initial scan steps remained waiting for their prerequisites, with no paid scan
started. The first account's location was explicitly named Light Hawk Studios,
and its previously confirmed Google Place ID
`ChIJnUBk_1kP9YgRfyGuF-BkCFk` was saved through Settings → Locations. This enables
direct native links without claiming Google OAuth or importing data from the
existing NerdBox connection. Existing production business mappings were not edited.

## Observed production results

The browser runner used the public `https://superlocalseo.com` frontend/API.
Provider calls ran normally on the production backend.

| Check | Observed result |
| --- | --- |
| Signup and normal login | Both registrations returned 201, showed the verification notice and entered onboarding through password login. Email verification remained pending. |
| Location creation and onboarding | Both UI location saves returned 201; both Finish requests returned 200 with `provisioned: true`. Separate provider organizations/default locations were persisted. |
| Provisioning retry | Both returned `provisioned: true`; a database read confirmed the same original provider IDs afterward. |
| Assisted campaign requests | Each customer requested setup in the UI. Repeated requests returned the same task ID and `requested` state. No campaign or invitation was fabricated. |
| Empty and incomplete states | Both reports pages showed no reports. Native-link creation was unavailable before saving a Place ID. |
| Google connection before consent | Each account created a real branded connect link; repeat creation reused the same URL. Anonymous landing pages returned 200. Status remained `awaiting_authorization`; import attempts returned 409 `PROFILE_REQUIRED`. Google OAuth was not attempted. |
| Review-link issuance | The owner created a link in the UI. Repeating `create` returned the same URL. |
| QR download and decoding | Browser downloaded an 800 × 800 PNG (6,444 bytes). Independent PNG/jsQR decoding matched the exact issued native URL. |
| Anonymous page and all ratings | Page displayed Light Hawk Studios. The same Google destination remained visible before rating selection, at ratings 1–5 and after feedback submission. Private feedback was optional. |
| Mobile, keyboard and public-data boundary | At 390 × 844 there was no horizontal overflow. Keyboard rating selection worked. Public API returned only business name and Google destination, with `no-store` and `noindex, nofollow`. |
| Lost feedback response | The first real successful POST response was deliberately dropped after the server committed. UI retry repeated the identical submission ID/payload. Two successful requests produced exactly one stored record. |
| Owner feedback workflow | Private response appeared in the owner's inbox. Owner assignment, In progress status and internal note survived reload. Export included feedback and omitted the internal note. No outbound follow-up was triggered. |
| Cross-account isolation | The second account received 404 for foreign link creation, QR download, feedback filter/export/update and Google connection lookup. Its own feedback total stayed zero. Foreign report-generation requests returned 404 in both directions. |
| Rotation and revocation | Replacement invalidated the old URL (404). The replacement initially returned 200; disabling it returned 404 and rejected a new feedback POST with 404. The browser showed Review page unavailable. |

The single native feedback ID was
`4ad8be76-be92-470e-84ef-2740f0c40d48`. Its text and author explicitly identify it
as a QA submission. The lost-response check used an actual production commit,
not a fabricated API response. All other successful browser/API responses came
from the live application.

The final collection link was disabled after the test. Fixture retirement and
the independent provider-channel inspection are recorded in the closeout below.

## Fresh isolated regression checks

On the same release, an independent isolated run passed:

- **63 backend tests / 7 suites**, 20.498 seconds: fresh onboarding, provider
  provisioning, report generation/admin/prospect recovery and delivery uncertainty.
- **22 Chromium scenarios**, 47.9 seconds: seven fresh-account/service-area/error
  retention cases; Google popup/source recovery; campaign recovery; branch
  isolation; report generation/retry/uncertain-delivery UI and native report states.
- Backend and frontend builds.

These checks used database `slseo_broader_20261212`, disabled workers/email/paid
providers and synthetic report data. A temporary saved-report fixture required
by the existing browser test was removed afterward. Server 3131 was stopped,
temporary dependency links were removed, and the worktree remained clean.
These isolated cases do not add live delivery or Google authorization evidence.

## Evidence locations

Host evidence, kept outside the repository:

- `/tmp/sls-disposable-20261213-evidence.json`: timestamped sanitized results.
- `/tmp/sls-disposable-feedback-mobile.png`: successful anonymous private submission.
- `/tmp/sls-disposable-followup-owner.png`: owner inbox and saved follow-up.
- `/tmp/sls-disposable-revoked.png`: retired link UI.
- `/tmp/sls-disposable-live-qr.png`: downloaded, decoded QR; its URL was retired.
- `/tmp/sls-broader-dec13-fresh-reports.log`: 63-test backend result.
- `/tmp/sls-broader-browser-dec13-fresh-reports.log`: 22-test browser result.

Credentials and connection-link tokens are excluded from this record.

## Provider email destination inspection

The existing empty provider QA campaign
`4ad79ff5-66e6-4638-9eb7-d5ad8caa938d` (organization 33/location 40) was inspected
through its normal dashboard session. Four read-only views covered Feedback Form,
CTA & Signature, email Advanced and Campaign Settings → Advanced Settings.
Configuration and send writes were blocked by the browser harness.

- Feedback Form exposes a saved vendor-form selector, bound to form 4.
- CTA & Signature exposes button text and signature text.
- Email Advanced exposes branding and plain-text-email options.
- Campaign Advanced exposes sequence-stop and duplicate-window options.
- No custom destination URL field was exposed in those inspected controls.

The campaign-builder configuration was identical across all four page loads;
email was the sole channel, and its form URL plus all five rating URLs still
pointed to the existing vendor form. The Invitees page showed its empty state.
No campaign settings, form settings or recipients were changed, and no invitation
was sent. Evidence is `/tmp/sls-vendor-destination-{feedback-form,cta,email-advanced,advanced,invitees}.json`
with matching screenshots; exact private baselines are excluded from the repository.

This is a documented configuration boundary, not proof that every possible vendor
workflow lacks custom links. Native destinations in vendor-delivered email remain
unverified. The supported email flow keeps the already-verified vendor page;
native QR/direct sharing works independently. #205 remains open only for the
remaining channel-migration scope, not for the completed native pilot.

## Fixture retirement

At **12:08:52 UTC**, both disposable native users/workspaces and provider
organizations 34/35 were removed. Before deletion, exact account names, emails,
IDs and ownership were matched, both provider organizations contained one expected
location and no reviews/campaigns, and both Google links had never completed OAuth.
There were no Stripe customers/subscriptions, invitations or reports, and all
twelve initial scan steps were still waiting. The issued native link was already
revoked.

Both provider deletes returned 200 and subsequent reads returned 404. Local
foreign-key cleanup removed the QA locations, setup tasks, feedback, links and
scan rows; remaining counts were asserted zero. Fixture refresh and verification
tokens were removed. The two existing campaign pilots retained exactly the same
verification evidence/revisions (Legacy Fitness 3; Aire Serv 1), and the existing
Light Hawk workspace retained eight reviews. Provider fixture 33/40 used for the
read-only channel inspection was preserved unchanged.

The evidence above remains valid after fixture cleanup; the disposable credentials
and retired URLs are not customer handoff material. No application change or
production rebuild was necessary for this rehearsal.

## Remaining scope

Owner-controlled Google authorization, cancellation/permission denial and
revocation/reconnect remain separate. The only managed profile available is
Light Hawk; the second-profile live test remains deferred. Public reply testing
still requires a designated review and approved text. Google review edits/deletions
and vendor feedback-history coverage are not established by native private
feedback testing. Existing campaign delivery/receipt/unsubscribe and Stripe TEST
acceptance remain the previously documented evidence; they were not repeated.
