# Billing recovery closeout — December 10, 2026

Issue #200 follow-up to the launch acceptance in QA-242.md. No live charges, production plan migrations or customer messages are part of this rehearsal.

## Behavior

A missing, malformed or out-of-range Stripe renewal date is stored as null. Valid top-level Unix seconds remain authoritative. Item-level dates supply a single date only when every item has the same valid end. A paid active subscription can recover without an invented renewal date; invoice, pending-update and plan verification still control access.

Billing status remains available when Stripe confirms the stored subscription is missing (`StripeInvalidRequestError`, `resource_missing`, HTTP 404). It reports `billingIssue: SUBSCRIPTION_MISSING`, no current price or renewal date, and does not mutate the account. The browser displays the warning instead of claiming an active subscription. Other provider failures still propagate.

For current pricing, an explicitly reviewed checkout proceeds through the existing customer subscription reconciliation before creating a replacement: a single matching subscription is reattached, ambiguous ownership/multiple subscriptions/pagination block creation, and unpaid attempts retain existing idempotency controls. Legacy accounts continue to require support review; no automatic conversion to new pricing.

## Evidence

- Before fixes: 14 date regressions failed (invalid SQL dates, coerced epoch or undefined); missing-reference regressions reproduced the early Stripe failure.
- After fixes: 76 targeted tests passed, including six PostgreSQL webhook cases that committed paid access, null renewal dates and one receipt across repeated delivery.
- Full backend run: `bash /tmp/sls242-csv-test.sh` — 746 tests, 80 suites passed. Both isolated container builds passed. All 11 launch browser regressions passed, including owner-assisted recovery and stale payment-return handling.
- `scripts/verify-billing-recovery.cjs` uses a disposable account, normal HTTP login, exact isolated database guard, TEST Stripe key, disabled workers and placeholder mail credentials. Actual Stripe missing-reference response returns usable billing; explicit checkout creates one subscription after customer reconciliation. A real test-card decline records past_due and one queued notification despite duplicate HTTP delivery. Simulated elapsed grace blocks customer API access while preserving billing access. Successful TEST Visa retry restores Starter access and clears payment_failed_at; delayed failure cannot revoke recovery and another checkout returns 409.
- Webhooks in this recovery runner are signed locally and delivered over HTTP. It does not claim Stripe-hosted delivery; hosted-payment evidence is in QA-242.md, and actual portal card change/cancellation/return plus cleanup are recorded in [#200 acceptance](https://github.com/rutgersguy/superlocalseo/issues/200#issuecomment-7587286459) and [cleanup](https://github.com/rutgersguy/superlocalseo/issues/200#issuecomment-7587458001).
- Browser acceptance uses normal login on the disposable account, checks missing-reference recovery and legacy support-only behavior in both billing and Settings, then checks the recovered Starter plan and renewal date. The fixture must have onboarding_step 5 so the Settings route is reachable.

## Operations and limits

The currently inspected production NerdBox subscription exists in Stripe LIVE and is `incomplete_expired`; the September missing-reference symptom does not reproduce on that current reference. Its legacy pricing and production data were left unchanged. A missing legacy reference requires operator review of customer ownership and subscription history rather than silently creating a new customer or changing prices.

The test runner leaves its private fixture between setup/run for browser inspection. Always run its cleanup command; it deletes only the recorded TEST customer/account, synthetic receipts and queued notification. No live webhook endpoint or production Stripe API version is changed. This is not a full newer-Stripe-version migration.

Deployment uses scripts/deploy.sh after PR checks and review; GitHub #200/#242 record the exact deployed commit and post-rebuild checks. No database migration is required.

## Final review safeguards

Unpaid replacement checkout clears stale renewal dates and paid status while retaining an existing trial without extending its end. Reattachment uses verified paid synchronization or a nonpaid state; first observed past-due recovery starts a failure marker only when none exists. Creating/restarting a subscription requires the account owner; team members receive an owner-assisted path. Preview, confirmation and portal share the rule that an existing subscription pointer with no customer reference requires support review, never a new customer. Unknown ownership of payable incomplete attempts blocks cancellation and replacement. Item-period fallback requires a complete page; fractional seconds are malformed. A missing-reference warning takes precedence over a stale payment-success return URL. Cleanup tolerates an already deleted TEST customer.

Final review regressions were observed failing, then 33 targeted unit tests and the full 746-test suite passed. The rebuilt app returned HTTP 409 from preview and portal when the owned fixture retained its subscription pointer but lost its customer reference; the original customer was restored without creating a replacement. A real nonzero replacement was observed as incomplete with a null period before payment, customer API access returned 402, and normal browser reload showed checkout rather than active access. The subsequent actual TEST decline/retry/late-event run passed again.
