# Onboarding integration acceptance — December 15, 2026

Combined implementation of Google onboarding checks, owner-confirmed listing
setup and durable customer/operator notifications for issue #258.

## Automated validation

Fresh dependencies were installed from both lockfiles. A new PostgreSQL 15
database and Redis 7 instance were used with dummy credentials and workers off.

```text
npm test -- --runInBand --forceExit
Test Suites: 95 passed, 95 total
Tests:       967 passed, 967 total
Time:        123.189 s

backend: npm run build — passed
frontend: npm run build — passed
node scripts/check-plan-literals.cjs — passed
node scripts/test-api-errors.cjs — 16 passed
scripts/deploy-preflight.sh — passed
git diff --check — passed
```

The frontend retains existing non-blocking Browserslist age and chunk-size
warnings. A sandbox-denied initial test attempt was stopped and rerun with
access to the disposable local database; it is not counted as a product failure.

The first parallel PR run exposed a pre-existing account-scope bug: a targeted
review job also read other customers' direct Google/Facebook connections. The
queries now honor the requested client. The new two-account regression failed
twice before the fix and passed afterward; all three related suites then passed
together (**49 tests**) with parallel workers. The full PR checks are rerun on
this fix; CI parallelism remains enabled.

Independent review found and corrected owner-confirmation bypasses on manual
paid routes, stale provider details across different campaigns for one location,
concurrent preparation-state resets, unreadable provider lookup treated as
absence, and reuse of a human inspection checkbox after its evidence refreshed.
Regressions cover these boundaries. No real paid provider call or email was used.

## Combined browser acceptance

The compiled frontend and Express API ran on loopback port 38260 against the
disposable database. The browser used normal login and real application API
responses. Only external provider reads were stubbed; external HTTP and worker
execution were disabled. All data and identities were synthetic.

- Owner confirmed the exact second location's name, address, phone, website and
  industry; the acknowledgment was required and the saved confirmation survived
  reload.
- Google reminder links visibly selected the intended branch. Campaign setup
  links opened its setup dialog and exposed a concrete sender-details action,
  without private operator notes.
- A platform administrator completed manual Google inspection through the real
  form/API. The page distinguished human verification from provider evidence.
  The customer was denied the admin preview; admin preview contained counts,
  not recipient data.
- Five email templates were rendered at 390px, including the single primary
  action, location context and unsubscribe link. GET showed confirmation; POST
  saved the opt-out. Rendering does not prove delivery to an inbox.
- A real owner `PATCH /locations/:id` changed the saved business. Listing
  confirmation became invalid immediately; admin readiness reported
  `needs_reverification`, and the old Google inspection snapshot returned 409.
  The mobile confirmation form required a new acknowledgment.
- Desktop/mobile pages had no horizontal overflow or JavaScript page errors.
  Screenshots were inspected. No email or paid provider order was sent.

Evidence: `/tmp/sls258-integrated-browser-artifacts/` (`browser-results.json`,
`stale-results.json`, screenshots and synthetic email renderings). Private
fixture credentials and browser sessions are temporary and are not repository
artifacts. The isolated test log is `/tmp/sls258-integration-tests.log`.

## Remaining provider-dependent acceptance

Issue #258 remains open for capabilities unavailable in the documented provider
contracts: authoritative attached Google identity/upstream-import proof for
automatic verification, and a directory-specific customer verification signal.
Search absence also cannot authorize a new listing automatically. Supported
corrections can proceed through the bounded decision and existing payment gate;
uncertain/new listing cases remain operator-reviewed. See
[the rollout runbook](onboarding-automation-258.md) and
[listing submission policy](LISTING_SUBMISSION_POLICY.md).
