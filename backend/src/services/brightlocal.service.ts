import { config } from '../config';
import { logger } from '../utils/logger';

// ─── Legacy Management API (tools.brightlocal.com) ───────────────────────────
// Used by citations, audit, reputation, geo-grid until Harry confirms Data API
// equivalents. Rankings has been migrated to the Data API below.

const MGMT_BASE_URL = 'https://tools.brightlocal.com/seo-tools/api';

async function blFetch(path: string, apiKey: string, options: RequestInit = {}): Promise<Response> {
  const url = `${MGMT_BASE_URL}${path}`;
  const headers: Record<string, string> = {
    Authorization: `Bearer ${apiKey}`,
    'Content-Type': 'application/json',
    ...(options.headers as Record<string, string> | undefined),
  };

  let attempts = 0;
  const maxAttempts = 3;

  while (attempts < maxAttempts) {
    const res = await fetch(url, { ...options, headers });

    if (res.status === 429) {
      const retryAfter = parseInt(res.headers.get('retry-after') ?? '10', 10);
      logger.warn('BrightLocal rate limited, backing off', { retryAfter });
      await new Promise((r) => setTimeout(r, retryAfter * 1000));
      attempts++;
      continue;
    }

    return res;
  }

  throw new Error('BrightLocal: max retry attempts exceeded after rate limiting');
}

function assertApiKey(key: string): void {
  if (!key) {
    const err = new Error('BrightLocal API key is not configured') as Error & { code: string };
    err.code = 'BRIGHTLOCAL_NOT_CONFIGURED';
    throw err;
  }
}

export async function validateApiKey(apiKey: string): Promise<boolean> {
  try {
    const res = await blFetch('/v4/clients/search', apiKey);
    return res.status === 200;
  } catch (e) {
    logger.warn('BrightLocal validateApiKey error', { error: (e as Error).message });
    return false;
  }
}

// ─── Data API (api.brightlocal.com) ──────────────────────────────────────────
// Rankings endpoint: POST /data/v1/rankings/search
// Auth: x-api-key header (platform key, no per-client key needed)

const DATA_API_BASE = 'https://api.brightlocal.com';

async function blDataFetch(path: string, options: RequestInit = {}, retryRateLimit = true): Promise<Response> {
  const apiKey = config.brightlocal.apiKey;
  assertApiKey(apiKey);

  let attempts = 0;
  const maxAttempts = 3;

  while (attempts < maxAttempts) {
    const res = await fetch(`${DATA_API_BASE}${path}`, {
      ...options,
      headers: {
        'x-api-key': apiKey,
        'Content-Type': 'application/json',
        Accept: 'application/json',
        ...(options.headers as Record<string, string> | undefined),
      },
    });

    if (res.status === 429 && retryRateLimit) {
      const retryAfter = parseInt(res.headers.get('retry-after') ?? '10', 10);
      logger.warn('BrightLocal Data API rate limited, backing off', { retryAfter });
      await new Promise((r) => setTimeout(r, retryAfter * 1000));
      attempts++;
      continue;
    }

    return res;
  }

  throw new Error('BrightLocal Data API: max retry attempts exceeded after rate limiting');
}

export type RankingSearchEngine = 'google' | 'google-mobile' | 'google-local-finder' | 'bing' | 'bing-local';

export async function createRankingRequest(params: {
  keyword: string;
  searchEngine: RankingSearchEngine;
  geoLocation?: string;                        // city string — either this OR coordinates
  coordinates?: { lat: number; lng: number };  // for geo-grid points
  country?: string;
  websiteUrl?: string | null;
  businessName?: string;
  phone?: string | null;
  postcode?: string | null;
}): Promise<string> {
  const body: Record<string, unknown> = {
    search_engine: params.searchEngine,
    search_term: params.keyword,
    country: params.country ?? 'USA',
    geo_location: params.coordinates ? { coordinates: params.coordinates } : { name: params.geoLocation ?? '' },
    num_results: 50,
  };

  const matchCriteria: Record<string, unknown> = {};
  if (params.websiteUrl) matchCriteria.website_urls = [params.websiteUrl];

  const nap: Record<string, unknown> = {};
  if (params.businessName) nap.names = [params.businessName];
  if (params.phone) nap.telephone = params.phone;
  if (params.postcode) nap.postcode = params.postcode;
  if (Object.keys(nap).length) matchCriteria.nap = nap;

  if (Object.keys(matchCriteria).length) body.match_criteria = matchCriteria;

  const res = await blDataFetch('/data/v1/rankings/search', {
    method: 'POST',
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(15000),
  });

  if (!res.ok) {
    const text = await res.text().catch(() => '');
    throw new Error(`BrightLocal createRankingRequest failed: ${res.status} ${text}`);
  }

  const data = (await res.json()) as { request_id?: string };
  if (!data.request_id) throw new Error('BrightLocal createRankingRequest: no request_id in response');
  return data.request_id;
}

export interface RankingRequestResult {
  ready: boolean;
  success: boolean;
  keyword: string;
  searchEngine: string;
  rank: number | null;
  url: string | null;
  rankType: 'organic' | 'local_pack' | null;
}

export async function fetchRankingResult(requestId: string): Promise<RankingRequestResult> {
  const res = await blDataFetch(`/data/v1/rankings/results/${encodeURIComponent(requestId)}`, { signal: AbortSignal.timeout(15000) });

  if (!res.ok) {
    const text = await res.text().catch(() => '');
    throw new Error(`BrightLocal fetchRankingResult failed: ${res.status} ${text}`);
  }

  const data = (await res.json()) as {
    ready?: boolean;
    success?: boolean;
    request_payload?: { search_term?: string; search_engine?: string };
    rankings?: {
      local?: Array<{ rank: number; serp?: { website_url?: string } }>;
      organic?: Array<{ rank: number; serp?: { website_url?: string } }>;
    };
  };

  const keyword = data.request_payload?.search_term ?? '';
  const searchEngine = data.request_payload?.search_engine ?? '';

  if (!data.ready) {
    return { ready: false, success: false, keyword, searchEngine, rank: null, url: null, rankType: null };
  }

  const localMatch = data.rankings?.local?.[0];
  const organicMatch = data.rankings?.organic?.[0];

  if (localMatch) {
    return { ready: true, success: data.success ?? false, keyword, searchEngine, rank: localMatch.rank, url: localMatch.serp?.website_url ?? null, rankType: 'local_pack' };
  }
  if (organicMatch) {
    return { ready: true, success: data.success ?? false, keyword, searchEngine, rank: organicMatch.rank, url: organicMatch.serp?.website_url ?? null, rankType: 'organic' };
  }

  return { ready: true, success: data.success ?? false, keyword, searchEngine, rank: null, url: null, rankType: null };
}

// ─── Listings Data API (api.brightlocal.com) ──────────────────────────────────

export interface ListingProfile {
  title?: string;
  urls?: { profile?: string };
  nap?: { address?: string; telephone?: string };
  is_claimed?: boolean;
  reviews?: { count?: number; rating?: number };
  photos?: { count?: number };
  categories?: string[];
}

export interface ListingFindResult {
  ready: boolean;
  success: boolean;
  profile: ListingProfile;
}

export async function createListingFindRequest(params: {
  businessNames: string[];
  country: string;
  region?: string | null;
  city?: string | null;
  postcode?: string | null;
  directory: string;
  telephone?: string | null;
  streetAddress?: string | null;
}): Promise<string> {
  const body: Record<string, unknown> = {
    business_names: params.businessNames,
    country: params.country,
    directory: params.directory,
  };
  if (params.region) body.region = params.region;
  if (params.city) body.city = params.city;
  if (params.postcode) body.postcode = params.postcode;
  if (params.telephone) body.telephone = params.telephone;
  if (params.streetAddress) body.street_address = params.streetAddress;

  const res = await blDataFetch('/data/v1/listings/find', {
    method: 'POST',
    body: JSON.stringify(body),
  });

  if (!res.ok) {
    const text = await res.text().catch(() => '');
    throw new Error(`BrightLocal createListingFindRequest failed: ${res.status} ${text}`);
  }

  const data = (await res.json()) as { request_id?: string };
  if (!data.request_id) throw new Error('BrightLocal createListingFindRequest: no request_id');
  return data.request_id;
}

export async function fetchListingFindResult(requestId: string): Promise<ListingFindResult> {
  const res = await blDataFetch(`/data/v1/listings/results/${encodeURIComponent(requestId)}`);

  if (!res.ok) {
    const text = await res.text().catch(() => '');
    throw new Error(`BrightLocal fetchListingFindResult failed: ${res.status} ${text}`);
  }

  const data = (await res.json()) as {
    ready?: boolean;
    success?: boolean;
    profile?: {
      title?: string;
      urls?: { profile?: string };
      nap?: { address?: string; telephone?: string };
      is_claimed?: boolean;
      reviews?: { count?: number; rating?: number };
      photos?: { count?: number };
      categories?: string[];
    };
  };

  return {
    ready: data.ready ?? false,
    success: data.success ?? false,
    profile: data.profile ?? {},
  };
}

// ─── Citations (Management API — pending Harry's response on Data API equiv.) ─

export interface BLCitationResult {
  directory: string;
  listed: boolean;
  napMatch: boolean;
  listingUrl: string | null;
  napDetail?: {
    nameMatch: boolean;
    addressMatch: boolean;
    phoneMatch: boolean;
    listedName?: string;
    listedAddress?: string;
    listedPhone?: string;
  };
}

export async function fetchCitations(campaignId: string): Promise<BLCitationResult[]> {
  const apiKey = config.brightlocal.apiKey;
  assertApiKey(apiKey);

  const res = await blFetch(`/v4/citations/get-latest?campaign_id=${encodeURIComponent(campaignId)}`, apiKey);

  if (!res.ok) {
    const body = await res.text();
    throw new Error(`BrightLocal fetchCitations failed: ${res.status} ${body}`);
  }

  const data = (await res.json()) as { response?: { citations?: Array<{ directory: string; listed: boolean; nap_match: boolean; listing_url: string | null; nap_detail?: { name_match?: boolean; address_match?: boolean; phone_match?: boolean; listed_name?: string; listed_address?: string; listed_phone?: string } }> } };
  const citations = data?.response?.citations ?? [];

  return citations.map((c) => ({
    directory: c.directory,
    listed: c.listed,
    napMatch: c.nap_match,
    listingUrl: c.listing_url,
    napDetail: c.nap_detail ? {
      nameMatch: c.nap_detail.name_match ?? true,
      addressMatch: c.nap_detail.address_match ?? true,
      phoneMatch: c.nap_detail.phone_match ?? true,
      listedName: c.nap_detail.listed_name,
      listedAddress: c.nap_detail.listed_address,
      listedPhone: c.nap_detail.listed_phone,
    } : undefined,
  }));
}

// ─── Local Search Audit (Management API — pending Harry's response) ───────────

export async function createAuditReport(campaignId: string): Promise<{ reportId: string }> {
  const apiKey = config.brightlocal.apiKey;
  assertApiKey(apiKey);
  const res = await blFetch('/v4/lscu/create', apiKey, {
    method: 'POST',
    body: JSON.stringify({ campaign_id: campaignId }),
  });
  if (!res.ok) {
    const body = await res.text();
    throw new Error(`BrightLocal createAuditReport failed: ${res.status} ${body}`);
  }
  const data = (await res.json()) as { response?: { report_id?: string } };
  const reportId = data?.response?.report_id;
  if (!reportId) throw new Error('BrightLocal createAuditReport: no report_id in response');
  return { reportId };
}

export interface BLAuditResult {
  status: 'processing' | 'complete' | 'failed';
  scores?: { nap: number; citations: number; reviews: number; google: number; composite: number };
  recommendations?: string[];
  raw?: unknown;
}

export async function pollAuditReport(reportId: string): Promise<BLAuditResult> {
  const apiKey = config.brightlocal.apiKey;
  assertApiKey(apiKey);
  const res = await blFetch(`/v4/lscu/get?report_id=${encodeURIComponent(reportId)}`, apiKey);
  if (!res.ok) {
    const body = await res.text();
    throw new Error(`BrightLocal pollAuditReport failed: ${res.status} ${body}`);
  }
  const data = (await res.json()) as {
    response?: {
      status?: string;
      nap_score?: number;
      citation_score?: number;
      review_score?: number;
      google_score?: number;
      composite_score?: number;
      recommendations?: string[];
      report_data?: unknown;
    };
  };
  const r = data?.response;
  if (!r) return { status: 'failed' };
  const statusMap: Record<string, BLAuditResult['status']> = { complete: 'complete', failed: 'failed' };
  const status = statusMap[r.status ?? ''] ?? 'processing';
  if (status !== 'complete') return { status };
  return {
    status: 'complete',
    scores: {
      nap: r.nap_score ?? 0,
      citations: r.citation_score ?? 0,
      reviews: r.review_score ?? 0,
      google: r.google_score ?? 0,
      composite: r.composite_score ?? 0,
    },
    recommendations: r.recommendations ?? [],
    raw: r.report_data,
  };
}

// ─── Reputation Manager (Management API — pending Harry's response) ────────────

export interface BLReview {
  blReviewId: string;
  platform: string;
  authorName: string;
  rating: number;
  body: string;
  reviewDate: string;
  replied: boolean;
  replyText?: string;
}

export async function fetchReputationReviews(
  campaignId: string,
  opts: { page?: number; status?: string } = {},
): Promise<{ reviews: BLReview[]; total: number }> {
  const apiKey = config.brightlocal.apiKey;
  assertApiKey(apiKey);
  const params = new URLSearchParams({ campaign_id: campaignId });
  if (opts.page) params.set('page', String(opts.page));
  if (opts.status) params.set('status', opts.status);
  const res = await blFetch(`/v4/rf/get-reviews?${params.toString()}`, apiKey);
  if (!res.ok) {
    const body = await res.text();
    throw new Error(`BrightLocal fetchReputationReviews failed: ${res.status} ${body}`);
  }
  const data = (await res.json()) as {
    response?: {
      total?: number;
      reviews?: Array<{
        review_id: string;
        platform: string;
        reviewer_name?: string;
        rating: number;
        review_text?: string;
        review_date?: string;
        replied?: boolean;
        reply_text?: string;
      }>;
    };
  };
  const reviews = (data?.response?.reviews ?? []).map((r) => ({
    blReviewId: r.review_id,
    platform: r.platform,
    authorName: r.reviewer_name ?? 'Anonymous',
    rating: r.rating,
    body: r.review_text ?? '',
    reviewDate: r.review_date ?? '',
    replied: r.replied ?? false,
    replyText: r.reply_text,
  }));
  return { reviews, total: data?.response?.total ?? reviews.length };
}

// replyToReview() REMOVED (2026-07-14). It POSTed to /v4/rf/reply. BrightLocal, in writing:
// "We don't support Review Response via API." The endpoint we were calling is not a supported
// API and this code could never have worked. Replies to Google publish through EMR —
// see embedmyreviews.service.replyToReview() and POST /api/reviews/:id/publish.

// ─── Locations Management API v1 ─────────────────────────────────────────────
// Base: https://api.brightlocal.com/manage/v1/locations
// Find or auto-create a BL location (integer location_id) for our internal location UUID.
// Used to obtain the location_id required by Citation Builder campaigns.

async function findBlLocationByReference(reference: string, strict = false): Promise<number | null> {
  const res = await blDataFetch(`/manage/v1/locations?query=${encodeURIComponent(reference)}`);
  if (!res.ok) {
    if (strict) throw new Error('Provider location lookup is unreadable');
    return null;
  }
  const data = (await res.json()) as {
    total_count?: number;
    items?: Array<{ location: { location_id: number; location_reference?: string } }>;
  };
  if (strict && (!Array.isArray(data.items) || !Number.isInteger(data.total_count) || data.total_count !== data.items.length
    || data.items.some(item => !item.location || !Number.isInteger(item.location.location_id) || item.location.location_id <= 0 || typeof item.location.location_reference !== 'string'))) {
    throw new Error('Provider location lookup is incomplete or malformed');
  }
  const match = data.items?.find((item) => item.location.location_reference === reference);
  return match?.location.location_id ?? null;
}

export async function findOrProvisionBlLocation(loc: {
  id: string;
  name: string;
  address?: string | null;
  city?: string | null;
  state?: string | null;
  zip?: string | null;
  phone?: string | null;
  website?: string | null;
}, requireNew = false, categoryId?: number): Promise<number> {
  // Our UUID is a valid BL location_reference (letters, numbers, hyphens only)
  const reference = loc.id;

  const existing = await findBlLocationByReference(reference, requireNew);
  if (existing) {
    if (requireNew) throw new Error('Existing provider location requires details review before automation');
    return existing;
  }

  // Validate required fields before attempting to create
  if (!loc.address) throw new Error('Location requires an address to register with BrightLocal');
  if (!loc.phone) throw new Error('Location requires a phone number to register with BrightLocal');
  if (!loc.website) throw new Error('Location requires a website URL to register with BrightLocal');

  const address: Record<string, string> = { address1: loc.address };
  if (loc.city) address.city = loc.city;
  if (loc.state) address.region_code = loc.state;
  if (loc.zip) address.postcode = loc.zip;

  const body: Record<string, unknown> = {
    business_name: loc.name,
    location_reference: reference,
    country: 'USA',
    address,
    telephone: loc.phone,
    // 740 = valid general category in BL management API (confirmed via API)
    business_category_id: categoryId ?? 740,
    urls: { website_url: loc.website },
  };

  const res = await blDataFetch('/manage/v1/locations', {
    method: 'POST',
    signal: AbortSignal.timeout(30000),
    body: JSON.stringify(body),
  }, !requireNew);
  if (!res.ok) {
    const text = await res.text().catch(() => '');
    throw new Error(`BrightLocal createBlLocation failed: ${res.status} ${text}`);
  }
  const data = (await res.json()) as { location_id?: number };
  if (!data.location_id) throw new Error('BrightLocal createBlLocation: no location_id in response');
  return data.location_id;
}

// ─── Citation Builder (Management API v1) ────────────────────────────────────
// Base: https://api.brightlocal.com/manage/v1/citation-builder
// Auth: x-api-key (same key as blDataFetch)
// Cost: credits deducted at Confirm step — cb10=$2/site, cb15=$2/site, ..., cb100=$2/site
//       Aggregator publishers: $30 each (dataaxle, neustar, foursquare, gpsnetwork, ypnetwork)
// Docs: https://developer.brightlocal.com/docs/management-apis/agjq3z0pfs6nk-citation-builder
//
// Flow:
//   1. createCbCampaign(blLocationId) → campaign_id
//   2. poll getCbCampaignLookup(campaign_id) until lookup_status === 'complete'
//   3. Present lookup citations to user; user picks package + domains + publishers
//   4. confirmCbCampaign(campaign_id, { packageId, citations, publishers, ... })
//   5. Track via getCbCampaign(campaign_id)

export type CbPackageId = 'cb0' | 'cb10' | 'cb15' | 'cb25' | 'cb30' | 'cb50' | 'cb75' | 'cb100';
export type CbPublisher = 'dataaxle' | 'neustar' | 'foursquare' | 'gpsnetwork' | 'ypnetwork' | 'locafynetwork';

export interface CbLookupCitation {
  domain: string;
  profileUrl: string;
  nap: { name?: string; address?: string; phone?: string; postcode?: string };
}

export interface CbLookupResult {
  lookupStatus: 'complete' | 'processing';
  lookupCompletedAt: string | null;
  citations: CbLookupCitation[];
  availableCitations: string[];
}

export interface CbCampaignStatus {
  campaignId: string | number;
  status: string;
  locationId: number;
  safeUnpaidDraft: boolean;
  citations: Array<{
    domain: string;
    status: string;
    listingUrl?: string;
    submittedAt?: string;
    liveAt?: string;
  }>;
}

export async function getCbCredits(): Promise<number> {
  const res = await blDataFetch('/manage/v1/citation-builder/credits');
  if (!res.ok) {
    const text = await res.text().catch(() => '');
    throw new Error(`BrightLocal getCbCredits failed: ${res.status} ${text}`);
  }
  const data = (await res.json()) as { credits?: number };
  return data.credits ?? 0;
}

export async function createCbCampaign(
  blLocationId: number,
  emailAlerts?: { enabled: boolean; addresses?: string[] },
): Promise<string> {
  const body: Record<string, unknown> = { location_id: blLocationId };
  if (emailAlerts) body.email_alerts = emailAlerts;

  const res = await blDataFetch('/manage/v1/citation-builder', {
    method: 'POST',
    body: JSON.stringify(body),
  });
  if (!res.ok) {
    const text = await res.text().catch(() => '');
    // BL returns 400 if the location already has a campaign — find and reuse it
    if (res.status === 400 && text.includes('already has assigned CB campaign')) {
      const existing = await findExistingCbCampaign(blLocationId);
      if (existing) return existing;
    }
    throw new Error(`BrightLocal createCbCampaign failed: ${res.status} ${text}`);
  }
  const data = (await res.json()) as { campaign_id?: number };
  if (!data.campaign_id) throw new Error('BrightLocal createCbCampaign: no campaign_id in response');
  return String(data.campaign_id);
}

async function findExistingCbCampaign(blLocationId: number): Promise<string | null> {
  const res = await blDataFetch(`/manage/v1/citation-builder?location_id=${blLocationId}`);
  if (!res.ok) return null;
  const data = (await res.json()) as { items?: Array<{ campaign_id: number }> };
  const match = data.items?.[0];
  return match ? String(match.campaign_id) : null;
}

export async function getCbCampaignLookup(campaignId: string): Promise<CbLookupResult> {
  const [lookupRes, campaignRes] = await Promise.all([
    blDataFetch(`/manage/v1/citation-builder/${encodeURIComponent(campaignId)}/lookup`),
    blDataFetch(`/manage/v1/citation-builder/${encodeURIComponent(campaignId)}`),
  ]);

  if (!lookupRes.ok) {
    const text = await lookupRes.text().catch(() => '');
    throw new Error(`BrightLocal getCbCampaignLookup failed: ${lookupRes.status} ${text}`);
  }
  const data = (await lookupRes.json()) as {
    lookup_status?: string;
    lookup_completed_at?: string;
    citations?: Array<{
      domain?: string;
      profile_url?: string;
      nap?: { name?: string; address?: string; phone?: string; postcode?: string };
    }>;
  };

  let availableCitations: string[] = [];
  if (campaignRes.ok) {
    const campaign = (await campaignRes.json()) as {
      campaign_id?: number; available_citations?: string[];
    };
    if (String(campaign.campaign_id) === String(campaignId)) availableCitations = campaign.available_citations ?? [];
  }

  return {
    lookupStatus: (data.lookup_status as 'complete' | 'processing') ?? 'processing',
    lookupCompletedAt: data.lookup_completed_at ?? null,
    citations: (data.citations ?? []).map((c) => ({
      domain: c.domain ?? '',
      profileUrl: c.profile_url ?? '',
      nap: c.nap ?? {},
    })),
    availableCitations,
  };
}

export async function confirmCbCampaign(
  campaignId: string,
  opts: {
    packageId: CbPackageId;
    citations: string[];
    publishers: CbPublisher[];
    autoSelect?: boolean;
    removeDuplicates?: boolean;
    notes?: string;
    express?: boolean;
  },
): Promise<void> {
  const res = await blDataFetch(`/manage/v1/citation-builder/${encodeURIComponent(campaignId)}/confirm`, {
    method: 'PUT',
    signal: AbortSignal.timeout(30000),
    body: JSON.stringify({
      package_id: opts.packageId,
      citations: opts.citations,
      publishers: opts.publishers,
      auto_select: opts.autoSelect ?? false,
      remove_duplicates: opts.removeDuplicates ?? false,
      notes: opts.notes,
      express: opts.express ?? false,
    }),
  }, false); // A paid request is never automatically retried, including HTTP 429.
  if (!res.ok) {
    const text = await res.text().catch(() => '');
    throw new Error(`BrightLocal confirmCbCampaign failed: ${res.status} ${text}`);
  }
}

/** Exact category labels only: the search endpoint ranks fuzzy matches, which
 * must not silently assign an unrelated industry to an automated order. */
export async function getExactBlBusinessCategory(industry: string): Promise<number | null> {
  const response = await blDataFetch(`/manage/v1/business-categories/USA?query=${encodeURIComponent(industry)}`);
  if (!response.ok) throw new Error('Business category lookup unavailable');
  const data = await response.json() as { items?: Array<{ id?: number; name?: string }> };
  const matches = (data.items ?? []).filter(category => category.name?.trim().toLowerCase() === industry.trim().toLowerCase() && Number.isInteger(category.id) && category.id! > 0);
  return matches.length === 1 ? matches[0].id! : null;
}

interface CbCampaignResponse {
  campaign_id?: number;
  location_id?: number;
  campaigns?: Array<{ campaign_id?: string; status?: string; paid?: boolean; citations_ordered?: number;
    publishers?: unknown[]; citations?: Array<{ domain?: string; status?: string; profile_url?: string }> }>;
}

/** Documented Management API response: order status and citations are nested
 * in campaigns[], never top-level. No credentials or notes are returned. */
export function parseCbCampaign(data: CbCampaignResponse, campaignId: string): CbCampaignStatus {
  const orders = data.campaigns ?? [];
  const primary = orders.find(order => String(order.campaign_id) === String(data.campaign_id));
  const safeUnpaidDraft = orders.length === 1 && !!primary && primary.paid === false && primary.status === 'saved'
    && primary.citations_ordered === 0 && Array.isArray(primary.citations) && primary.citations.length === 0
    && Array.isArray(primary.publishers) && primary.publishers.length === 0;
  return { campaignId: data.campaign_id ?? campaignId, locationId: data.location_id ?? 0,
    status: primary?.status ?? 'unknown', safeUnpaidDraft,
    citations: orders.flatMap(order => (order.citations ?? []).map(citation => ({
      domain: citation.domain ?? '', status: citation.status ?? '', listingUrl: citation.profile_url,
    }))),
  };
}

export async function getCbCampaign(campaignId: string, page = 1): Promise<CbCampaignStatus> {
  const res = await blDataFetch(
    `/manage/v1/citation-builder/${encodeURIComponent(campaignId)}?page=${page}`,
  );
  if (!res.ok) {
    const text = await res.text().catch(() => '');
    throw new Error(`BrightLocal getCbCampaign failed: ${res.status} ${text}`);
  }
  return parseCbCampaign(await res.json() as CbCampaignResponse, campaignId);
}
