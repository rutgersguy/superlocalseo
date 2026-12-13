import type { Knex } from 'knex';
import { db } from '../db/connection';
import { ProviderRoute } from './provider_routing';
import { googleReviewSourceState, importAfterGoogleSourceChange } from './google_review_source';

/** A successful historical snapshot is evidence only for its exact current route and source. */
export async function reviewSyncView(clientId: string, route: ProviderRoute | null, mappingRequired = false, query: Knex | Knex.Transaction = db) {
  if (!route) return { status: mappingRequired ? 'mapping_required' : 'not_connected', lastSuccessAt: null, sourceCount: null, storedCount: null };
  const saved = await query('review_sync_state').where({ client_id: clientId, provider_location_id: route.providerLocationId }).first();
  const same = saved && Object.keys(route).every(k => saved.route?.[k] === route[k as keyof ProviderRoute]);
  const source = await googleReviewSourceState(clientId, query);
  const currentSuccess = same && !source.conflict && importAfterGoogleSourceChange(saved.last_success_at, source);
  // Build the fragment with db; the query may be a connection-bound adapter used by admin recovery.
  const stored = await query('reviews').where({ client_id: clientId, source: 'emr', emr_provider_location_id: route.providerLocationId }).select(db.raw("count(*) as n, count(*) filter (where source_status = 'removed') as removed, count(*) filter (where source_status is null) as unknown")).first();
  const integration = await query('integrations').where({ client_id: clientId, provider: 'embedmyreviews' }).first();
  let status = same ? saved.status : 'not_checked';
  if (integration?.status !== 'connected' || !integration.api_key_encrypted) status = 'not_connected';
  else if (source.conflict) status = 'source_conflict';
  else if (status === 'succeeded' && !currentSuccess) status = 'not_checked';
  else if (status === 'running' && Date.now() - new Date(saved.started_at).getTime() > 15 * 60000) status = 'stalled';
  else if (status === 'succeeded' && Date.now() - new Date(saved.last_success_at).getTime() > 24 * 3600000) status = 'stale';
  return { status, lastSuccessAt: currentSuccess ? saved.last_success_at : null,
    sourceCount: currentSuccess ? saved.last_source_count : null, storedCount: Number(stored?.n ?? 0), removedCount: Number(stored?.removed ?? 0), unknownPresenceCount: Number(stored?.unknown ?? 0) };
}
