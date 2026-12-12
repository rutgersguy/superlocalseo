# Admin readiness and recovery

Open **Admin → Readiness** (`/admin?tab=readiness`). Search by business, customer
email, location, city or ID. Each row represents an active owned location; the
monthly-report section is explicitly customer-wide. Both API routes require an
administrator. Customer accounts cannot read the cross-customer inventory or run
its recovery actions.

## What the screen establishes

The screen joins saved provider routing, credential availability, scoped review
sync, campaign verification and report facts. It shows when the listing was
observed, the last successful import for the current route/source, and unresolved
tasks. Counts from an unresolvable route are unknown, not zero. The first successful
import is not recorded by the existing schema and is not inferred from the last.

Google authorization remains **unknown** here: listing readiness makes no provider
calls. Historical selection can be inspected through the customer's Google
connection flow, but that history and a saved successful import do not establish
current credentials. Campaign destination verification means an operator recorded
the required inspection; report email acceptance does not mean inbox delivery.

Existing Provider mappings, Campaign setup and Free report leads screens remain
linked. Free report leads are separate from the customer-wide monthly report.
There is no single green badge that certifies every external integration.

## Supported recovery

Select the correct location, open **Recovery actions**, choose an available action
and enter an internal note describing the inspection and reason.

- **Restore provider integration** restores the customer's shared provider
  credential and provisioning status using an already valid scoped route. It does
  not create or replace an external organization, location or campaign. Deliberately
  deprovisioned or ended accounts must have their account state resolved first.
- **Retry review import** queues only this customer/location. Its worker checks the
  expected route and local identity before reading and again before saving. It
  imports reviews without triggering campaign synchronization, direct Google or
  Facebook imports, invitations, replies or recovery-failure email.

An import receipt says **queued**, not completed. Refresh readiness for the separate
import outcome and counts. A missing, stale, archived, foreign or conflicting route
cannot fall back to a broader import. The operator cannot use this action to bypass
the direct-Google source conflict.

Each recovery has a request ID, actor, customer/location IDs, route evidence, note,
status and timestamps. A lost response preserves the original request for retry;
it does not mint a new action. An uncertain queue acknowledgement stays visible.
Do not use the generic queue fan-out trigger as a substitute for scoped recovery.
No provider token or review/feedback body is copied into the recovery record.

## Ambiguous provisioning

An external creation may have succeeded even if its acknowledgement was lost.
Do not repeat creation or use a force flag. Inspect the existing provider account,
confirm its organization/location and intended Google listing, and save the
evidence through **Provider mappings**. That workflow verifies organization
membership through the provider API and separately records the operator's Google
identity inspection. Revision, ownership and identity guards remain mandatory.

After the explicit mapping is valid, refresh readiness and restore the local
integration. The original legacy IDs and provisioning history are not overwritten
to conceal uncertainty. An operator visit to the provider dashboard is still
required when its identity cannot be established from existing evidence.

## Agency setup versus each customer

Once for the agency: configure the supported provider REST credential, branded
connection URL, webhook configuration and queue service; maintain the current
honest-email template checklist and authorized admin accounts. Do not copy the
agency credential into notes or customer-facing instructions.

For each customer: confirm the business and location, have the owner authorize
Google through the app, verify a scoped import, configure/inspect the campaign in
the provider dashboard, and record its native setup verification. The existing
campaign task provides blocking, correction and verification history. Reconnect
uses the customer's Settings → Integrations flow; this admin release does not
impersonate the owner or revoke their Google app access.

The [assisted launch checklist](QA-ADMIN-LAUNCH-2026-12.md) identifies which live
acceptance remains separate. Automatic campaign application is not enabled.

## Deployment and rollback

Deploy with `scripts/deploy.sh --migrate` for the additive
`20261212000000_admin_readiness_recovery` table. The deployment script backs up
the database before migration and rebuilds both services. Migration rollback
intentionally retains recovery audit history; do not delete it during code rollback.

Before rolling back to code without the scoped worker guards, stop issuing new
recovery requests and confirm that no `admin-readiness-import` job is waiting,
delayed or active. Retained completed/failed jobs and audit receipts must survive.
Then rebuild the previous release using the normal deployment script. A database
restore, provider resource deletion or campaign reset is not part of this rollback.
