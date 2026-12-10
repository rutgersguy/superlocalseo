# Launch readiness implementation plan

> Execute inline with superpowers:executing-plans; review the completed branch independently.

**Goal:** Complete the approved launch recommendations from issue #242 without reimplementing delivered work.
**Architecture:** Preserve the existing React/Express/Postgres application, native collection and assisted EMR setup. Use the canonical build source on a feature branch and the isolated test stack. Existing untracked design files remain untouched.
**Spec:** GitHub #242 and the December 10 review accepted by the owner: annual selection and policy consistency, designated provider pilot, report/review acceptance, Stripe last, then reconcile stale tickets.
**Constraints:** No real charges or customer outreach. No public replies without designated content. Never invent business identity, delivery or launch evidence. Retain existing prices, discounts and refund policy. Use supported provider interfaces. Deployment must use scripts/deploy.sh, backup and post-rebuild verification.

## Review focus
- Annual/Multi intent survives Settings, reload and checkout; explicit customer changes win.
- Browser storage unavailable or malformed does not crash billing.
- Published terms describe actual intervals, confirmation, cancellation and retention rather than invented implementation.
- Campaign readiness never implies delivered invitation; no repeated send on unknown outcome.
- Historical QA is distinguished from fresh tests and owner-only acceptance.

## Tasks
- [x] 1. Reproduce annual signup → Settings → checkout loss in browser. Add regression, preserve selection in Settings/checkout, verify all plan/interval choices and explicit changes. Files: frontend/src/pages/Settings.tsx, Register.tsx, BillingPage.tsx; tests/e2e/24-launch-readiness.spec.ts.
- [x] 2. Reconcile Terms.tsx and Privacy.tsx against deployment and existing policy; expose links at registration/checkout. Do not create new refund or retention promises. Verify public routes, links and mobile rendering.
- [x] 3. Run isolated backend regression, builds, API guards and relevant browser journeys. Independently review diff, fix material findings, commit/push, PR/checks/merge, deploy and recheck.
- [ ] 4. Inspect designated provider fixtures and actual campaign capabilities. Prepare supported setup/delivery/opt-out rehearsal; use only authorized internal recipient. Verify review identity, sync, native links and recovery; document any owner-only actions.
- [ ] 5. Reconcile populated reports/exports and scheduled delivery against data. Preserve immutable historical PDFs. Complete available Stripe TEST browser/webhook/portal checks and inspect live configuration read-only.
- [ ] 6. Update release status and GitHub ticket dispositions using evidence; close superseded scope only. Launch only capabilities whose acceptance is established, with assisted setup disclosed where it remains necessary.

## Progress
Plan accepted by reference to the prior recommendations; owner requested proceeding to launch. No additional design approval is needed for these defined fixes. Existing canonical-source rules take precedence over moving work to another checkout. External fixture/invitation authorization requested asynchronously; independent code work continues.

Code slice: tasks 1 and 2 implemented; independent review findings fixed. Original and review regressions were observed failing, then 9/9 browser scenarios passed. Backend baseline 687/74 passed. Ruling: maintain previous policy pages and apply new versions only to new accounts; existing-account notices are not inferred or sent. Ruling: preserve disconnected integration states while restoring credentials. No new refund policy or pricing. Task 3 completed: PR #243 deployed as 5a9c9f5, final CI 698 tests / 76 suites and post-deployment browser/module checks passed. Tasks 4–5 remain partial: six imports restored, 44 historical report periods reconciled, revised exports accepted and actual TEST browser payment/hosted receipts passed. Owner Google/destination confirmations, invitation permission and remaining multi-location/delivery acceptance are still required. Task 6 ticket reconciliation is recorded in #242; duplicate historical tickets #238 and #87 were closed. See QA-242.md for current deployment and rollback evidence.
