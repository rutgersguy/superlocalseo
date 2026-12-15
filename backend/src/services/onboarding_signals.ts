import { db } from '../db/connection';
import { setupView, mappedCampaignClient } from './campaign_verification';
import { resolveProviderRoute } from './provider_routing';
import { reviewSyncView } from './review_sync_view';
import { currentGoogleOnboardingCheck } from './google_onboarding';

export interface OnboardingSignal {
  step: string; state: string; audience: 'customer' | 'operator';
  kind: 'reminder' | 'status'; since: Date; action: string;
}

/** Never infer a customer task from a generic error, blocked note, or missing provider field. */
export async function loadOnboardingSignals(clientId: string, locationId: string, now = new Date()): Promise<OnboardingSignal[]> {
  const location = await db('active_locations').where({ id: locationId, client_id: clientId }).first();
  const client = await db('clients').where({ id: clientId }).first();
  if (!location || !client || ['canceled', 'unpaid', 'incomplete_expired', 'past_due'].includes(client.subscription_status)) return [];
  const signals: OnboardingSignal[] = [];
  const add = (step: string, state: string, audience: 'customer' | 'operator', since: any, action: string, kind: 'reminder' | 'status' = 'reminder') => {
    const date = new Date(since);
    if (Number.isFinite(date.getTime()) && date <= now) signals.push({ step, state, audience, since: date, action, kind });
  };
  const check = await currentGoogleOnboardingCheck(clientId, locationId);
  let route = null;
  try { route = await resolveProviderRoute(clientId, locationId); } catch { /* Operator owns mapping ambiguity. */ }
  const sync = await reviewSyncView(clientId, route);
  const fresh = check && now.getTime() - new Date(check.checked_at).getTime() < 2 * 3600000;
  if (fresh && check.status === 'waiting_customer' && sync.status !== 'source_conflict'
    && ['not_started', 'awaiting_authorization', 'select_business', 'expired', 'revoked'].includes(check.phase))
    add('google_connection', `${check.phase}-${check.binding}`, 'customer', check.state_since, check.phase);
  if (check?.status === 'escalated') add('google_operator', check.reason_code, 'operator', check.state_since, 'google_operator');

  const setup = await db('campaign_setup_requests').where({ location_id: locationId, client_id: clientId }).first();
  const connected = fresh && check.phase === 'profile_selected' && sync.status === 'succeeded' && check.evidence.localImportAfterSelection === true;
  if (!setup && connected) add('review_setup', 'not_requested', 'customer', check.evidence.selectedAt ?? check.state_since, 'request_reviews');
  if (setup) {
    const [locations, campaigns, mappings] = await Promise.all([
      db('active_locations').where({ client_id: clientId }), db('emr_campaigns').where({ client_id: clientId }),
      db('provider_location_mappings').where({ client_id: clientId }),
    ]);
    const view = setupView(setup, location, mappedCampaignClient(client, location, mappings), campaigns, locations.length);
    if (view.status === 'verified' && connected) add('review_ready', setup.id, 'customer', view.verifiedAt, 'review_ready', 'status');
    else if (setup.status === 'blocked' && ['sender', 'reply_to', 'google_verification'].includes(setup.customer_action))
      add('review_setup', `blocked-${setup.customer_action}`, 'customer', setup.updated_at, setup.customer_action);
    else if (view.status !== 'verified') add('review_operator', view.status, 'operator', setup.updated_at, 'review_operator');
  }
  // Companion listings migration/module may be released independently. The helper
  // rechecks payment eligibility and the current confirmation hash before any send.
  if (await db.schema.hasTable('citation_listing_automation')) {
    const modulePath = './listing_confirmation.service';
    const listings = await import(modulePath) as { getListingDetailsReminder(locationId: string, clientId: string): Promise<{ waitingCustomer: boolean; since: Date | null }> };
    const reminder = await listings.getListingDetailsReminder(locationId, clientId);
    if (reminder.waitingCustomer && reminder.since) add('listing_details', 'details_required', 'customer', reminder.since, 'listing_details');
    const automation = await db('citation_listing_automation').where({ location_id: locationId, client_id: clientId }).first();
    if (automation?.status === 'needs_review') add('listing_operator', automation.reason_code ?? 'needs_review', 'operator', automation.state_since, 'listing_operator');
  }
  const order = await db('citation_orders').where({ location_id: locationId, client_id: clientId, status: 'submitted' }).first();
  if (order) add('listings_submitted', order.campaign_id, 'customer', order.updated_at, 'listings_submitted', 'status');
  // No documented directory owner-verification signal is available. Never turn
  // generic pending submissions into a fabricated owner task.
  return signals;
}
