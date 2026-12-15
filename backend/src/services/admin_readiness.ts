import { createHash } from 'crypto';
import type { Knex } from 'knex';
import { db } from '../db/connection';
import { config } from '../config';
import { mappingIdentity } from './provider_mapping.service';
import { ProviderRoute, resolveProviderRoute } from './provider_routing';
import { googleReviewSourceState } from './google_review_source';
import { reviewSyncView } from './review_sync_view';
import { setupView, mappedCampaignClient, CAMPAIGN_TEMPLATE_VERSION } from './campaign_verification';
import { decrypt } from '../utils/crypto';
import { currentGoogleOnboardingCheck, googleConfirmationSnapshot } from './google_onboarding';

export async function readinessContext(location: any, query: Knex | Knex.Transaction = db) {
  const client = await query('clients').where({ id: location.client_id }).first();
  const integration = await query('integrations').where({ client_id: client.id, provider: 'embedmyreviews' }).first();
  const mapping = await query('provider_location_mappings').where({ location_id: location.id, client_id: client.id }).first();
  let route: ProviderRoute | null = null;
  let routeError: string | null = null;
  try { route = await resolveProviderRoute(client.id, location.id, query); }
  catch { routeError = 'Inspect and reconcile this location’s provider mapping before recovery.'; }
  const source = await googleReviewSourceState(client.id, query);
  let credentialCurrent = false;
  try { credentialCurrent = Boolean(integration?.api_key_encrypted && config.embedmyreviews.apiKey && decrypt(integration.api_key_encrypted) === config.embedmyreviews.apiKey); }
  catch { /* Unreadable ciphertext needs local credential recovery, never a provider probe. */ }
  const snapshot = createHash('sha256').update(JSON.stringify({ identity: mappingIdentity(location), route,
    revision: mapping?.revision ?? null, legacyOrganizationId: client.emr_organization_id,
    legacyLocationId: client.emr_location_id, provisioning: client.emr_provisioning_status, subscriptionStatus: client.subscription_status,
    credentials: integration?.api_key_encrypted ?? null, credentialStatus: integration?.status ?? null,
    sourceConflict: source.conflict, sourceChangedAt: source.disconnectedAt })).digest('hex');
  return { client, integration, mapping, route, routeError, source, snapshot, credentialCurrent };
}

export function recoveryActions(context: Awaited<ReturnType<typeof readinessContext>>, syncStatus: string) {
  const { route, source, integration, client } = context;
  const routingReason = !route ? 'Inspect the existing provider account and save its verified location mapping first. Recovery never creates provider resources.'
    : !config.embedmyreviews.apiKey ? 'Provider credentials are not configured.' : null;
  const credentials = integration?.status === 'connected' && context.credentialCurrent;
  const provisionReason = routingReason ?? (client.emr_provisioning_status === 'deprovisioned' || ['canceled', 'unpaid', 'incomplete_expired'].includes(client.subscription_status)
    ? 'This customer was deprovisioned or its subscription ended. Resolve the account state before restoring credentials.'
    : credentials && client.emr_provisioning_status === 'provisioned' ? 'Customer integration credentials are already available.' : null);
  const importReason = routingReason ?? (source.conflict ? source.message : !credentials ? 'Restore customer integration credentials first.'
    : syncStatus === 'running' ? 'A review import is already running.' : null);
  return { provisioning_retry: { allowed: !provisionReason, reason: provisionReason },
    review_import_retry: { allowed: !importReason, reason: importReason } };
}

export async function locationReadiness(location: any, email: string) {
  const context = await readinessContext(location);
  const { client, mapping, integration, route, routeError, source } = context;
  const reviewSync = await reviewSyncView(client.id, route, Boolean(routeError));
  const setup = await db('campaign_setup_requests').where({ client_id: client.id, location_id: location.id }).first();
  const campaigns = await db('emr_campaigns').where({ client_id: client.id });
  const mappings = await db('provider_location_mappings').where({ client_id: client.id });
  const locationCount = Number((await db('active_locations').where({ client_id: client.id }).count('* as n').first())?.n ?? 0);
  const view = setup ? setupView(setup, location, route ? mappedCampaignClient(client, location, mappings) : null, campaigns, locationCount) : null;
  const campaign = { status: view?.status ?? 'not_requested', requestId: view?.id ?? null,
    verifiedAt: view?.verifiedAt ?? null, campaignName: view?.campaignName ?? null,
    templateVersion: view?.templateVersion ?? null, requiredTemplateVersion: CAMPAIGN_TEMPLATE_VERSION,
    destinationVerified: view?.status === 'verified' };
  const report = await db('reports').where({ client_id: client.id }).orderBy('period_year', 'desc').orderBy('period_month', 'desc').first();
  const lastRecovery = await db('admin_readiness_recovery_events').where({ location_id: location.id, client_id: client.id }).orderBy('created_at', 'desc').first();
  const credentialStatus = integration?.status === 'connected' && integration.api_key_encrypted ? context.credentialCurrent ? 'available' : 'stale' : integration?.status === 'disconnected' ? 'disconnected' : 'missing';
  const unresolvedTasks: string[] = [];
  const storedGoogleCheck = await db('google_onboarding_checks').where({ location_id: location.id, client_id: client.id }).first();
  const currentGoogleCheck = storedGoogleCheck ? await currentGoogleOnboardingCheck(client.id, location.id) : null;
  const googleImportCurrent = reviewSync.status === 'succeeded' && reviewSync.lastSuccessAt && storedGoogleCheck?.evidence?.selectedAt
    && new Date(reviewSync.lastSuccessAt) >= new Date(storedGoogleCheck.evidence.selectedAt);
  const googleCheck = storedGoogleCheck && (!currentGoogleCheck || storedGoogleCheck.status === 'manually_verified' && !googleImportCurrent)
    ? { ...storedGoogleCheck, status: 'needs_reverification', reason_code: 'evidence_changed',
      reason: 'Business identity, provider mapping, review source or import evidence changed. Refresh the connection check and inspect the current business before confirming again.' }
    : storedGoogleCheck;
  const googleSync = route ? await db('review_sync_state').where({ client_id: client.id, provider_location_id: route.providerLocationId }).first() : null;
  if (googleCheck && ['escalated', 'needs_reverification'].includes(googleCheck.status)) unresolvedTasks.push(googleCheck.reason);
  const uncertainEmails = await db('onboarding_deliveries as d').join('onboarding_stalls as s', 's.id', 'd.stall_id')
    .where('s.location_id', location.id).where(b => b.where('d.status', 'uncertain')
      .orWhere(b => b.whereIn('d.status', ['sending', 'retryable']).where('d.first_attempt_at', '<', new Date(Date.now() - 23 * 3600000))))
    .select('d.id', 'd.status', 's.step', 'd.first_attempt_at');
  if (uncertainEmails.length) unresolvedTasks.push('An onboarding email has an unconfirmed outcome. Inspect the delivery receipt; do not resend outside the provider idempotency window.');
  if (!route) unresolvedTasks.push('Inspect and save the provider mapping; do not repeat an ambiguous external creation.');
  if (credentialStatus !== 'available' || client.emr_provisioning_status !== 'provisioned') unresolvedTasks.push('Restore customer integration credentials after checking this location’s mapping.');
  if (source.conflict) unresolvedTasks.push(source.message);
  if (!['succeeded'].includes(reviewSync.status)) unresolvedTasks.push('Review the last location import and retry when its source and mapping are ready.');
  if (!campaign.destinationVerified) unresolvedTasks.push('Complete the campaign setup task and verify its template and public review destination.');
  if (!report) unresolvedTasks.push('No monthly customer report has been recorded.');
  else if (['failed', 'generating', 'pending'].includes(report.status) || ['failed', 'uncertain', 'rejected', 'sending'].includes(report.email_status)) unresolvedTasks.push('Inspect the customer report status; readiness recovery does not send reports.');
  return { clientId: client.id, locationId: location.id, businessName: client.business_name, email,
    locationName: location.name, city: location.city, googlePlaceId: location.google_place_id, snapshot: context.snapshot,
    mapping: { status: route?.mode ?? (routeError ? 'needs_attention' : 'missing'),
      organizationId: route?.organizationId ?? mapping?.organization_id ?? (client.emr_organization_id ? String(client.emr_organization_id) : null),
      providerLocationId: route?.providerLocationId ?? mapping?.provider_location_id ?? (client.emr_location_id ? String(client.emr_location_id) : null),
      revision: mapping?.revision ?? null, verifiedAt: mapping?.verified_at ?? null,
      identityCurrent: mapping ? mapping.evidence?.localIdentity === mappingIdentity(location) : null,
      reason: routeError ?? (!route ? 'No usable provider route is recorded.' : route.mode === 'legacy' ? 'Legacy customer IDs are scoped to its single active location; operator identity inspection is not recorded.' : null) },
    provisioning: { status: client.emr_provisioning_status, credentialStatus },
    google: { currentStatus: source.conflict ? 'source_conflict' : 'unknown', historicalSelection: 'not_checked', historicalSelectedAt: null,
      reason: source.conflict ? source.message : 'Historical Google selection is checked in the customer connection flow. Selection and imported reviews do not prove current Google authorization.' },
    onboardingCheck: googleCheck ? { status: googleCheck.status, phase: googleCheck.phase, reason: googleCheck.reason,
      reasonCode: googleCheck.reason_code, checkedAt: googleCheck.checked_at, evidence: googleCheck.evidence,
      confirmationSnapshot: currentGoogleCheck && googleImportCurrent && googleSync && googleCheck.phase === 'profile_selected'
        && ['provider_identity_unavailable', 'operator_verified'].includes(googleCheck.reason_code) ? googleConfirmationSnapshot(googleCheck, googleSync) : null,
      humanVerification: googleCheck.human_verification ? { actorId: googleCheck.human_verification.actorId, confirmedAt: googleCheck.human_verification.confirmedAt } : null } : null,
    onboardingEmailExceptions: uncertainEmails,
    reviewSync: { ...reviewSync, firstSuccessAt: null, firstSuccessStatus: 'not_recorded' }, campaign,
    report: report ? { scope: 'customer', id: report.id, status: report.status, emailStatus: report.email_status,
      generatedAt: report.generated_at, periodMonth: report.period_month, periodYear: report.period_year } : null,
    unresolvedTasks, actions: recoveryActions(context, reviewSync.status),
    lastRecovery: lastRecovery ? { action: lastRecovery.action, status: lastRecovery.status, createdAt: lastRecovery.created_at } : null };
}
