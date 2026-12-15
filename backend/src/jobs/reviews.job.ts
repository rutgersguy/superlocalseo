import { reviewSourcePresenceUpdate } from '../services/review_source_presence';
import { startReviewSync, currentReviewSync, completeReviewSync, failReviewSync, reviewNotificationCovered } from '../services/review_sync_state';
import { providerRoutes, withProviderRoute } from '../services/provider_routing';
import { Job } from 'bullmq';
import { db } from '../db/connection';
import { decrypt } from '../utils/crypto';
import { fetchAllReviews, fetchCampaigns } from '../services/embedmyreviews.service';
import { syncGBPReviews, GBPAuthError } from '../services/gbp.service';
import { syncFacebookReviews } from '../services/facebook.service';
import { logger } from '../utils/logger';
import { lockGoogleReviewSource, requireEmrGoogleSource } from '../services/google_review_source';
import { reconcileEmrReviewIds } from '../services/review_identity_recovery';
import { mappingIdentity } from '../services/provider_mapping.service';

/** Marker: campaign sync deliberately skipped (not an error worth alarming about). */
class SkipCampaigns extends Error {}

export async function processReviews(_job: Job): Promise<void> {
  const adminRecovery = _job.name === 'admin-readiness-import';
  if (adminRecovery && (!_job.data?.clientId || !_job.data?.locationId || !_job.data?.expectedProviderRoute || !_job.data?.expectedLocationIdentity || !_job.data?.emrOnly)) {
    throw new Error('Scoped recovery route evidence is required.');
  }
  const integrations = await db('integrations')
    .join('clients', 'clients.id', 'integrations.client_id')
    .where({ 'integrations.provider': 'embedmyreviews', 'integrations.status': 'connected' })
    .whereNotNull('integrations.api_key_encrypted')
    .modify(q => { if (_job.data?.clientId) q.where('integrations.client_id', _job.data.clientId); })
    .select(
      'integrations.id',
      'integrations.client_id',
      'integrations.api_key_encrypted',
      'clients.emr_location_id',
      'clients.emr_organization_id',
    );
  if (adminRecovery && integrations.length !== 1) throw new Error('Recovery integration is no longer available.');

  for (const integration of integrations) {
    try {
      const apiKey = decrypt(integration.api_key_encrypted as string);

      const routes = await providerRoutes(integration.client_id, _job.data?.locationId);
      if (!routes.length) throw new Error('Provider mapping is required before importing reviews.');
      if (adminRecovery) {
        if (routes.length !== 1 || JSON.stringify(routes[0]) !== JSON.stringify(_job.data.expectedProviderRoute)) throw new Error('Recovery provider route changed; refresh readiness.');
        await withProviderRoute(routes[0], async trx => {
          const location = await trx('active_locations').where({ id: _job.data.locationId, client_id: integration.client_id }).first();
          if (!location || mappingIdentity(location) !== _job.data.expectedLocationIdentity) throw new Error('Recovery location identity changed; refresh readiness.');
          await requireEmrGoogleSource(integration.client_id, trx);
        });
      }
      let routeFailed = false;
      let superseded = false;
      let attemptedImport = false;
      let reviewCount = 0;
      let lastReviewSyncAt: Date | null = null;
      const syncedOrganizations = new Set<string>();
      for (const route of routes) {
      let attempt: Awaited<ReturnType<typeof startReviewSync>> | undefined;
      try {
      if (_job.name === 'provider-webhook-import' && await reviewNotificationCovered(route, _job.timestamp)) {
        logger.info('Review webhook already covered by successful import', { clientId: integration.client_id, locationId: route.localLocationId, jobId: _job.id });
        continue;
      }
      attemptedImport = true;
      attempt = await startReviewSync(route);
      if (route.mode === 'explicit') await requireEmrGoogleSource(integration.client_id);
      const reviews = await fetchAllReviews(apiKey, route.providerLocationId, route.organizationId);
      let now = new Date();

      const committed = await withProviderRoute(route, async trx => {
      if (adminRecovery) {
        const location = await trx('active_locations').where({ id: _job.data.locationId, client_id: integration.client_id }).first();
        if (!location || mappingIdentity(location) !== _job.data.expectedLocationIdentity) throw new Error('Recovery location identity changed during import.');
      }
      if (!await currentReviewSync(trx, route, attempt!.generation)) return false;
      await lockGoogleReviewSource(trx, integration.client_id);
      // Never call a skipped Google snapshot successful. Preserve legacy imports
      // containing only other platforms, and recheck the source after the fetch.
      if (adminRecovery || route.mode === 'explicit' || reviews.some(review => (review.platform ?? '').toLowerCase() === 'google')) {
        await requireEmrGoogleSource(integration.client_id, trx);
      }
      now = new Date();
      await reconcileEmrReviewIds(trx, route, reviews);
      for (const review of reviews) {
        const previous = await trx('reviews').where({ client_id: integration.client_id, platform: review.platform, external_review_id: review.id }).first();
        if (previous?.emr_provider_location_id && previous.emr_provider_location_id !== route.providerLocationId) throw new Error('Review provider location conflict; import requires reconciliation.');
        // A reply approved/reconciled while this fetch was in flight is newer than this snapshot.
        const response = previous ? await trx('review_responses').where({review_id:previous.id}).first() : null;
        const keepReply = response && new Date(response.updated_at) >= attempt!.startedAt;
        const presenceFields = previous?.source_presence_observed_at && new Date(previous.source_presence_observed_at) >= attempt!.startedAt ? {} : reviewSourcePresenceUpdate(review);
        const replyFields = keepReply ? {} : {replied:review.replied,reply_date:review.replyDate ? new Date(review.replyDate) : null,emr_reply_text:review.replyText};
        await trx('reviews')
          .insert({
            client_id: integration.client_id,
            location_id: route.localLocationId,
            emr_provider_location_id: route.providerLocationId,
            source: 'emr',
            platform: review.platform,
            external_review_id: review.id,
            author_name: review.author,
            rating: review.rating,
            body: review.body,
            sentiment: null,
            status: 'new',
            review_date: new Date(review.date),
            ingested_at: now,
            platform_url: review.url,
            replied: review.replied,
            reply_date: review.replyDate ? new Date(review.replyDate) : null,
            emr_reply_text: review.replyText,
            hidden: review.hidden,
            avatar_url: review.avatarUrl,
            verified: review.verified,
            ...presenceFields,
          })
          .onConflict(['client_id', 'platform', 'external_review_id'])
          .merge({
            location_id: route.localLocationId, emr_provider_location_id: route.providerLocationId,
            author_name: review.author,
            rating: review.rating,
            body: review.body,
            platform_url: review.url,
            review_date: new Date(review.date),
            ...replyFields,
            hidden: review.hidden,
            avatar_url: review.avatarUrl,
            verified: review.verified,
            ...presenceFields,
            ingested_at: now,
          });
      }

      if (route.mode === 'explicit') await trx('provider_location_mappings').where({ location_id: route.localLocationId, revision: route.revision }).update({ last_review_sync_at: now, review_sync_error: null });
      await completeReviewSync(trx, route, attempt!.generation, reviews.length);
      return true;
      });
      if (!committed) { superseded = true; continue; }
      // The hourly sweep recovers a missed enqueue after a process/Redis failure.
      const { enqueueGoogleOnboarding } = await import('../services/google_onboarding');
      await enqueueGoogleOnboarding(integration.client_id, route.localLocationId).catch(() => undefined);
      reviewCount += reviews.length;
      lastReviewSyncAt = now;
      const emrOrgId = Number(route.organizationId);
      try {
        if (_job.data?.skipCampaigns) throw new SkipCampaigns();
        if (syncedOrganizations.has(route.organizationId)) throw new SkipCampaigns();
        const campaigns = await fetchCampaigns(apiKey, emrOrgId);
        await withProviderRoute(route, async trx => {
        for (const c of campaigns) {
          await trx('emr_campaigns')
            .insert({
              client_id: integration.client_id,
              emr_campaign_id: c.id, emr_organization_id: route.organizationId,
              name: c.name,
              statistics_checked: true,
              invited: c.invited,
              opened: c.opened,
              clicked: c.clicked,
              reviewed: c.reviewed,
              private_feedback: c.privateFeedback,
              unsubscribed: c.unsubscribed,
              metrics_pulled_at: now,
            })
            .onConflict(['client_id', 'emr_campaign_id'])
            .merge({
              emr_organization_id: route.organizationId, name: c.name,
              statistics_checked: true,
              invited: c.invited,
              opened: c.opened,
              clicked: c.clicked,
              reviewed: c.reviewed,
              private_feedback: c.privateFeedback,
              unsubscribed: c.unsubscribed,
              metrics_pulled_at: now,
              updated_at: now,
            });
        }
        });
        syncedOrganizations.add(route.organizationId);
      } catch (campaignErr) {
        // A deliberate skip already logged its reason; don't double-log it as a failure.
        if (!(campaignErr instanceof SkipCampaigns)) {
          logger.warn('Failed to sync EMR campaigns', {
            clientId: integration.client_id,
            error: (campaignErr as Error).message,
          });
        }
      }

      } catch (error) {
        routeFailed = true;
        const failedCurrent = attempt ? await failReviewSync(route, attempt.generation).catch(() => 0) : 0;
        if (attempt && !failedCurrent) superseded = true;
        if (failedCurrent && route.mode === 'explicit') await db('provider_location_mappings').where({ location_id: route.localLocationId, revision: route.revision }).update({ review_sync_error: 'This location import failed. Existing reviews are retained; contact support or retry.' }).catch(() => undefined);
        logger.warn('Location review import failed; existing data retained', { clientId: integration.client_id, locationId: route.localLocationId });
      }
      }
      // Covered notifications do not constitute another successful provider read.
      if (!attemptedImport && !routeFailed) continue;
      // Private feedback is now received via EMR webhook (POST /webhooks/emr)

      if (!superseded) await db('integrations').where({ id: integration.id }).update(routeFailed ? {error_message:'One or more review locations could not be imported. Existing reviews are retained.'} : { last_pull_at: lastReviewSyncAt, error_message: null });

      const summary = { clientId: integration.client_id, reviewCount };
      if (routeFailed) logger.warn('Review import incomplete; existing data retained', summary);
      else logger.info(superseded ? 'Review import superseded by a newer attempt' : 'Reviews pulled successfully', summary);
      if (adminRecovery && (routeFailed || superseded)) throw new Error('Scoped recovery import did not complete.');
    } catch (e) {
      logger.error('Failed to pull reviews for client', {
        clientId: integration.client_id,
        error: (e as Error).message,
      });

      await db('integrations')
        .where({ id: integration.id })
        .update({ error_message: 'Review import failed. Existing reviews are retained; check the connection and location mapping.' })
        .catch(() => undefined);
      if (adminRecovery) throw new Error('Scoped recovery import failed. Check readiness and the current mapping.');
    }
  }

  if (_job.data?.emrOnly) return;

  // --- GBP sync (our own Google OAuth) — ON by default since 2026-08 ---
  //
  // This was off because our Google Cloud project's GBP API quota was pending
  // (quota_limit_value: 0), which made syncGBPReviews return nothing for every
  // client while flipping integrations to 'disconnected' on auth errors — churn
  // for a path that could not produce data.
  //
  // Google granted the quota, the direct OAuth flow is live in Settings →
  // Integrations, and a client has connected through it with a stored refresh
  // token. So the condition the flag existed for no longer holds, and leaving it
  // off means a working Google connection sits unused.
  //
  // Now opt-OUT rather than opt-in: set GBP_SYNC_ENABLED=false to kill it if the
  // direct path starts misbehaving. Note the disconnect-on-auth-error behaviour
  // below is now CORRECT rather than harmful — a dead token genuinely does need
  // a reconnect, and the UI reports live status rather than a stored flag.
  //
  // Google review IDs differ by provider. Source conflicts require explicit
  // reconciliation; neither importer may replace the other's saved rows.
  const gbpSyncEnabled = process.env.GBP_SYNC_ENABLED !== 'false';
  if (!gbpSyncEnabled) {
    logger.info('GBP sync skipped — explicitly disabled via GBP_SYNC_ENABLED=false');
  }

  const gbpIntegrations = gbpSyncEnabled
    ? await db('integrations')
        .where({ provider: 'google', status: 'connected' })
        .whereNotNull('oauth_access_token')
        .modify(q => { if (_job.data?.clientId) q.where('client_id', _job.data.clientId); })
        .select('client_id', 'oauth_access_token', 'oauth_refresh_token', 'oauth_expires_at')
    : [];

  for (const intg of gbpIntegrations) {
    try {
      await syncGBPReviews(
        intg.client_id as string,
        intg.oauth_access_token as string,
        (intg.oauth_refresh_token as string | null) ?? null,
        intg.oauth_expires_at ? new Date(intg.oauth_expires_at as string) : null,
      );
    } catch (e) {
      if (e instanceof GBPAuthError) {
        // The service conditionally records the failure against the token it
        // actually used, including a token refreshed during this attempt.
        logger.error('GBP authorization failed', {
          clientId: intg.client_id,
          httpStatus: e.httpStatus,
          error: e.message,
        });
      } else {
        // Not an auth failure — keep the integration connected and retry next
        // cycle. This covers transient network/5xx AND the 403 you get when the
        // legacy My Business API is not enabled on the Cloud project, which is
        // emphatically not something the customer can fix by reconnecting.
        //
        // Truncated: Google returns multi-kilobyte HTML error pages, and the
        // whole thing was being written into a varchar column.
        logger.error('GBP review sync failed', { clientId: intg.client_id, error: (e as Error).message });
      }
    }
  }

  // Facebook sync
  const fbIntegrations = await db('integrations')
    .where({ provider: 'facebook', status: 'connected' })
    .whereNotNull('oauth_access_token')
    .whereNotNull('external_account_id')
    .modify(q => { if (_job.data?.clientId) q.where('client_id', _job.data.clientId); })
    .select('client_id', 'oauth_access_token', 'external_account_id');

  for (const intg of fbIntegrations) {
    try {
      await syncFacebookReviews(
        intg.client_id as string,
        intg.external_account_id as string,
        intg.oauth_access_token as string,
      );
    } catch (e) {
      logger.error('Facebook review sync failed', { clientId: intg.client_id, error: (e as Error).message });
    }
  }
}
