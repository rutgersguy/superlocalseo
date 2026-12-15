# Paid listing submissions

Approved 2026-09-15. This supersedes older references to broad 40+ directory submission packages or a manual-first fallback.

## Monthly operation — lower-cost policy approved 2026-09-15

Automatic listing checks run on the first of each month at 07:00 UTC for active Pro accounts. This replaces the weekly recurring scan; scoped initial onboarding scans remain available during trial. The worker removes the previous daily and weekly schedules when registering the monthly schedule. A check flags findings for review and never calls the paid Citation Builder confirmation endpoint.

The included submission allowance remains one initial campaign capped at 15 credits per paid location. There is no monthly credit refill or automatic paid repeat submission. Later paid work requires a separately authorized and paid add-on. That follow-up ordering/billing flow is not implemented yet; no promise of automatic monthly submissions is made in the UI. The initial-order agent may approve sufficiently evidenced corrections after the owner confirms their details; unclear cases remain operator work. The Business Listings screen states the schedule and distinction explicitly.

## Customer promise

Pro includes one initial listing campaign per paid location, capped at 15 Citation Builder credits. It is not a monthly allowance. Trial users can review audits and confirm their details, but no submission spending occurs during a trial. Submission requires the account owner's saved confirmation of the current name, address/service area, phone, website and industry, plus a successful non-zero Pro subscription payment. Payment alone does not order listings. The initial-order agent checks a completed provider lookup against readable scan evidence, and escalates cases it cannot settle.

Audit coverage and submission eligibility are different. The registry provides 10 core directories plus relevant industry directories. The submission list is the intersection of this curated set and BrightLocal's completed lookup of available directories. An audited directory is not a promise that BrightLocal can submit to it. Already correct listings should be left alone. Missing search evidence alone is not proof a new listing is needed: verify before creating a duplicate.

Personal Training and Gym / Fitness Studio use the core directory set. They do not inherit physician directories from the broader Health & Fitness group. Fitness-specific additions require a reviewed registry change; do not pad campaigns with unrelated sites.

## Credits and packages

The included order supports cb10 or cb15 only, reserving 10 or 15 credits respectively. The full package allocation is reserved even when fewer directories are selected; do not advertise a per-selected-row discount. There is one initial campaign, not a reusable monthly balance. Unused capacity is not automatically redeemed through another campaign. Where fewer suitable directories exist, submit fewer; never add irrelevant sites to fill a package.

Aggregators, expedited service, automatic directory selection, duplicate-removal services and larger packages are blocked. These need a separately priced and explicitly authorized future product flow, not an admin bypass. No such extras checkout is implemented.

BrightLocal credit documentation: https://help.brightlocal.com/hc/en-us/articles/360036448574-What-do-I-need-credits-for-and-how-do-they-work
Management API: https://developer.brightlocal.com/docs/management-apis/agjq3z0pfs6nk-citation-builder

## Enforcement and recovery

Both tenant and admin confirmation routes call the same spending service. Tenant creation and paid confirmation require an owner or team admin; only the actual account owner can confirm business details. Campaign reads remain available to team viewers but enforce tenant/location ownership. The spending service checks the current owner snapshot on **every** paid path, Pro eligibility, the current Stripe subscription and latest invoice, positive payment, campaign ownership, completed lookup, directory relevance and package constraints. Production requires a live-mode invoice. An active flag, a zero-value invoice, an out-of-band invoice or trial expiration cannot unlock submissions. A latest invoice that cannot prove payment blocks spending; no inferred grandfathering.

Snapshots include the actor, timestamp and a hash of all confirmed fields. A changed field requires a new owner confirmation. Business rows are locked and rechecked immediately before the paid request. A location prepared by automation remains bound to its original provider-details hash across **all** campaigns and manual routes; reconfirming changed local data cannot silently submit old provider data. There is no automatic rebinding or reset endpoint.

A durable citation_orders row reserves the location's single initial order before the paid provider call. Concurrent confirmations cannot create a second order. Successful same-campaign retries return without purchasing again. Existing pre-policy submission history blocks a new automatic allocation and requires review.

An uncertain provider response or local persistence failure leaves the allocation reserved as needs_review. A process crash may leave submitting. Paid HTTP requests are never automatically retried, including a 429 response, and have a 30-second timeout. Do not delete reservations or blindly retry. Inspect the BrightLocal campaign and reconcile its actual acceptance and citation statuses before any operator recovery. The initial implementation intentionally has no automatic paid retry or reset endpoint. Financial order records prevent deletion of their associated client/location until retention is explicitly handled.

A duplicate job leaves a submitting reservation younger than ten minutes with its current worker. Older submitting reservations are escalated on the next sweep. Neither case places another paid request.

## Operator workflow

1. Ask the owner to review and confirm their saved business details on Business Listings. They can edit location details and industry from the linked Settings screens.
2. After a paid Pro subscription, the enabled initial-listings worker prepares a new provider location/campaign and waits for lookup completion. Its durable preparation claim cannot be reopened by another job; interrupted preparation requires review.
3. The agent can choose only relevant available directories with readable, corroborated correction evidence. No directory or aggregator is preselected in the manual recovery wizard. Review the package credit allocation.
4. For a case requiring a person, reconcile provider details and existing history first. The wizard attests the reviewed provider details and listing need; it does not substitute for the owner's saved confirmation. Stripe and snapshot eligibility are checked again by the server.
5. Track acceptance and progress in the submissions table. Provider acceptance is not proof that a listing is live; verification may still require the owner.

## Related work

The separate [Website crawler](WEBSITE_CRAWLER.md) adds on-page findings and repair guidance while preserving Lighthouse performance. Listing credits and website audit tasks are separate services.

## Business Listings presentation (September 26, 2026)

The owner confirmation step now precedes directory cards. Directory cards precede the owner-managed directory guide and the collapsed Listing coverage history. History loads only when opened and is labeled as listings found among checked entries, excluding unverified entries; changing scan coverage can change this percentage. Trial accounts see a benefit-focused banner explaining the payment and confirmation requirements. Monthly checks remain distinct from additional paid submissions.

## Agent rollout and evidence (December 15, 2026, #258)

`INITIAL_LISTING_AUTOMATION_ENABLED=true` enables the hourly initial-order worker. `LISTING_PAID_SUBMISSIONS_ENABLED=true` separately allows it to spend after all existing policy gates. Both default off. First enable preparation only, inspect `awaiting_submission` proposals in Admin → Citations, and verify provider contracts/configuration before enabling paid submissions. Deployment does not enroll legacy accounts into paid orders: each location needs a new owner confirmation, a proven payment, and eligible evidence. Disabling the spending flag leaves proposals visible without repeatedly calling the decision model.

`citation_listing_confirmations` stores the latest owner snapshot; `citation_listing_events` preserves confirmation and agent decisions with actor identities. `citation_listing_automation` records payment proof time, campaign binding, stable state timestamps and bounded reason/evidence. Its `details_required` state drives the separate 48-hour reminder worker. `citation_orders.status=submitted` is the authoritative accepted-order status email trigger.

Only registry domains, correction types and evidence flags reach the Anthropic decision model. Customer names, addresses, phones, websites, tokens, credentials and provider notes are omitted. A strict structured response may select at most 15 vetted domains or request review; it cannot override payment, confirmation, package, relevance, history or evidence gates. Missing credentials and invalid model responses create visible review tasks.

Automatic review limitations are intentional:

- Old scan rows without the new details hash need a fresh normal scan; scans older than 35 days or belonging to different saved details cannot authorize a correction.
- Both the scan and lookup must identify the same listing URL and readable NAP. Correct listings are left alone. Unreadable or conflicting NAP, duplicate profiles, unavailable directories and no clear selection go to review.
- A search that finds nothing does not establish that a new listing is needed. BrightLocal [documents that lookup can miss existing listings](https://help.brightlocal.com/hc/en-us/articles/360021373793-Why-are-my-existing-citations-showing-in-the-available-new-citations-list). New-listing decisions remain supervised until authoritative absence evidence is supported.
- Service-area businesses without a street address, old submission history, existing provider locations without a verified preparation snapshot, uncertain creation outcomes, and any paid reservation requiring reconciliation go to review.
- Automated provisioning requires an exact, unique industry label from the documented Business Categories endpoint. Unmapped or ambiguous industry names require review; automation never uses the legacy generic category fallback. Failed, malformed or incomplete provider-reference searches cannot create a new location.
- The [public Citation Builder API](https://developer.brightlocal.com/docs/management-apis/agjq3z0pfs6nk-citation-builder) places order status and citation rows in `campaigns[]`; a safe new order must explicitly be an unpaid empty `saved` primary order. `pending_approval` does not identify an owner-verification action. No directory reminder is inferred from it. The current public contract does not provide a distinct owner-verification signal.
- The provider can reject package availability independently of local policy. Such outcomes remain reserved for reconciliation rather than silently switching package sizes or retrying. There is no extras purchase or add-on bypass.

Public contract checked from the developer portal's [OpenAPI export](https://stoplight.io/api/v1/projects/brightlocal/management-apis/nodes/citation-builder.json?fromExportButton=true&snapshotType=http_service) on 2026-12-15. No real vendor purchases or customer email were used in development verification.
