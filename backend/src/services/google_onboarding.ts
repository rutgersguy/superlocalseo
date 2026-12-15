import { createHash } from 'crypto';
import { db } from '../db/connection';
import { config } from '../config';
import { connectionState } from './emr_connection_state';
import { listConnectLinks, listReviewSources } from './embedmyreviews.service';
import { googleReviewSourceState, lockGoogleReviewSource } from './google_review_source';
import { mappingIdentity } from './provider_mapping.service';
import { resolveProviderRoute } from './provider_routing';
import { reviewSyncView } from './review_sync_view';

const digest = (value: unknown) => createHash('sha256').update(JSON.stringify(value)).digest('hex');
export const GOOGLE_AGENT = 'google-onboarding-agent-v1';
export function googleConfirmationSnapshot(check: any, sync: any): string {
  return digest([check.binding, check.evidence?.selectedAt, sync?.generation, sync?.last_success_at]);
}

/** These are observations, never a synthetic provider identity or Google verification claim. */
export function googleCheckDecision(phase: string, syncStatus: string, _sourceCount: number | null) {
  if (['source_conflict', 'needs_attention', 'mapping_required', 'CONNECTION_MAPPING_REQUIRED'].includes(phase))
    return { status: 'escalated', reason_code: phase, reason: 'Inspect the existing account, source and location mapping. The agent cannot safely resolve this state.' };
  if (['not_started', 'awaiting_authorization', 'select_business', 'expired', 'revoked'].includes(phase))
    return { status: 'waiting_customer', reason_code: phase, reason: 'The Google connection still needs the customer to finish its current step.' };
  if (phase !== 'profile_selected') return { status: 'escalated', reason_code: 'unknown_state', reason: 'Connection evidence is not a recognized state. Inspect the provider account.' };
  if (syncStatus !== 'succeeded') return { status: 'escalated', reason_code: 'import_not_proven', reason: 'A complete, current scoped review import is not recorded. Check the import before confirming the connection.' };
  return { status: 'escalated', reason_code: 'provider_identity_unavailable',
    reason: 'The local scoped import completed, but the provider source endpoint lists writable sources, not attached Google business identity. It supplies no authoritative Google Place ID or upstream import-completion evidence. Inspect the selected profile.' };
}

async function context(clientId: string, locationId: string, query: any = db) {
  const location = await query('active_locations').where({ id: locationId, client_id: clientId }).first();
  if (!location) return null;
  const client = await query('clients').where({ id: clientId }).first();
  let route = null, mappingError = false;
  try { route = await resolveProviderRoute(clientId, locationId, query); } catch { mappingError = true; }
  const source = await googleReviewSourceState(clientId, query);
  const integration = await query('integrations').where({ client_id: clientId, provider: 'embedmyreviews' }).first();
  const binding = digest([mappingIdentity(location), route, mappingError, source.conflict, source.disconnectedAt,
    client.business_name, client.emr_provisioning_status, client.subscription_status, integration?.status, integration?.api_key_encrypted]);
  return { location, client, route, source, binding, mappingError };
}

export async function currentGoogleOnboardingCheck(clientId: string, locationId: string, query: any = db) {
  const check = await query('google_onboarding_checks').where({ client_id: clientId, location_id: locationId }).first();
  if (!check) return null;
  const current = await context(clientId, locationId, query);
  return current?.binding === check.binding ? check : null;
}

export async function checkGoogleOnboarding(clientId: string, locationId: string, now = new Date()) {
  const initial = await context(clientId, locationId);
  if (!initial) return;
  const { route, client, source } = initial;
  let phase = source.conflict ? 'source_conflict' : initial.mappingError ? 'mapping_required'
    : !route && (client.emr_provisioning_status === 'creating' || client.emr_organization_id || client.emr_location_id) ? 'needs_attention' : 'not_started';
  let sourceCount: number | null = null, selectedAt: string | null = null;
  let providerFailed = false;
  if (route && !source.conflict) {
    try {
      if (!config.embedmyreviews.apiKey) throw new Error('Provider unavailable');
      const state = connectionState(await listConnectLinks(config.embedmyreviews.apiKey, Number(route.providerLocationId), 'google'), now.getTime());
      phase = state.phase; selectedAt = state.selectedAt;
      if (state.profileSelected) {
        // Keep this scoped diagnostic read. Its writable-source labels are NOT Google identity.
        sourceCount = (await listReviewSources(config.embedmyreviews.apiKey, Number(route.providerLocationId))).length;
      }
    } catch { providerFailed = true; phase = 'needs_attention'; }
  }
  await db.transaction(async trx => {
    await trx.raw("SELECT pg_advisory_xact_lock(hashtext('provider-location-mapping-v1'))");
    await trx('clients').where({ id: clientId }).forShare();
    await trx('active_locations').where({ client_id: clientId }).orderBy('id').forShare();
    await lockGoogleReviewSource(trx, clientId);
    const current = await context(clientId, locationId, trx);
    if (!current || current.binding !== initial.binding) return; // Late evidence cannot bless a changed identity.
    const sync = await reviewSyncView(clientId, route, initial.mappingError, trx);
    const importAfterSelection = selectedAt && sync.lastSuccessAt && new Date(sync.lastSuccessAt) >= new Date(selectedAt);
    let decision = providerFailed ? { status: 'escalated', reason_code: 'provider_read_unavailable', reason: 'Provider connection evidence could not be read. Inspect the account before asking the customer to reconnect.' }
      : googleCheckDecision(phase, phase === 'profile_selected' && !importAfterSelection ? 'before_selection' : sync.status, sourceCount);
    const evidence = { actor: GOOGLE_AGENT, selectedAt, writableSourceCount: sourceCount,
      localImportStatus: sync.status, localImportCompletedAt: sync.lastSuccessAt, localImportAfterSelection: Boolean(importAfterSelection),
      googleIdentity: 'unavailable', upstreamImportCompletion: 'unavailable', googleVerification: 'unknown' };
    const prior = await trx('google_onboarding_checks').where({ location_id: locationId }).forUpdate().first();
    const human = prior?.human_verification;
    // A human's inspected identity survives later successful snapshots of that
    // exact connection. New uncertainty still requires a new human inspection.
    if (prior?.status === 'manually_verified' && decision.reason_code === 'provider_identity_unavailable'
      && human?.binding === current.binding && human.selectedAt === selectedAt)
      decision = { status: 'manually_verified', reason_code: 'operator_verified', reason: 'An operator inspected and confirmed the Google identity and upstream import. This is human verification, not an automatic provider identity check.' };
    // A less informative subsequent read cannot resolve a prior safety escalation.
    if (prior?.status === 'escalated' && decision.status !== 'escalated')
      decision = { status: prior.status, reason_code: prior.reason_code, reason: prior.reason };
    const changed = !prior || prior.phase !== phase || prior.binding !== current.binding || prior.reason_code !== decision.reason_code;
    const row = { location_id: locationId, client_id: clientId, phase, ...decision, binding: current.binding,
      evidence: JSON.stringify(evidence), state_since: changed ? now : prior.state_since, checked_at: now };
    await trx('google_onboarding_checks').insert(row).onConflict('location_id').merge();
    if (changed) await trx('audit_logs').insert({ action: 'onboarding.google.checked', resource_type: 'location', resource_id: locationId,
      metadata: JSON.stringify({ actor: GOOGLE_AGENT, status: decision.status, reasonCode: decision.reason_code, binding: current.binding, evidence }) });
  });
}

/** Disabled by default until an operator explicitly enables the new automation. */
export async function enqueueGoogleOnboarding(clientId: string, locationId?: string | null) {
  if (process.env.ONBOARDING_AUTOMATION_ENABLED !== 'true') return;
  const { googleOnboardingQueue } = await import('../jobs/queue');
  await googleOnboardingQueue.add('check', { clientId, locationId: locationId ?? undefined }, {
    jobId: `google-onboarding-${clientId}-${locationId ?? 'all'}-${Math.floor(Date.now() / 60000)}`,
    attempts: 3, backoff: { type: 'exponential', delay: 5000 }, removeOnComplete: 100, removeOnFail: 100,
  });
}
