import { randomInt } from 'crypto';
import { parseReviewSourcePresence, ReviewSourcePresence } from './review_source_presence';
import { config } from '../config';
import { logger } from '../utils/logger';

// Derived at module load so config is already populated
const BASE_URL = () => `${config.embedmyreviews.baseUrl}/api/v1`;
const AGENCY_BASE_URL = () => `${config.embedmyreviews.baseUrl}/api/agency/v1`;

export interface EMRReview extends ReviewSourcePresence {
  id: string;
  platform: string;
  author: string;
  rating: number;
  body: string;
  date: string;
  url: string | null;
  replied: boolean;
  replyDate: string | null;
  replyText: string | null;
  hidden: boolean;
  avatarUrl: string | null;
  verified: boolean | null;
}

export interface EMRCampaign {
  id: string;
  name: string;
  invited: number | null;
  opened: number | null;
  clicked: number | null;
  reviewed: number | null;
  privateFeedback: number | null;
  unsubscribed: number | null;
}

function retryAfterSeconds(header: string | null): number | null {
  const value = header?.trim();
  if (!value) return null;
  const seconds = /^\d+$/.test(value) ? Number(value) : (Date.parse(value) - Date.now()) / 1000;
  return Number.isFinite(seconds) && seconds >= 0 ? Math.ceil(seconds) : null;
}

async function emrFetch(path: string, apiKey: string, options: RequestInit = {}, base?: string): Promise<Response> {
  const url = `${base ?? BASE_URL()}${path}`;
  const headers: Record<string, string> = {
    Authorization: `Bearer ${apiKey}`,
    'Content-Type': 'application/json',
    'Accept': 'application/json',
    ...(options.headers as Record<string, string> | undefined),
  };

  let attempts = 0;
  const maxAttempts = ['GET', 'HEAD'].includes((options.method ?? 'GET').toUpperCase()) ? 3 : 1;

  while (attempts < maxAttempts) {
    const res = await fetch(url, { ...options, signal: options.signal ?? AbortSignal.timeout(15000), headers });

    if (res.status === 429 && attempts + 1 < maxAttempts) {
      const retryAfter = Math.max(1, retryAfterSeconds(res.headers.get('retry-after')) ?? 10);
      // Bound inline waiting without violating a longer provider cooldown.
      if (retryAfter > 30) return res;
      logger.warn('EmbedMyReviews rate limited, backing off', { retryAfter });
      await new Promise((r) => setTimeout(r, retryAfter * 1000));
      attempts++;
      continue;
    }

    return res;
  }

  throw new Error('EmbedMyReviews: max retry attempts exceeded after rate limiting');
}

/** EMR uses both Laravel full pagination and simple pagination (no last_page). */
function pagination(payload:any,page:number) {
  if(!payload?.meta||payload.meta.current_page!==page)throw new Error('Provider pagination is incomplete.');
  const last=payload.meta.last_page;
  let hasMore:boolean;
  if(last!==undefined){
    if(!Number.isSafeInteger(last)||last<page)throw new Error('Provider pagination is incomplete.');
    hasMore=page<last;
  }else{
    if(!payload.links||!Object.prototype.hasOwnProperty.call(payload.links,'next'))throw new Error('Provider pagination is incomplete.');
    const next=payload.links.next;
    if(next===null)hasMore=false;
    else {
      if(typeof next!=='string')throw new Error('Provider pagination is incomplete.');
      const url=new URL(next);
      if(url.origin!==new URL(config.embedmyreviews.baseUrl).origin||url.searchParams.get('page')!==String(page+1))throw new Error('Provider pagination is inconsistent.');
      hasMore=true;
    }
  }
  const total=payload.meta.total??null;
  if(total!==null&&(!Number.isSafeInteger(total)||total<0))throw new Error('Provider total is invalid.');
  return {hasMore,lastPage:last??null,total};
}

export async function fetchReviews(
  apiKey: string,
  opts: { locationId?: string; organizationId?: string; page?: number; rating?: number; sourceNames?: string[] } = {},
): Promise<{ reviews: EMRReview[]; hasMore: boolean; lastPage: number | null; total: number | null }> {
  const params = new URLSearchParams();
  if (opts.locationId) params.set('location_id', opts.locationId);
  if (opts.organizationId) params.set('organization_id', opts.organizationId);
  if (opts.page && opts.page > 1) params.set('page', String(opts.page));
  if (opts.rating) params.set('rating', String(opts.rating));
  if (opts.sourceNames?.length) opts.sourceNames.forEach((s) => params.append('source_names[]', s));

  const query = params.toString() ? `?${params.toString()}` : '';
  const res = await emrFetch(`/reviews${query}`, apiKey);

  if (!res.ok) throw new Error(`Provider review read failed (HTTP ${res.status}).`);
  const payload = await res.json() as any;
  const page = opts.page ?? 1;
  if (!Array.isArray(payload?.data)) {
    throw new Error('Provider review response or pagination is incomplete.');
  }
  const id = (value: unknown) => (typeof value === 'string' && value.length > 0) || (typeof value === 'number' && Number.isSafeInteger(value) && value > 0);
  const date = (value: unknown) => typeof value === 'string' && Number.isFinite(Date.parse(value));
  const reviews: EMRReview[] = payload.data.map((r: any) => {
    if (!r || !id(r.id) || typeof r.source !== 'string' || !r.source || !date(r.date) || !Number.isInteger(r.rating) || r.rating < 1 || r.rating > 5 || !Object.prototype.hasOwnProperty.call(r,'reply') || (r.reply !== null && typeof r.reply !== 'string') || (r.reply_date != null && !date(r.reply_date))) throw new Error('Provider review fields are incomplete.');
    if (opts.locationId && String(r.location_id) !== opts.locationId) throw new Error('Provider review location does not match the requested business.');
    if (opts.organizationId && String(r.organization_id) !== opts.organizationId) throw new Error('Provider review organization does not match the requested business.');
    return {...parseReviewSourcePresence(r),id:String(r.id),platform:r.source,author:r.author ?? '',rating:r.rating,body:r.message ?? '',date:r.date,url:r.source_url ?? null,replied:!!r.reply,replyDate:r.reply_date ?? null,replyText:r.reply,hidden:r.hidden ?? false,avatarUrl:r.avatar ?? null,verified:r.verified ?? null};
  });
  return {reviews,...pagination(payload,page)};
}

/** Complete, bounded snapshot. A failed or inconsistent page never becomes an empty success. */
export async function fetchAllReviews(apiKey: string, locationId?: string, organizationId?: string): Promise<EMRReview[]> {
  const all:EMRReview[]=[];
  const identities=new Set<string>();
  let lastPage:number|null|undefined, total:number|null|undefined;
  for(let page=1;page<=100;page++) {
    const result=await fetchReviews(apiKey,{page,locationId,organizationId});
    if(page>1&&(lastPage!==result.lastPage||total!==result.total))throw new Error('Provider review pagination changed during the snapshot.');
    lastPage=result.lastPage;total=result.total;
    for(const review of result.reviews) {
      const identity=JSON.stringify([review.platform,review.id]);
      if(identities.has(identity)) throw new Error('Provider review pagination repeated a review. Retry the snapshot.');
      identities.add(identity); all.push(review);
    }
    if(!result.hasMore){if(total!==null&&total!==all.length)throw new Error('Provider review total does not match the complete snapshot.');return all;}
    if(result.reviews.length===0)throw new Error('Provider review pagination contains an incomplete page.');
  }
  throw new Error('Provider review pagination exceeded the 100-page safety limit.');
}

/** Thrown when EMR refuses the reply for a reason the user needs to hear, not a 500. */
export class EMRReplyError extends Error {
  readonly httpStatus: number;
  readonly code: string;
  constructor(message: string, httpStatus: number, code: string) {
    super(message);
    this.name = 'EMRReplyError';
    this.httpStatus = httpStatus;
    this.code = code;
  }
}

/**
 * Publishes a reply to a review. It goes LIVE on the platform immediately — EMR's docs:
 * "The reply goes live on the platform IMMEDIATELY — there is no approval step."
 *
 * This is the ONLY way we can post a reply to Google. BrightLocal told us plainly they don't
 * support review response via API (2026-07-14), and our own GBP write scope is useless while
 * the quota request is pending.
 *
 * Known refusals, surfaced as EMRReplyError rather than a generic 500:
 *  - 402: the organisation's plan lacks the auto-respond feature.
 *  - 403/422: the review's source can't be replied to (e.g. a Place-ID / "public access"
 *    Google source rather than a real API connection).
 *  - 409: Facebook only allows one reply; Google replies UPDATE the existing one.
 */
export async function replyToReview(
  apiKey: string,
  emrReviewId: string,
  message: string,
): Promise<void> {
  const res = await emrFetch(`/reviews/${encodeURIComponent(emrReviewId)}/reply`, apiKey, {
    method: 'POST',
    body: JSON.stringify({ message }),
  });

  if (res.status === 200) return;
  if (res.ok) throw new Error('Provider accepted the reply without confirming publication. Reconciliation is required.');

  const body = await res.text();
  logger.error('EMR replyToReview failed', { emrReviewId, status: res.status, body });

  if (res.status === 402) {
    throw new EMRReplyError(
      'Replying to reviews is not enabled on this account yet. Contact support.',
      402,
      'REPLY_NOT_ON_PLAN',
    );
  }
  if (res.status === 403 || res.status === 422) {
    throw new EMRReplyError(
      'This review cannot be replied to — its source is not connected through Google.',
      res.status,
      'REPLY_SOURCE_UNSUPPORTED',
    );
  }
  if (res.status === 409) {
    throw new EMRReplyError('This review already has a reply and cannot be replied to again.', 409, 'ALREADY_REPLIED');
  }
  if (res.status === 404) {
    // We hold a review row whose EMR id no longer resolves — deleted upstream, or our copy is
    // stale. Don't 500; tell the user it's out of sync (the next poll will reconcile).
    throw new EMRReplyError(
      'This review is no longer available on the review platform — it may have been removed.',
      404,
      'REVIEW_NOT_FOUND',
    );
  }

  throw new Error(`EMR replyToReview failed: ${res.status} ${body}`);
}

export interface EMRConnectLink {
  token: string;
  provider: 'google' | 'facebook';
  locationId: number;
  connectUrl: string;
  status: 'active' | 'used' | 'expired' | 'revoked';
  completedOauthAt: string | null;
  usedAt: string | null;
  createdAt: string | null;
  expiresAt: string | null;
}

function mapConnectLink(d: Record<string, unknown>): EMRConnectLink {
  return {
    token: String(d.token),
    provider: d.provider as 'google' | 'facebook',
    locationId: Number(d.location_id),
    connectUrl: String(d.connect_url),
    status: (d.status as EMRConnectLink['status']) ?? 'active',
    completedOauthAt: (d.completed_oauth_at as string | null) ?? null,
    usedAt: (d.used_at as string | null) ?? null,
    createdAt: (d.created_at as string | null) ?? null,
    expiresAt: (d.expires_at as string | null) ?? null,
  };
}

/**
 * Mints a single-use, location-scoped OAuth link for a client to connect Google (or
 * Facebook) to THEIR EMR location.
 *
 * This is what replaces both dead ends we had:
 *   - our own Google OAuth, which is inert while our GBP API quota approval is pending;
 *   - the "log into the review portal" credentials card, which attaches the profile to the
 *     client's SUB-ACCOUNT org — data our agency key cannot read (see migration
 *     20260714000000).
 *
 * The returned connect_url is on our white-label domain (app.superlocalseo.com/connect/...),
 * so the client never sees EMR branding, and EMR's own Google API approval does the work —
 * ours is not required.
 *
 * EMR allows ONE active link per (location, provider); re-issuing auto-revokes the previous.
 */
export async function createConnectLink(
  apiKey: string,
  provider: 'google' | 'facebook',
  locationId: number,
  ttlDays = 14,
): Promise<EMRConnectLink> {
  const res = await emrFetch('/connect-links', apiKey, {
    method: 'POST',
    body: JSON.stringify({ provider, location_id: locationId, ttl_days: ttlDays }),
  }, AGENCY_BASE_URL());

  if (!res.ok) {
    const body = await res.text();
    throw new Error(`EMR createConnectLink failed: ${res.status} ${body}`);
  }

  const json = await res.json() as { data?: Record<string, unknown> };
  if (!json.data) throw new Error('EMR createConnectLink: no data in response');
  return mapConnectLink(json.data);
}

/** Lists connect links for a location, so we can report whether the client finished OAuth. */
export async function listConnectLinks(
  apiKey: string,
  locationId: number,
  provider?: 'google' | 'facebook',
): Promise<EMRConnectLink[]> {
  const params = new URLSearchParams({ location_id: String(locationId), per_page: '100' });
  if (provider) params.set('provider', provider);

  const res = await emrFetch(`/connect-links?${params.toString()}`, apiKey, {}, AGENCY_BASE_URL());
  if (!res.ok) {
    const body = await res.text();
    throw new Error(`EMR listConnectLinks failed: ${res.status} ${body}`);
  }

  const json = await res.json() as { data?: Array<Record<string, unknown>> };
  if (!Array.isArray(json.data)) throw new Error('Invalid connection status response');
  return json.data.map(mapConnectLink).filter(l => l.locationId === locationId && (!provider || l.provider === provider));
}

export interface EMRReviewSource {
  id: number;
  name: string;
}

/**
 * Lists the review sources actually ATTACHED to a location.
 *
 * This — not `completed_oauth_at` — is the real test of whether a client's Google profile is
 * linked. Observed 2026-07-14: a client completed the Google consent screen (EMR recorded
 * `completed_oauth_at`), but EMR then failed to reach Google to list their profiles ("We could
 * not reach Google"), so NO source was ever attached and no review could ever sync. The OAuth
 * flag said connected; reality said otherwise. Trust the attached source.
 */
export async function listReviewSources(apiKey: string, locationId: number): Promise<EMRReviewSource[]> {
  const res = await emrFetch(`/reviews/sources?location_id=${encodeURIComponent(String(locationId))}`, apiKey);
  if (!res.ok) {
    const body = await res.text();
    throw new Error(`EMR listReviewSources failed: ${res.status} ${body}`);
  }
  const json = await res.json() as { data?: Array<{ id?: number; name?: string }> };
  return (json.data ?? [])
    .filter((s) => s.id != null)
    .map((s) => ({ id: s.id as number, name: s.name ?? '' }));
}

export interface EMROrganization {
  id: number;
  name: string;
  defaultLocationId: number | null;
}

/**
 * Creates an EMR organization. ONE PER CLIENT — this is the campaign tenancy boundary.
 *
 * Campaigns filter by organization_id and nothing else (no location filter), so clients
 * sharing an organization cannot have isolated campaigns. Reviews filter by location_id, so a
 * client needs both: its own org, and a location inside it.
 *
 * EMR auto-creates a "Default Location" inside every new organization — we use that rather
 * than making a second one, so an org maps 1:1 to a client's single location.
 */
export async function createOrganization(
  apiKey: string,
  name: string,
): Promise<{ id: number; defaultLocationId: number | null }> {
  const res = await emrFetch('/organizations', apiKey, {
    method: 'POST',
    body: JSON.stringify({ name }),
  });
  if (!res.ok) {
    const body = await res.text();
    throw Object.assign(new Error(`EMR createOrganization failed: ${res.status} ${body}`), { providerStatus: res.status });
  }
  const json = await res.json() as {
    data?: { id?: number; default_location_id?: number | null; locations?: Array<{ id: number }> };
  };
  const id = json?.data?.id;
  if (!id) throw new Error('EMR createOrganization: no organization id in response');
  return {
    id,
    defaultLocationId: json.data?.default_location_id ?? json.data?.locations?.[0]?.id ?? null,
  };
}

/** Renames a location (used to label a new org's auto-created Default Location). */
export async function renameLocation(apiKey: string, locationId: number, name: string): Promise<void> {
  const res = await emrFetch(`/locations/${encodeURIComponent(String(locationId))}`, apiKey, {
    method: 'PUT',
    body: JSON.stringify({ name }),
  });
  if (!res.ok) {
    const body = await res.text();
    logger.warn('EMR renameLocation failed (non-fatal)', { locationId, status: res.status, body });
  }
}

/** Lists organizations on the agency account. Ours is the single tenant org. */
export async function listOrganizations(apiKey: string): Promise<EMROrganization[]> {
  const res = await emrFetch('/organizations', apiKey);
  if (!res.ok) {
    const body = await res.text();
    throw new Error(`EMR listOrganizations failed: ${res.status} ${body}`);
  }
  const json = await res.json() as {
    data?: Array<{ id: number; name: string; default_location_id?: number | null }>;
  };
  return (json.data ?? []).map((o) => ({
    id: o.id,
    name: o.name,
    defaultLocationId: o.default_location_id ?? null,
  }));
}

/**
 * Creates an EMR location. One per client — this is the unit `connect-links` attaches a
 * Google profile to, and the unit `GET /reviews?location_id=` filters by, so it's what
 * makes per-client review isolation possible.
 */
export async function createLocation(
  apiKey: string,
  organizationId: number,
  name: string,
): Promise<{ id: number; organizationId: number }> {
  const res = await emrFetch('/locations', apiKey, {
    method: 'POST',
    body: JSON.stringify({ organization_id: organizationId, name }),
  });
  if (!res.ok) {
    const body = await res.text();
    throw new Error(`EMR createLocation failed: ${res.status} ${body}`);
  }
  const json = await res.json() as { data?: { id?: number; organization_id?: number } };
  const id = json?.data?.id;
  if (!id) throw new Error('EMR createLocation: no location id in response');
  return { id, organizationId: json?.data?.organization_id ?? organizationId };
}

/**
 * Lists review-request campaigns for ONE organization.
 *
 * Campaigns are scoped to an ORGANIZATION, not a location (EMR's list endpoint filters by
 * `organization_id`; `location_id` is not a supported filter). Reviews are the opposite —
 * they scope by location. So the location-per-client model that isolates reviews does NOT
 * isolate campaigns: every client currently sits in the same org, and an unscoped call
 * returns the whole org's campaigns, which reviews.job would then write under every client.
 *
 * organizationId is therefore REQUIRED. Isolating campaigns for real needs one EMR
 * organization per client — see the org-per-client migration.
 */
export async function fetchCampaigns(apiKey: string, organizationId: number): Promise<EMRCampaign[]> {
  const campaigns: EMRCampaign[] = [];
  const ids = new Set<string>();
  const metric = (v: unknown): number | null => typeof v === 'number' && Number.isSafeInteger(v) && v >= 0 ? v : null;
  for (let page = 1; page <= 100; page++) {
    const res = await emrFetch(`/request-reviews/campaigns?organization_id=${encodeURIComponent(String(organizationId))}&page=${page}`, apiKey);
    if (!res.ok) throw new Error(`Unable to read provider campaigns (${res.status}).`);
    const payload = await res.json() as { data?: Array<Record<string, any>>; meta?: { current_page: number; last_page: number } };
    if (!Array.isArray(payload.data)) throw new Error('Provider campaign response is incomplete.');
    for (const c of payload.data) {
      if (typeof c.id !== 'string' || !c.id || typeof c.name !== 'string' || ids.has(c.id)) throw new Error('Provider campaign identity or pagination is inconsistent.');
      ids.add(c.id);
      campaigns.push({ id:c.id,name:c.name,invited:metric(c.statistics?.invited),opened:metric(c.statistics?.opened),clicked:metric(c.statistics?.clicked),reviewed:metric(c.statistics?.reviewed),privateFeedback:metric(c.statistics?.private_feedback),unsubscribed:metric(c.statistics?.unsubscribed) });
    }
    if (!pagination(payload,page).hasMore) return campaigns;
  }
  throw new Error('Provider campaign pagination exceeded its safety limit.');
}

export async function sendInvite(
  apiKey: string,
  campaignId: string,
  contact: { firstName: string; lastName?: string; email?: string; phone?: string },
): Promise<{ providerReference: string | null; httpStatus: number }> {
  if (!contact.email && !contact.phone) {
    throw new Error('Invite requires at least email or phone');
  }

  const res = await emrFetch(`/request-reviews/campaigns/${encodeURIComponent(campaignId)}/invite`, apiKey, {
    method: 'POST',
    body: JSON.stringify({
      first_name: contact.firstName,
      last_name: contact.lastName ?? '',
      ...(contact.email ? { email: contact.email } : {}),
      ...(contact.phone ? { phone: contact.phone } : {}),
    }),
  });

  if (res.status !== 202) throw new EMRInviteError(res.status, res.status === 429 ? retryAfterSeconds(res.headers.get('retry-after')) : null);
  let payload: { id?: unknown } = {};
  try { payload = await res.json() as { id?: unknown }; } catch { /* Acceptance still observed; reference unavailable. */ }
  return { providerReference: typeof payload?.id === 'string' && payload.id.length <= 255 ? payload.id : null, httpStatus: res.status };
}
export class EMRInviteError extends Error {
  definite: boolean;
  constructor(public httpStatus: number, public retryAfterSeconds: number | null = null) { super(`Provider invitation request returned HTTP ${httpStatus}.`); this.definite=[400,401,402,403,404,422,429].includes(httpStatus); }
}

export async function validateApiKey(apiKey: string): Promise<boolean> {
  try {
    const res = await emrFetch('/account', apiKey);
    return res.status === 200;
  } catch (e) {
    logger.warn('EmbedMyReviews validateApiKey error', { error: (e as Error).message });
    return false;
  }
}

// Webhook registration is done via the agency dashboard UI:
// app.superlocalseo.com → Settings → API & Webhooks
// Enter endpoint URL and select events — no API registration endpoint exists.
export function registerWebhook(_apiKey: string, webhookUrl: string): Promise<boolean> {
  logger.info('EMR webhook registration is UI-only', { webhookUrl });
  return Promise.resolve(false);
}

// ─── Agency customer lifecycle (EMR-1) ────────────────────────────────────────

export interface EMRCustomer {
  id: string;
  email: string;
  businessName: string;
  plan: string;
  status: string;
  apiKey: string;
}

/**
 * Generates the password for a client's EMR sub-account.
 *
 * Uses crypto.randomBytes, NOT Math.random() — Math.random is a non-cryptographic PRNG whose
 * output is predictable from observed values, and this is a real credential handed to a
 * customer. Kept to a guaranteed-satisfiable shape (lower + upper + digit + symbol) so EMR's
 * password policy can't reject it.
 */
function generateEmrPassword(): string {
  const LOWER = 'abcdefghijkmnopqrstuvwxyz';   // no 'l'
  const UPPER = 'ABCDEFGHJKLMNPQRSTUVWXYZ';    // no 'I', 'O'
  const DIGIT = '23456789';                    // no '0', '1'
  const SYMBOL = '!@#$%^&*';
  const ALL = LOWER + UPPER + DIGIT + SYMBOL;

  const pick = (set: string): string => set[randomInt(set.length)];

  // One of each class up front, then fill to 20 chars, then shuffle so the classes aren't
  // in a predictable position.
  const chars = [pick(LOWER), pick(UPPER), pick(DIGIT), pick(SYMBOL)];
  while (chars.length < 20) chars.push(pick(ALL));

  // Fisher-Yates with a CSPRNG source.
  for (let i = chars.length - 1; i > 0; i--) {
    const j = randomInt(i + 1);
    [chars[i], chars[j]] = [chars[j], chars[i]];
  }

  return chars.join('');
}

export async function createCustomer(
  businessName: string,
  email: string,
): Promise<{ customerId: string; password: string }> {
  const operatorKey = config.embedmyreviews.agencyKey || config.embedmyreviews.apiKey;
  if (!operatorKey) throw new Error('EMBEDMYREVIEWS_AGENCY_KEY not configured');

  const password = generateEmrPassword();

  // Try with plain business name first; fall back to "Name (email)" if company name is taken.
  for (const company of [businessName, `${businessName} (${email})`]) {
    const res = await emrFetch('/customers', operatorKey, {
      method: 'POST',
      body: JSON.stringify({ name: email, company, email, password }),
    }, AGENCY_BASE_URL());

    if (res.status === 422) {
      const body = await res.text();
      if (body.includes('company')) continue; // name collision — retry with disambiguated name
      throw new Error(`EMR createCustomer failed: 422 ${body}`);
    }

    if (!res.ok) {
      const body = await res.text();
      throw new Error(`EMR createCustomer failed: ${res.status} ${body}`);
    }

    // Response shape: { data: { id: number, ... } }
    const json = await res.json() as { data?: { id?: number | string } };
    const customerId = String(json?.data?.id ?? '');
    if (!customerId) throw new Error('EMR createCustomer: no customer id in response');
    return { customerId, password };
  }

  throw new Error('EMR createCustomer: company name conflict could not be resolved');
}

export async function deleteCustomer(customerId: string): Promise<void> {
  const operatorKey = config.embedmyreviews.agencyKey || config.embedmyreviews.apiKey;
  if (!operatorKey) return;

  const res = await emrFetch(`/customers/${encodeURIComponent(customerId)}`, operatorKey, {
    method: 'DELETE',
  }, AGENCY_BASE_URL());

  if (!res.ok && res.status !== 404) {
    const body = await res.text();
    throw new Error(`EMR deleteCustomer failed: ${res.status} ${body}`);
  }
}

/**
 * Pauses a customer's EMR subscription.
 *
 * NOTE: this previously called `POST /customers/{id}/suspend`, which DOES NOT EXIST — the
 * documented endpoint is `PUT /customers/{customer}/pause`. Because the failure was swallowed
 * as a warning, every cancellation silently no-op'd and EMR sub-accounts piled up. Failures
 * now log at error level so they show up instead of rotting.
 *
 * Per EMR docs, pause/resume is "only available when the plan is not linked to Stripe" — a
 * Stripe-linked plan returns an error, which we surface rather than hide.
 */
export async function suspendCustomer(customerId: string): Promise<void> {
  const operatorKey = config.embedmyreviews.agencyKey || config.embedmyreviews.apiKey;
  if (!operatorKey) return;

  const res = await emrFetch(`/customers/${encodeURIComponent(customerId)}/pause`, operatorKey, {
    method: 'PUT',
  }, AGENCY_BASE_URL());

  if (!res.ok && res.status !== 404) {
    const body = await res.text();
    logger.error('EMR suspendCustomer (pause) failed', { customerId, status: res.status, body });
    throw new Error(`EMR pause failed: ${res.status} ${body}`);
  }
}

/** Resumes a paused EMR customer subscription (counterpart to suspendCustomer). */
export async function resumeCustomer(customerId: string): Promise<void> {
  const operatorKey = config.embedmyreviews.agencyKey || config.embedmyreviews.apiKey;
  if (!operatorKey) return;

  const res = await emrFetch(`/customers/${encodeURIComponent(customerId)}/resume`, operatorKey, {
    method: 'PUT',
  }, AGENCY_BASE_URL());

  if (!res.ok && res.status !== 404) {
    const body = await res.text();
    logger.error('EMR resumeCustomer failed', { customerId, status: res.status, body });
    throw new Error(`EMR resume failed: ${res.status} ${body}`);
  }
}

export interface EMRAgencyCustomer {
  id: string;
  name: string | null;
  company: string | null;
  email: string | null;
}

/**
 * Lists every customer in the agency account (paginated). Used to reconcile EMR against our
 * own `clients.emr_customer_id` and find orphans — sub-accounts whose client no longer exists.
 */
export async function listAllCustomers(): Promise<EMRAgencyCustomer[]> {
  const operatorKey = config.embedmyreviews.agencyKey || config.embedmyreviews.apiKey;
  if (!operatorKey) throw new Error('EMBEDMYREVIEWS_AGENCY_KEY not configured');

  const out: EMRAgencyCustomer[] = [];
  let page = 1;

  // Hard page cap: a malformed/looping response must not spin forever.
  for (; page <= 100; page++) {
    const res = await emrFetch(`/customers?page=${page}`, operatorKey, {}, AGENCY_BASE_URL());
    if (!res.ok) {
      const body = await res.text();
      throw new Error(`EMR listAllCustomers failed: ${res.status} ${body}`);
    }

    const json = await res.json() as {
      data?: Array<{ id?: number | string; name?: string; company?: string; email?: string }>;
      meta?: { current_page?: number; last_page?: number };
      links?: { next?: string | null };
    };

    const rows = json.data ?? [];
    for (const r of rows) {
      if (r.id == null) continue;
      out.push({
        id: String(r.id),
        name: r.name ?? null,
        company: r.company ?? null,
        email: r.email ?? null,
      });
    }

    const lastPage = json.meta?.last_page;
    const hasNext = lastPage != null ? page < lastPage : !!json.links?.next && rows.length > 0;
    if (!hasNext) break;
  }

  return out;
}

export interface EMRFeedback {
  id: string;
  contactName?: string;
  contactEmail?: string;
  contactPhone?: string;
  rating?: number;
  message?: string;
  campaignId?: string;
  receivedAt: string;
}

export async function fetchFeedback(
  apiKey: string,
  opts: { page?: number; campaignId?: string } = {},
): Promise<{ feedback: EMRFeedback[]; total: number; hasMore: boolean }> {
  const params = new URLSearchParams();
  if (opts.page && opts.page > 1) params.set('page', String(opts.page));
  if (opts.campaignId) params.set('campaign_id', opts.campaignId);
  const query = params.toString() ? `?${params.toString()}` : '';
  const res = await emrFetch(`/request-reviews/feedback${query}`, apiKey);
  if (!res.ok) {
    const body = await res.text();
    throw new Error(`EMR fetchFeedback failed: ${res.status} ${body}`);
  }
  const data = await res.json() as {
    data?: Array<{
      id: string;
      first_name?: string;
      last_name?: string;
      email?: string;
      phone?: string;
      rating?: number;
      message?: string;
      campaign_id?: string;
      created_at?: string;
    }>;
    meta?: { current_page: number; last_page: number; total?: number };
  };
  const items = data?.data ?? [];
  const meta = data?.meta;
  return {
    feedback: items.map((f) => ({
      id: f.id,
      contactName: [f.first_name, f.last_name].filter(Boolean).join(' ') || undefined,
      contactEmail: f.email,
      contactPhone: f.phone,
      rating: f.rating,
      message: f.message,
      campaignId: f.campaign_id,
      receivedAt: f.created_at ?? new Date().toISOString(),
    })),
    total: meta?.total ?? items.length,
    hasMore: meta ? meta.current_page < meta.last_page : false,
  };
}

export interface EMRUnsubscribe {
  contact: string;
  type: 'email' | 'sms';
  unsubscribedAt: string;
}

// Campaign templates, creation, credit balances and unsubscribe lists have no
// supported REST endpoints. Assisted setup is tracked in campaign_setup_requests.

/** Read authoritative reply state and tenant identity before publishing or reconciling. */
export async function readReplyState(apiKey: string, emrReviewId: string): Promise<{ id: string; organizationId: string; locationId: string; source: string; reply: string | null; replyDate: Date | null } & ReviewSourcePresence> {
  const res = await emrFetch(`/reviews/${encodeURIComponent(emrReviewId)}`, apiKey);
  if (!res.ok) throw new Error(`Unable to check provider reply state (${res.status}).`);
  const payload = await res.json() as { data?: Record<string, unknown> };
  const d = payload.data;
  const id = (v: unknown) => (typeof v === 'number' && Number.isSafeInteger(v) && v > 0) || (typeof v === 'string' && v.length > 0);
  if (!d || !id(d.id) || !id(d.organization_id) || !id(d.location_id) || typeof d.source !== 'string' || !Object.prototype.hasOwnProperty.call(d, 'reply') || (d.reply !== null && typeof d.reply !== 'string')) throw new Error('Provider reply state is incomplete. No reply was sent.');
  const date = typeof d.reply_date === 'string' && Number.isFinite(Date.parse(d.reply_date)) ? new Date(d.reply_date) : null;
  return { ...parseReviewSourcePresence(d), id: String(d.id), organizationId: String(d.organization_id), locationId: String(d.location_id), source: d.source, reply: d.reply as string | null, replyDate: date };
}
