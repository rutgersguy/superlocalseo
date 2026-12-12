import { db } from '../db/connection';
import { config } from '../config';
import { logger } from '../utils/logger';
import { googleSourceConflict, lockGoogleReviewSource } from './google_review_source';

const GBP_ACCOUNTS_BASE = 'https://mybusinessaccountmanagement.googleapis.com/v1';
const GBP_INFO_BASE = 'https://mybusinessbusinessinformation.googleapis.com/v1';
const GBP_REVIEWS_BASE = 'https://mybusiness.googleapis.com/v4';
const TOKEN_URL = 'https://oauth2.googleapis.com/token';

const STAR_RATING_MAP: Record<string, number> = {
  ONE: 1,
  TWO: 2,
  THREE: 3,
  FOUR: 4,
  FIVE: 5,
};

interface TokenRefreshResponse {
  access_token: string;
  expires_in: number;
  token_type: string;
}

interface GBPReviewer {
  profilePhotoUrl?: string;
  displayName: string;
  isAnonymous?: boolean;
}

interface GBPReviewReply {
  comment: string;
  updateTime: string;
}

interface GBPReview {
  reviewId: string;
  reviewer: GBPReviewer;
  starRating: string;
  comment?: string;
  createTime: string;
  updateTime: string;
  reviewReply?: GBPReviewReply;
}

interface GBPReviewsResponse {
  reviews?: GBPReview[];
  nextPageToken?: string;
}

interface GBPLocation {
  name: string;
  title?: string;
}

interface GBPLocationsResponse {
  locations?: GBPLocation[];
  nextPageToken?: string;
}

interface GBPAccount {
  name: string;
  accountName?: string;
}

interface GBPAccountsResponse {
  accounts?: GBPAccount[];
  nextPageToken?: string;
}

/**
 * Thrown when Google rejects our OAuth credentials themselves — a revoked/expired
 * refresh token, or a client-credential mismatch after an OAuth credential rotation
 * (Google returns `unauthorized_client`/`invalid_grant`). These will keep failing on
 * every retry until the user reconnects Google, so callers should stop retrying and
 * flag the integration for reconnect — unlike transient 5xx/network errors.
 */
export class GBPAuthError extends Error {
  readonly httpStatus: number;
  constructor(message: string, httpStatus: number) {
    super(message);
    this.name = 'GBPAuthError';
    this.httpStatus = httpStatus;
  }
}

async function refreshAccessToken(refreshToken: string): Promise<{ accessToken: string; expiresAt: Date }> {
  const body = new URLSearchParams({
    client_id: config.google.clientId,
    client_secret: config.google.clientSecret,
    refresh_token: refreshToken,
    grant_type: 'refresh_token',
  });

  const res = await fetch(TOKEN_URL, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: body.toString(),
  });

  if (!res.ok) {
    const text = await res.text();
    // 400 (invalid_grant) / 401 (unauthorized_client) mean the refresh token can't be
    // used with our current credentials — permanent until the user reconnects.
    if (res.status === 400 || res.status === 401) {
      throw new GBPAuthError(`Token refresh failed (${res.status}): ${text}`, res.status);
    }
    throw new Error(`Token refresh failed (${res.status}): ${text}`);
  }

  const data = (await res.json()) as TokenRefreshResponse;
  const expiresAt = new Date(Date.now() + data.expires_in * 1000);
  return { accessToken: data.access_token, expiresAt };
}

async function getAccounts(accessToken: string): Promise<GBPAccount[]> {
  const accounts: GBPAccount[] = [];
  let pageToken: string | undefined;

  do {
    const url = new URL(`${GBP_ACCOUNTS_BASE}/accounts`);
    if (pageToken) url.searchParams.set('pageToken', pageToken);

    const res = await fetch(url.toString(), {
      headers: { Authorization: `Bearer ${accessToken}` },
    });

    if (!res.ok) {
      const text = await res.text();
      if (res.status === 401) {
        throw new GBPAuthError(`GBP accounts fetch failed (${res.status}): ${text}`, res.status);
      }
      throw new Error(`GBP accounts fetch failed (${res.status}): ${text}`);
    }

    const data = (await res.json()) as GBPAccountsResponse;
    if (data.accounts) accounts.push(...data.accounts);
    pageToken = data.nextPageToken;
  } while (pageToken);

  return accounts;
}

async function getLocations(accountName: string, accessToken: string): Promise<GBPLocation[]> {
  const locations: GBPLocation[] = [];
  let pageToken: string | undefined;

  do {
    const url = new URL(`${GBP_INFO_BASE}/${accountName}/locations`);
    if (pageToken) url.searchParams.set('pageToken', pageToken);
    url.searchParams.set('readMask', 'name,title');

    const res = await fetch(url.toString(), {
      headers: { Authorization: `Bearer ${accessToken}` },
    });

    if (!res.ok) {
      const text = await res.text();
      if (res.status === 401) {
        throw new GBPAuthError(`GBP locations fetch failed (${res.status}): ${text}`, res.status);
      }
      throw new Error(`GBP locations fetch failed (${res.status}): ${text}`);
    }

    const data = (await res.json()) as GBPLocationsResponse;
    if (data.locations) locations.push(...data.locations);
    pageToken = data.nextPageToken;
  } while (pageToken);

  return locations;
}

/**
 * Reviews for one location.
 *
 * The path needs BOTH the account and the location, which is easy to get wrong
 * because the two APIs disagree about what a location is called. Business
 * Information (v1) returns `locations/{id}`, but the legacy v4 Reviews API — the
 * only place reviews exist — requires `accounts/{accountId}/locations/{id}`.
 *
 * Passing the v1 name straight through produced
 *   GET /v4/locations/3186380989330052523/reviews  →  404
 * against a live, correctly authorised connection: the token refreshed, the
 * accounts and locations calls both succeeded, and only this one failed. So the
 * account is now threaded through rather than assumed to be part of the name.
 */
async function getReviews(
  accountName: string,
  locationName: string,
  accessToken: string,
): Promise<GBPReview[]> {
  const reviews: GBPReview[] = [];
  let pageToken: string | undefined;

  // Tolerate either shape from the caller: v1 gives "locations/123", but a
  // fully-qualified "accounts/1/locations/123" must not be prefixed twice.
  const path = locationName.startsWith('accounts/')
    ? locationName
    : `${accountName}/${locationName}`;

  do {
    const url = new URL(`${GBP_REVIEWS_BASE}/${path}/reviews`);
    if (pageToken) url.searchParams.set('pageToken', pageToken);

    const res = await fetch(url.toString(), {
      headers: { Authorization: `Bearer ${accessToken}` },
    });

    if (!res.ok) {
      const text = await res.text();
      if (res.status === 401) {
        throw new GBPAuthError(`GBP reviews fetch failed (${res.status}): ${text}`, res.status);
      }
      throw new Error(`GBP reviews fetch failed (${res.status}): ${text}`);
    }

    const data = (await res.json()) as GBPReviewsResponse;
    if (data.reviews) reviews.push(...data.reviews);
    pageToken = data.nextPageToken;
  } while (pageToken);

  return reviews;
}

export async function syncGBPReviews(
  clientId: string,
  accessToken: string,
  refreshToken: string | null,
  expiresAt: Date | null,
): Promise<void> {
  let token = accessToken;
  try {
  // Refresh if expired or within 60 seconds of expiry
  const needsRefresh = expiresAt !== null && expiresAt.getTime() - Date.now() < 60_000;
  if (needsRefresh && refreshToken) {
    logger.info('GBP token near expiry, refreshing', { clientId });
    const refreshed = await refreshAccessToken(refreshToken);
    token = refreshed.accessToken;

    const saved = await db('integrations')
      .where({ client_id: clientId, provider: 'google', status: 'connected', oauth_access_token: accessToken })
      .update({
        oauth_access_token: token,
        oauth_expires_at: refreshed.expiresAt,
      });
    if (!saved) return; // Disconnect/reconnect superseded this refresh while Google was responding.

    logger.info('GBP token refreshed', { clientId });
  }

  const accounts = await getAccounts(token);
  if (accounts.length === 0) {
    logger.warn('No GBP accounts found', { clientId });
    return;
  }

  const snapshot: GBPReview[] = [];
  for (const account of accounts) {
    const locations = await getLocations(account.name, token);

    for (const location of locations) {
      const reviews = await getReviews(account.name, location.name, token);
      snapshot.push(...reviews);
    }
  }

  const committed = await db.transaction(async trx => {
    await lockGoogleReviewSource(trx, clientId);
    const current = await trx('integrations').where({ client_id: clientId, provider: 'google', status: 'connected', oauth_access_token: token }).forUpdate().first();
    if (!current) return false;
    const retainedEmr = await trx('reviews').where({ client_id: clientId, source: 'emr' }).whereRaw('lower(platform) = ?', ['google']).first('id');
    const mapped = await trx('provider_location_mappings').where({ client_id: clientId }).first('location_id');
    if (retainedEmr || mapped) throw googleSourceConflict('Google review source reconciliation is required before direct import. Existing reviews are retained.');
    const now = new Date();
    for (const review of snapshot) {
        const rating = STAR_RATING_MAP[review.starRating] ?? 0;

        await trx('reviews')
          .insert({
            client_id: clientId,
            location_id: null,
            source: 'gbp',
            // 'Google', not 'google'. EMR writes the capitalised form, the
            // unique index (client_id, platform, external_review_id) is
            // case-sensitive, and the Reviews page filters on the exact strings
            // ['All','Google','Yelp','Facebook'] — so a lowercase row would
            // both dodge de-duplication and vanish from the platform filter
            // while still showing under "All".
            platform: 'Google',
            external_review_id: review.reviewId,
            author_name: review.reviewer.displayName,
            rating,
            body: review.comment ?? null,
            sentiment: null,
            status: 'new',
            review_date: new Date(review.createTime),
            ingested_at: now,
            platform_url: null,
            replied: !!review.reviewReply,
            reply_date: review.reviewReply ? new Date(review.reviewReply.updateTime) : null,
            emr_reply_text: null,
            hidden: false,
            avatar_url: review.reviewer.profilePhotoUrl ?? null,
            verified: null,
          })
          .onConflict(['client_id', 'platform', 'external_review_id'])
          .merge({
            author_name: review.reviewer.displayName,
            rating,
            body: review.comment ?? null,
            platform_url: null,
            replied: !!review.reviewReply,
            reply_date: review.reviewReply ? new Date(review.reviewReply.updateTime) : null,
            avatar_url: review.reviewer.profilePhotoUrl ?? null,
            ingested_at: now,
          });

    }
    return true;
  });
  if (committed) logger.info('GBP reviews synced', { clientId, totalReviews: snapshot.length });
  else logger.info('GBP import superseded by a connection change', { clientId });
  } catch (error) {
    // A different worker or status check may already have replaced this token.
    // Only the authorization actually used by this attempt may be invalidated.
    await db('integrations').where({ client_id: clientId, provider: 'google', status: 'connected', oauth_access_token: token })
      .update(error instanceof GBPAuthError ? {
        status: 'disconnected', oauth_access_token: null, oauth_refresh_token: null,
        error_message: 'Google authorization expired. Please reconnect your Google Business Profile.', updated_at: new Date(),
      } : { error_message: (error as Error).message.replace(/\s+/g, ' ').slice(0, 300) }).catch(() => undefined);
    throw error;
  }
}

export interface GBPConnectionCheck {
  /** Did Google actually answer? The only signal that cannot lie. */
  reachable: boolean;
  accounts: number;
  locations: Array<{ name: string; title: string | null }>;
  error: string | null;
}

/**
 * Proves a GBP connection by USING it.
 *
 * A stored `status: 'connected'` only records that a token exchange once
 * succeeded. It cannot tell you the scope was granted, the token still
 * refreshes, or that Google will answer today — and this project has already
 * been bitten by trusting exactly that kind of flag (see the EMR notes in
 * integration.controller). So this calls the real API and reports what came
 * back.
 *
 * Refreshes the token first when it is near expiry, because "expired an hour
 * ago" is the most common reason for a connection that looks fine and is not.
 */
export async function checkGBPConnection(clientId: string): Promise<GBPConnectionCheck> {
  const row = await db('integrations').where({ client_id: clientId, provider: 'google' }).first();
  if (row?.status !== 'connected' || !row.oauth_access_token) {
    return { reachable: false, accounts: 0, locations: [], error: 'Not connected' };
  }

  let token = row.oauth_access_token as string;
  const expiresAt = row.oauth_expires_at ? new Date(row.oauth_expires_at as string) : null;
  const refreshToken = (row.oauth_refresh_token as string | null) ?? null;
  const changed = { reachable: false, accounts: 0, locations: [], error: 'Connection changed while checking. Check status again.' };

  try {
    if (expiresAt && expiresAt.getTime() - Date.now() < 60_000) {
      if (!refreshToken) {
        return {
          reachable: false, accounts: 0, locations: [],
          error: 'Access token expired and no refresh token is stored — reconnect required.',
        };
      }
      const refreshed = await refreshAccessToken(refreshToken);
      const saved = await db('integrations').where({ id: row.id, status: 'connected', oauth_access_token: token }).update({
        oauth_access_token: refreshed.accessToken,
        oauth_expires_at: refreshed.expiresAt,
      });
      if (!saved) return changed;
      token = refreshed.accessToken;
    }

    const accounts = await getAccounts(token);
    const locations: Array<{ name: string; title: string | null }> = [];
    for (const a of accounts) {
      for (const l of await getLocations(a.name, token)) {
        locations.push({ name: l.name, title: (l as { title?: string }).title ?? null });
      }
    }

    const saved = await db('integrations').where({ id: row.id, status: 'connected', oauth_access_token: token })
      .update({ error_message: null, updated_at: new Date() });
    if (!saved) return changed;

    return { reachable: true, accounts: accounts.length, locations, error: null };
  } catch (e) {
    const message = (e as Error).message;
    await db('integrations').where({ id: row.id, status: 'connected', oauth_access_token: token })
      .update({ error_message: message.slice(0, 500), updated_at: new Date(),
        ...(e instanceof GBPAuthError ? { status: 'disconnected', oauth_access_token: null, oauth_refresh_token: null } : {}) });
    return { reachable: false, accounts: 0, locations: [], error: message };
  }
}
