import type { Knex } from 'knex';
import type { EMRReview } from './embedmyreviews.service';
import type { ProviderRoute } from './provider_routing';

/** Exact imported content only; unknown identity fields are never evidence of a match. */
export function exactReviewIdentity(platform: unknown, author: unknown, rating: unknown, body: unknown, date: unknown): string | null {
  if (typeof platform !== 'string' || !platform || typeof author !== 'string' || !author ||
      typeof rating !== 'number' || !Number.isInteger(rating) || rating < 1 || rating > 5 ||
      typeof body !== 'string' || !(typeof date === 'string' || date instanceof Date)) return null;
  const time = new Date(date).getTime();
  return Number.isFinite(time) ? JSON.stringify([platform, author, rating, body, time]) : null;
}

/**
 * Call only inside withProviderRoute, after source/generation checks, with the entire
 * successful fetchAllReviews result. A page or webhook cannot prove an old ID absent.
 * This rebinds identities; it never merges or deletes already stored reviews.
 */
export async function reconcileEmrReviewIds(trx: Knex.Transaction, route: ProviderRoute, completeSnapshot: EMRReview[]): Promise<number> {
  const externalKey = (platform: string, id: string) => JSON.stringify([platform, id]);
  const snapshotIds = new Set(completeSnapshot.map(r => externalKey(r.platform, r.id)));
  if (snapshotIds.size !== completeSnapshot.length) throw new Error('Cannot reconcile a snapshot with repeated provider identities.');
  const saved = await trx('reviews').where({ client_id: route.clientId }).orderBy('id').forUpdate();
  const savedIds = new Set(saved.map(r => externalKey(r.platform, r.external_review_id)));
  const incomingByContent = new Map<string, EMRReview[]>();
  const savedByContent = new Map<string, typeof saved>();
  for (const review of completeSnapshot) {
    const key = exactReviewIdentity(review.platform, review.author, review.rating, review.body, review.date);
    if (key) incomingByContent.set(key, [...(incomingByContent.get(key) ?? []), review]);
  }
  for (const review of saved) {
    // Old rows without provenance require an operator inspection, not inference.
    if (review.source !== 'emr' || review.location_id !== route.localLocationId ||
        !review.location_id || review.emr_provider_location_id !== route.providerLocationId) continue;
    const key = exactReviewIdentity(review.platform, review.author_name, review.rating, review.body, review.review_date);
    if (key) savedByContent.set(key, [...(savedByContent.get(key) ?? []), review]);
  }
  let rebound = 0;
  for (const [key, incoming] of incomingByContent) {
    const previous = savedByContent.get(key);
    if (incoming.length !== 1 || previous?.length !== 1) continue;
    const current = incoming[0], old = previous[0];
    if (snapshotIds.has(externalKey(old.platform, old.external_review_id)) || savedIds.has(externalKey(current.platform, current.id))) continue;
    const response = await trx('review_responses').where({ review_id: old.id }).forUpdate().first();
    if (response && ['publishing', 'uncertain'].includes(response.status)) {
      // Abort the snapshot so the normal insert cannot create a duplicate instead.
      throw new Error('Provider review identity changed during unresolved reply publication. Support must reconcile publication before importing.');
    }
    await trx('reviews').where({ id: old.id }).update({ external_review_id: current.id });
    await trx('audit_logs').insert({ action: 'review.provider_id_rebound', resource_type: 'review', resource_id: old.id,
      metadata: JSON.stringify({ clientId: route.clientId, route, oldExternalId: old.external_review_id, newExternalId: current.id }),
    });
    rebound++;
  }
  return rebound;
}
