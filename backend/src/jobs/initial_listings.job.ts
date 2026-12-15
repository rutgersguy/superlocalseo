import type { Job } from 'bullmq';
import { db } from '../db/connection';
import { createCbCampaign, findOrProvisionBlLocation, getCbCampaign, getCbCampaignLookup, getExactBlBusinessCategory } from '../services/brightlocal.service';
import { submitInitialListings, verifyListingPayment } from '../services/citation_submission.service';
import { confirmationIsCurrent, listingDetailsHash, listingDetailsSnapshot } from '../services/listing_confirmation.service';
import { assessListingEvidence, decideListingDirectories, LISTING_AGENT_MODEL, validateListingDecision } from '../services/listing_decision.service';

const ACTOR = 'agent:initial-listings-v1';
function liveSubmission(order: { status: string; updated_at: string | Date } | undefined): boolean {
  return order?.status === 'submitting' && Date.now() - new Date(order.updated_at).getTime() < 10 * 60_000;
}
async function transition(clientId: string, locationId: string, status: string, reason: string, evidence: Record<string, unknown> = {}, ownsPreparation = false) {
  return db.transaction(async trx => {
    const prior = await trx('citation_listing_automation').where({ location_id: locationId }).forUpdate().first();
    if (prior.status === 'preparing' && !ownsPreparation) return false;
    if (prior.status === 'submitted' && status !== 'submitted') return false;
    if (prior.status === 'needs_review' && status !== 'submitted') return false;
    const changed = prior.status !== status || prior.reason_code !== reason;
    await trx('citation_listing_automation').where({ location_id: locationId }).update({ status, reason_code: reason,
      evidence: JSON.stringify(evidence), updated_at: new Date(), ...(changed ? { state_since: new Date() } : {}) });
    if (changed) await trx('citation_listing_events').insert({ location_id: locationId, client_id: clientId, actor: ACTOR, event: status, evidence: JSON.stringify({ reason, ...evidence }) });
    return true;
  });
}

async function processLocation(clientId: string, locationId: string): Promise<void> {
  await db('citation_listing_automation').insert({ location_id: locationId, client_id: clientId }).onConflict('location_id').ignore();
  let state = await db('citation_listing_automation').where({ location_id: locationId, client_id: clientId }).first();
  const order = await db('citation_orders').where({ location_id: locationId }).first();
  if (liveSubmission(order)) return; // Another delivery owns the durable reservation.
  if (order) { await transition(clientId, locationId, order.status === 'submitted' ? 'submitted' : 'needs_review', order.status === 'submitted' ? 'provider_accepted' : 'reserved_order_requires_reconciliation'); return; }
  if (state.status === 'needs_review' || state.status === 'submitted') return;
  if (state.status === 'preparing') {
    if (Date.now() - new Date(state.state_since).getTime() > 10 * 60_000) await transition(clientId, locationId, 'needs_review', 'interrupted_campaign_preparation', {}, true);
    return;
  }
  if (await db('citation_submissions').where({ location_id: locationId }).first()) { await transition(clientId, locationId, 'needs_review', 'older_submission_history'); return; }
  const client = await db('clients').where({ id: clientId }).first();
  let location = await db('active_locations as locations').where({ id: locationId, client_id: clientId }).first();
  if (!location) return;
  try {
    const payment = await verifyListingPayment(client);
    if (!state.paid_verified_at) await db('citation_listing_automation').where({ location_id: locationId }).update({ paid_verified_at: new Date(), paid_invoice_id: payment.invoice.id });
  } catch {
    await transition(clientId, locationId, 'waiting_payment', 'nonzero_pro_payment_required'); return;
  }
  const confirmation = await db('citation_listing_confirmations').where({ location_id: locationId, client_id: clientId }).first();
  if (!confirmationIsCurrent(confirmation, location, client)) { await transition(clientId, locationId, 'details_required', 'owner_confirmation_required'); return; }
  const detailsHash = listingDetailsHash(listingDetailsSnapshot(location, client));
  if (!location.address) { await transition(clientId, locationId, 'needs_review', 'service_area_without_address'); return; }
  if (!location.phone || !location.website || !location.city || !location.state || !location.zip || !client.industry) { await transition(clientId, locationId, 'needs_review', 'incomplete_business_details'); return; }
  // Payment/provider I/O may have allowed another delivery to finish preparing.
  // Refresh its durable claim before using the earlier location snapshot.
  state = await db('citation_listing_automation').where({ location_id: locationId }).first();
  if (['preparing', 'needs_review', 'submitted'].includes(state.status)) return;
  location = await db('active_locations as locations').where({ id: locationId, client_id: clientId }).first();
  if (!location || !confirmationIsCurrent(confirmation, location, client)) { await transition(clientId, locationId, 'details_required', 'owner_confirmation_required'); return; }
  if (!state.campaign_id) {
    if (location.brightlocal_location_id) { await transition(clientId, locationId, 'needs_review', 'existing_provider_details_require_review'); return; }
    // Durable claim precedes all provider creation. A crash is review work,
    // never a reason to create another potentially existing campaign.
    const claimed = await db('citation_listing_automation').where({ location_id: locationId }).whereIn('status', ['waiting_payment', 'details_required'])
      .update({ status: 'preparing', reason_code: 'creating_campaign', campaign_details_hash: detailsHash, state_since: new Date(), updated_at: new Date() });
    if (!claimed) return;
    try {
      const categoryId = await getExactBlBusinessCategory(client.industry);
      if (!categoryId) { await transition(clientId, locationId, 'needs_review', 'provider_industry_mapping_required', {}, true); return; }
      const providerId = await findOrProvisionBlLocation(location, true, categoryId);
      await db('active_locations as locations').where({ id: locationId, client_id: clientId }).update({ brightlocal_location_id: providerId });
      const campaignId = await createCbCampaign(providerId, { enabled: false });
      await db('citation_listing_automation').where({ location_id: locationId }).update({ campaign_id: campaignId });
      await transition(clientId, locationId, 'lookup_pending', 'waiting_for_provider_lookup', {}, true);
      return; // Lookup is asynchronous; the next hourly run reads its real state.
    } catch { await transition(clientId, locationId, 'needs_review', 'campaign_preparation_uncertain', {}, true); return; }
  }
  state = await db('citation_listing_automation').where({ location_id: locationId }).first();
  if (state.campaign_details_hash !== detailsHash) { await transition(clientId, locationId, 'needs_review', 'provider_details_changed'); return; }
  if (state.status === 'awaiting_submission' && process.env.LISTING_PAID_SUBMISSIONS_ENABLED !== 'true') return;
  try {
    const campaign = await getCbCampaign(state.campaign_id);
    if (Number(campaign.locationId) !== Number(location.brightlocal_location_id)) { await transition(clientId, locationId, 'needs_review', 'campaign_location_mismatch'); return; }
    // Only a documented unsent draft is safe. Unknown and historical campaign
    // states must never be interpreted as a fresh allocation.
    if (!campaign.safeUnpaidDraft) { await transition(clientId, locationId, 'needs_review', 'provider_campaign_history_or_unknown_state'); return; }
    const lookup = await getCbCampaignLookup(state.campaign_id);
    if (lookup.lookupStatus !== 'complete') { await transition(clientId, locationId, 'lookup_pending', 'waiting_for_provider_lookup'); return; }
    const scans = await db('citation_snapshots').distinctOn('directory').where({ location_id: locationId })
      .orderBy('directory').orderBy('pulled_at', 'desc').orderBy('id', 'desc');
    const currentScans = scans.filter(scan => scan.details_hash === detailsHash);
    const evidence = assessListingEvidence(lookup, currentScans, client.industry);
    if (evidence.issues.length || !evidence.candidates.length) { await transition(clientId, locationId, 'needs_review', 'directory_evidence_requires_review', { ...evidence }); return; }
    let decision;
    try { decision = await decideListingDirectories(evidence); }
    catch { await transition(clientId, locationId, 'needs_review', 'agent_unavailable_or_invalid_response', { ...evidence }); return; }
    const audit = { ...evidence, decision, model: LISTING_AGENT_MODEL, detailsHash };
    if (!validateListingDecision(decision, evidence)) { await transition(clientId, locationId, 'needs_review', 'agent_requires_review', audit); return; }
    if (process.env.LISTING_PAID_SUBMISSIONS_ENABLED !== 'true') { await transition(clientId, locationId, 'awaiting_submission', 'paid_submission_disabled', audit); return; }
    if (!await transition(clientId, locationId, 'lookup_pending', 'agent_approved_corrections', audit)) return;
    await submitInitialListings(clientId, locationId, state.campaign_id, { packageId: decision.domains.length <= 10 ? 'cb10' : 'cb15', citations: decision.domains, publishers: [], detailsConfirmed: true }, detailsHash);
    await transition(clientId, locationId, 'submitted', 'provider_accepted', audit);
  } catch {
    // No raw provider errors, customer data or model output enter logs. Any
    // failure is an operator task; paid reservations remain untouched.
    const settledOrder = await db('citation_orders').where({ location_id: locationId }).first();
    if (liveSubmission(settledOrder)) return;
    await transition(clientId, locationId, settledOrder?.status === 'submitted' ? 'submitted' : 'needs_review', settledOrder?.status === 'submitted' ? 'provider_accepted' : 'decision_or_submission_requires_review');
  }
}

export async function processInitialListingAutomation(job: Job<{ clientId?: string; locationId?: string }>): Promise<void> {
  if (job.data?.locationId && !job.data?.clientId) throw new Error('A location submission requires clientId');
  const locations = await db('active_locations as locations').join('clients', 'clients.id', 'locations.client_id')
    .where('clients.product_line', 'pro').where('clients.subscription_status', 'active')
    .modify(query => { if (job.data?.clientId) query.where('clients.id', job.data.clientId); if (job.data?.locationId) query.where('locations.id', job.data.locationId); })
    .select('locations.id', 'locations.client_id');
  for (const location of locations) await processLocation(location.client_id, location.id);
}
