import { Request, Response, NextFunction } from 'express';
import { z } from 'zod';
import { db } from '../db/connection';
import { checkGoogleOnboarding, currentGoogleOnboardingCheck, googleConfirmationSnapshot } from '../services/google_onboarding';
import { resolveProviderRoute, withProviderRoute } from '../services/provider_routing';
import { lockGoogleReviewSource, requireEmrGoogleSource } from '../services/google_review_source';
import { reviewSyncView } from '../services/review_sync_view';
import { ok, err } from '../utils/response';

const schema = z.object({ snapshot: z.string().regex(/^[a-f0-9]{64}$/),
  googlePlaceId: z.string().min(5).max(255), note: z.string().trim().min(10).max(2000),
  identityConfirmed: z.literal(true), ownershipConfirmed: z.literal(true), upstreamImportCompleted: z.literal(true),
}).strict();

/** Only an authenticated platform operator can attest unavailable Google evidence. */
export async function confirmGoogleOnboarding(req: Request, res: Response, next: NextFunction) {
  try {
    const locationId = z.string().uuid().parse(req.params.locationId), input = schema.parse(req.body);
    const location = await db('active_locations').where({ id: locationId }).first();
    if (!location) { err(res, 'Location not found.', 404); return; }
    await checkGoogleOnboarding(location.client_id, locationId);
    const current = await currentGoogleOnboardingCheck(location.client_id, locationId);
    const route = await resolveProviderRoute(location.client_id, locationId);
    if (!current || !route) { err(res, 'Inspect the current connection and provider mapping before confirming.', 409); return; }
    const result = await withProviderRoute(route, async trx => {
      await lockGoogleReviewSource(trx, location.client_id);
      await requireEmrGoogleSource(location.client_id, trx);
      const check = await trx('google_onboarding_checks').where({ location_id: locationId }).forUpdate().first();
      const freshCheck = await currentGoogleOnboardingCheck(location.client_id, locationId, trx);
      const savedLocation = await trx('active_locations').where({ id: locationId }).first();
      const sync = await trx('review_sync_state').where({ client_id: location.client_id, provider_location_id: route.providerLocationId }).forShare().first();
      const view = await reviewSyncView(location.client_id, route, false, trx);
      if (!check || !freshCheck || check.binding !== current.binding || !sync || googleConfirmationSnapshot(check, sync) !== input.snapshot)
        return { error: 'The business, connection or import changed. Refresh and inspect the latest evidence.' };
      if (check.phase !== 'profile_selected' || !['provider_identity_unavailable', 'operator_verified'].includes(check.reason_code)
        || !check.evidence?.selectedAt || view.status !== 'succeeded' || !view.lastSuccessAt
        || new Date(view.lastSuccessAt) < new Date(check.evidence.selectedAt))
        return { error: 'Resolve the current connection, mapping or import issue before confirming Google identity.' };
      if (!savedLocation.google_place_id || savedLocation.google_place_id !== input.googlePlaceId)
        return { error: 'The inspected Google Place ID must exactly match the saved business.' };
      if (check.status === 'manually_verified' && check.human_verification?.snapshot === input.snapshot) return { success: true };
      const evidence = { actor: 'operator', actorId: req.userId, confirmedAt: new Date().toISOString(),
        binding: check.binding, selectedAt: check.evidence.selectedAt, inspectedGeneration: sync.generation,
        snapshot: input.snapshot, googlePlaceId: input.googlePlaceId, note: input.note,
        identityConfirmed: true, ownershipConfirmed: true, upstreamImportCompleted: true };
      await trx('google_onboarding_checks').where({ location_id: locationId }).update({ status: 'manually_verified', reason_code: 'operator_verified',
        reason: 'An operator inspected and confirmed the Google identity and upstream import. This is human verification, not an automatic provider identity check.',
        human_verification: JSON.stringify(evidence) });
      await trx('audit_logs').insert({ user_id: req.userId, action: 'onboarding.google.manually_confirmed', resource_type: 'location', resource_id: locationId,
        metadata: JSON.stringify(evidence) });
      return { success: true };
    });
    if (result.error) { err(res, result.error, 409); return; }
    ok(res, { status: 'manually_verified', actor: 'operator' });
  } catch (e) { next(e); }
}
