# Campaign setup verification and readiness

Assisted setup and recovery for #204/#207. These controls record configuration status; they do not create or edit vendor campaigns or send invitations. The December 11 two-business pilot and native owner invitation are recorded in [#204](https://github.com/rutgersguy/superlocalseo/issues/204#issuecomment-7634880732) and [#203](https://github.com/rutgersguy/superlocalseo/issues/203#issuecomment-7634867840). That evidence does not establish safe automatic blueprint application.

## Customer and operator workflow

Customers request assisted setup under Review requests → Campaign setup. Admins open `/admin?tab=campaign-setup`, expand **Update setup / record verification**, and record in-progress, blocked, reopened, or verified status with an internal note. Existing requests default to requested; none are backfilled as verified.

Verification is an operator attestation of email configuration at a recorded time, not a delivery guarantee. The form requires a campaign synced to the customer, confirmation of the location's saved Google place ID, and every checklist item. The preview destination is built from that saved place ID, never an arbitrary redirect input. Setup writes do not call EMR, enqueue provider jobs, enroll contacts or send messages. Customer reads omit internal notes, operator identifiers and provider mapping evidence.

Multiple local branches require current, explicit branch/provider mapping and a separate campaign per branch; see [provider routing](provider-routing.md). The historical account route is supported only for an unmapped single-location account. Missing or shared provider IDs also block verification. Do not bypass these checks by changing database state to make the form accept a request.

## Manual template: honest-email-v1

Apply through supported vendor configuration, then inspect it before recording verification:

- Subject: “How was your experience with [Business name]?”
- Invitation: “Thank you for choosing [Business name]. Please share an honest review of your experience. Your feedback helps us improve and helps others decide whether we are right for them.”
- Public action: “Leave an honest review”, using this business's confirmed Google destination with the same access and prominence for every rating.
- Optional action: private feedback, clearly labeled and never a prerequisite for the public link.
- Sender/reply-to: verified business-specific details; do not copy another business's identity.
- Configure opt-outs and the provider's duplicate window. Start with one email and no automated follow-up; document any later schedule change and re-verify. SMS is outside this checklist.
- Applying configuration must not enroll contacts or send messages. Live delivery testing requires a separately authorized designated recipient.

The version identifies this manual configuration/checklist. Saving verification does not apply this template in EMR. There is no broad automatic application or mutation of existing campaigns.

After **any provider form edit**, repeat the vendor editor check demonstrated in the [December 11 pilot](https://github.com/rutgersguy/superlocalseo/issues/204#issuecomment-7632905302). The editor can initialize a saved minimum rating of 1 as 4 during an unrelated edit:

1. Select Stars, set the minimum to 1, and save; wait for completion.
2. Switch to Review sites and save again.
3. Inspect the saved form: `review_sites`, minimum `1`, automatic redirect off.
4. Open all five anonymous rating paths. Each must show this business's Google action with equal prominence and optional private feedback. Do not submit a public review.

Reopen the native setup before editing the provider campaign/form and record fresh verification afterward. Preserve existing contacts, opt-outs, campaign IDs and activity. No new invitation is needed merely to retry setup.

## Evidence and recovery

Every successful change atomically increments a revision and appends an audit event with actor, timestamp, note and verification evidence. Two operators cannot overwrite the same revision: the second save receives 409 and must refresh. An ambiguous save retry also receives a conflict rather than adding duplicate history. Reopening clears current verification but retains earlier audit events.

Customer setup requests are unique per customer/location. Repeating a request returns the same task and current revision, including while blocked, verified or awaiting re-verification. A repeat does not reset operator work. To resume a failed manual configuration, inspect what the provider already saved, record the blocker, repair only the required fields through its supported dashboard, then verify the existing campaign. A failed native verification leaves the last saved task/history untouched; correct its reported prerequisite and retry at the same revision. If a save's response was lost, refresh the queue/history before attempting another change.

Verification binds to the local business identity/address/place ID, provider organization/location, and synced campaign identity/name. Later local changes, a missing campaign, or an additional location cause customer/admin reads to show needs re-verification. Changes made only inside EMR are not automatically detected; operators must reopen and inspect after such changes. This is not continuous external monitoring.

The current template requirement is supplied by the server. Older or missing template evidence must be re-verified before invitations are allowed, even if its business binding still matches. A version change does not rewrite provider configuration, replace a campaign, change task revisions, or erase earlier evidence. The admin form uses the returned requirement and clears its checks when that requirement or the saved revision changes. Review the new checklist, inspect the existing campaign and record a fresh attestation; never bulk-mark old campaigns as current. This release retains `honest-email-v1` as the current requirement.

Archived locations are excluded from customer setup choices and the active operations queue/count. Their campaigns, setup records and audit events remain stored; they cannot be used as active invitation routes.

For blocked setup, record the missing mapping/configuration and resolve it through the supported flow. Do not mark verified merely because a campaign appeared after sync. Customer wording distinguishes requested, in progress, blocked, verified configuration, and needs re-verification. No internal note is exposed as a customer explanation.

## Validation and rollout

The lifecycle acceptance matrix is in [campaign setup recovery](campaign-setup-recovery.md). It complements existing authorization, tenant/branch isolation, wrong-place-ID, required-check and concurrent-revision tests. Browser checks use disposable local accounts; no real public review or invitation is part of recovery acceptance.

The recovery fixes require no schema change. The earlier migration `20260909020000_campaign_setup_verification` added status/revision/evidence and the event table; its down migration intentionally retains evidence. Deploy through `scripts/deploy.sh`. Rolling back the application retains campaigns and history, but also restores the older template-readiness defect; if a future template requirement changes, do not use an older binary to bypass re-verification.
