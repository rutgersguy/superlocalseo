# Listing onboarding verification — December 15, 2026

Scope: issue #258 section 2. Verification used a new PostgreSQL container on `127.0.0.1:55259` and a new Redis container on `127.0.0.1:56259`, dummy credentials, mocked Stripe/BrightLocal/model responses and disabled background workers. No production data, paid vendor request or real email was used.

## Automated checks

From `backend/`, with the isolated test environment:

```text
npm test -- --runInBand --forceExit --runTestsByPath src/__tests__/listing-onboarding.test.ts src/__tests__/citation-submission-policy.test.ts
Test Suites: 2 passed, 2 total
Tests:       46 passed, 46 total

npm test -- --selectProjects unit --runInBand --runTestsByPath src/__tests__/unit/listing-decision.test.ts src/__tests__/unit/brightlocal-campaign-contract.test.ts
Test Suites: 2 passed, 2 total
Tests:       23 passed, 23 total
```

Coverage includes owner/viewer/team-admin and tenant isolation; stale browser snapshots; current-owner confirmation on manual and agent paid paths; location-wide provider snapshot binding; active/trial/zero/out-of-band/unrelated payments; stable reminder eligibility; asynchronous lookup; relevant/readable scan evidence; model bounds; disabled spending proposals; concurrent preparation and payment; late stale-worker payment failures; in-flight versus abandoned paid reservations; uncertain provider outcomes; and actual database persistence failure after mocked provider acceptance.

Contract tests use the official public BrightLocal response structure. They cover nested campaign orders, unsupported owner-verification inference, exact industry category matching, missing/incomplete/erroring reference lookups, current campaign availability, and no retry of a paid HTTP 429.

Backend `npm run build` and frontend `npm run build` passed. Frontend retained existing non-blocking Browserslist age and bundle-size warnings. `git diff --check` passed.

## Real customer browser path

A compiled Express API and compiled frontend were served at `http://127.0.0.1:38259`, using the same isolated database and Redis. The browser signed into a newly created synthetic account; API responses were real, not intercepted or mocked. It selected a second location through `/dashboard/citations?locationId=<fixture location UUID>`.

Observed output:

```json
{"login":"real fixture","savedDetails":"name,address,phone,website,industry checked","locationDeepLink":"South only","confirmationHTTP":200,"reloadPersistence":true,"mobileOverflow":false,"javascriptErrors":0}
```

The confirmation button stayed disabled until the owner checked the acknowledgment. The server returned `{ "confirmed": true }`, and the confirmation remained visible after reload. The mobile check used a 390×844 viewport. The synthetic screenshot is `/tmp/sls258-listing-confirmed-mobile.png` on the development host.

## Production acceptance limits

These tests do not prove a real provider purchase, real model decision, directory publication or delivered customer email. Both worker scheduling and paid spending remain disabled by default. The queue/reminder implementation is integrated separately; run the combined suite before rollout.

Automatic new-listing creation remains operator-reviewed because absence in a search is not authoritative proof. Existing provider locations without an audited snapshot, old scans without a details hash, ambiguous category mappings and unknown provider history require review. The public Citation Builder contract does not identify a distinct directory owner-verification action; `pending_approval` is not treated as one. See [the submission policy](LISTING_SUBMISSION_POLICY.md) for the precise gates and rollout controls.
