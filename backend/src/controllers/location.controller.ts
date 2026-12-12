import { resolveLocationPlace } from '../services/location-place';
import { ensureInitialScans } from '../services/initial_scans';
import { Request, Response, NextFunction } from 'express';
import { z } from 'zod';
import { db } from '../db/connection';
import { ok, created, noContent, notFound, err } from '../utils/response';
import { removeLocationFromSubscription, syncPaidSubscription } from '../services/stripe.service';
import { getIndustryKeywords } from '../config/industry.config';
import { geocodeAddress } from '../services/geocode.service';
import { getAggregatedSearchVolumes } from '../services/dataforseo.service';
import { logger } from '../utils/logger';

async function seedDefaultKeywords(
  locationId: string,
  businessName: string,
  industry?: string | null,
  city?: string | null,
): Promise<void> {
  const industryKeywords = getIndustryKeywords(industry, city);
  // Industry keywords first; fall back to brand-name seeds if none available.
  const defaults = industryKeywords.length > 0
    ? industryKeywords.slice(0, 5)
    : [businessName.toLowerCase(), `${businessName.toLowerCase()} near me`];

  for (const keyword of defaults) {
    const exists = await db('keywords').where({ location_id: locationId, keyword }).first();
    if (!exists) {
      await db('keywords').insert({
        location_id: locationId,
        keyword,
        created_at: new Date(),
        updated_at: new Date(),
      });
    }
  }
}

// How many locations are included in each tier before extra charges apply
const INCLUDED_PER_TIER: Record<number, number> = { 1: 1, 2: 3, 3: Infinity };

export const locationSchema = z.object({
  name: z.string().trim()
    .min(1, 'Location name is required — use a descriptive label like "Main Office" or "Downtown Branch"')
    .max(255, 'Location name is too long (max 255 characters)'),
  address: z.string().optional(),
  city: z.string().optional(),
  state: z.string().optional(),
  zip: z.string().optional(),
  phone: z.string().optional(),
  website: z.string()
    .url('Enter a full website URL including https:// (e.g. https://yoursite.com) — this is used for citation matching and rank tracking')
    .optional()
    .or(z.literal('')),
  googlePlaceId: z.string().regex(/^[A-Za-z0-9_-]{5,255}$/, 'Enter a Google place ID, not a URL').optional().or(z.literal('')),
  brightlocalCampaignId: z.string().max(100).optional().or(z.literal('')),
  serviceArea: z.array(
    z.string().trim().min(1).max(100, 'City name is too long (max 100 characters)'),
  ).max(20, 'You can add up to 20 service area cities per location').optional(),
});

export const locationPatchSchema = locationSchema.partial();

type LocationBody = z.infer<typeof locationSchema>;

function formatLocation(l: Record<string, unknown>) {
  return {
    id: l.id,
    clientId: l.client_id,
    name: l.name,
    address: l.address,
    city: l.city,
    state: l.state,
    zip: l.zip,
    phone: l.phone,
    website: l.website,
    lat: l.lat != null ? Number(l.lat) : null,
    lng: l.lng != null ? Number(l.lng) : null,
    isPrimary: l.is_primary,
    brightlocalCampaignId: l.brightlocal_campaign_id,
    // Needed by the QR-code review-URL auto-fill. It was never serialised, so
    // even once the dropdown was populated the auto-fill could not fire (#155).
    googlePlaceId: l.google_place_id ?? null,
    serviceArea: (l.service_area as string[]) ?? [],
    createdAt: l.created_at,
  };
}

export async function list(req: Request, res: Response, next: NextFunction): Promise<void> {
  try {
    const locations = await db('active_locations as locations').where({ client_id: req.clientId }).orderBy('is_primary', 'desc').orderBy('created_at', 'asc');
    ok(res, locations.map(formatLocation));
  } catch (e) {
    next(e);
  }
}

export async function create(req: Request, res: Response, next: NextFunction): Promise<void> {
  try {
    const body = req.body as LocationBody;
    const client = req.client;

    // Purchasing capacity is a separate preview/confirm action in Billing.
    // Lock the client so two requests cannot both consume the last paid slot.
    const location = await db.transaction(async trx => {
      const current = await trx('clients').where({ id: req.clientId }).forUpdate().first();
      if (await trx('billing_changes').where({ client_id: req.clientId }).whereIn('status', ['confirming', 'payment_required']).first()) throw Object.assign(new Error('Finish the pending billing change before editing locations.'), { status: 409 });
      const count = await trx('active_locations as locations').where({ client_id: req.clientId }).count('id as cnt').first();
      const existingCount = Number(count?.cnt ?? 0);
      if (existingCount >= (current.locations_limit ?? 1)) {
        throw Object.assign(new Error(current.product_line === 'lite'
          ? 'Upgrade to Pro in Settings > Billing before adding another location.'
          : 'Add location capacity in Settings > Billing before creating another location.'), { status: 409, code: 'LOCATION_LIMIT' });
      }
      const isPrimary = existingCount === 0;
    const [location] = await trx('active_locations as locations').insert({
      client_id: req.clientId,
      name: body.name,
      address: body.address ?? null,
      city: body.city ?? null,
      state: body.state ?? null,
      zip: body.zip ?? null,
      phone: body.phone ?? null,
      website: body.website ?? null,
      google_place_id: body.googlePlaceId || null,
      brightlocal_campaign_id: body.brightlocalCampaignId || null,
      service_area: JSON.stringify(body.serviceArea ?? []),
      is_primary: isPrimary,
      created_at: new Date(),
      updated_at: new Date(),
    }).returning('*');

      return location;
    });

    // Seed starter keywords so the rankings job has something to query on first run.
    const industry = (req.client as Record<string, unknown>)?.industry as string | null;
    await seedDefaultKeywords(
      (location as Record<string, unknown>).id as string,
      body.name,
      industry,
      body.city ?? null,
    );

    // Auto-geocode in background — non-fatal if it fails.
    void geocodeAndSave((location as Record<string, unknown>).id as string, body.address, body.city, body.state, body.zip);

    if (!location.google_place_id) location.google_place_id = await resolveLocationPlace(location.id as string);
    await ensureInitialScans(req.clientId, location.id as string);
    created(res, formatLocation(location as Record<string, unknown>));
  } catch (e) {
    next(e);
  }
}

export async function update(req: Request, res: Response, next: NextFunction): Promise<void> {
  try {
    const { id } = req.params;
    const body = req.body as Partial<LocationBody>;

    const location = await db('active_locations as locations').where({ id, client_id: req.clientId }).first();
    if (!location) { notFound(res, 'Location not found'); return; }

    const updates: Record<string, unknown> = { updated_at: new Date() };
    if (body.name !== undefined) updates.name = body.name;
    if (body.address !== undefined) updates.address = body.address;
    if (body.city !== undefined) updates.city = body.city;
    if (body.state !== undefined) updates.state = body.state;
    if (body.zip !== undefined) updates.zip = body.zip;
    if (body.phone !== undefined) updates.phone = body.phone;
    if (body.website !== undefined) updates.website = body.website;
    if (body.googlePlaceId !== undefined) updates.google_place_id = body.googlePlaceId || null;
    else if (['name', 'address', 'city', 'state', 'zip', 'phone', 'website'].some(f => body[f as keyof typeof body] !== undefined && body[f as keyof typeof body] !== location[f])) updates.google_place_id = null;
    if (body.brightlocalCampaignId !== undefined) updates.brightlocal_campaign_id = body.brightlocalCampaignId || null;
    // Do not start a map at the previous address while re-geocoding the new one.
    if (['address', 'city', 'state', 'zip'].some(f => body[f as keyof typeof body] !== undefined)) { updates.lat = null; updates.lng = null; }
    const serviceAreaChanged = body.serviceArea !== undefined;
    if (serviceAreaChanged) updates.service_area = JSON.stringify(body.serviceArea);

    const [updated] = await db('active_locations as locations').where({ id }).update(updates).returning('*') as Array<Record<string, unknown>>;

    // Re-geocode whenever lat/lng are missing or an address field changed.
    const addressChanged = ['address', 'city', 'state', 'zip'].some((f) => body[f as keyof typeof body] !== undefined);
    if (addressChanged || updated.lat == null) {
      const row = updated;
      void geocodeAndSave(id, row.address as string | null, row.city as string | null, row.state as string | null, row.zip as string | null);
    }

    // Re-fetch search volumes for all keywords when service area changes
    if (serviceAreaChanged) {
      void (async () => {
        try {
          const keywords = await db('keywords').where({ location_id: id }).select('id', 'keyword');
          if (keywords.length === 0) return;
          const serviceArea = (updated.service_area as string[]) ?? [];
          const volumes = await getAggregatedSearchVolumes(
            keywords.map((k) => k.keyword as string),
            serviceArea,
            updated.city as string | null,
            updated.state as string | null,
          );
          for (const v of volumes) {
            if (v.monthlySearchVolume != null) {
              const kw = keywords.find((k) => (k.keyword as string).toLowerCase() === v.keyword.toLowerCase());
              if (kw) {
                await db('keywords').where({ id: kw.id }).update({ monthly_search_volume: v.monthlySearchVolume, updated_at: new Date() });
              }
            }
          }
          logger.info('Refreshed search volumes after service area change', { locationId: id, keywords: keywords.length });
        } catch (e) {
          logger.error('Failed to refresh volumes after service area change', { locationId: id, error: (e as Error).message });
        }
      })();
    }

    if (!updated.google_place_id && body.googlePlaceId !== '') updated.google_place_id = await resolveLocationPlace(id);
    await ensureInitialScans(req.clientId, id);
    ok(res, formatLocation(updated));
  } catch (e) {
    next(e);
  }
}

// Repurposed: seeds default keywords for locations that have none (e.g. locations
// created before this migration, or locations where keywords were deleted).
export async function provision(req: Request, res: Response, next: NextFunction): Promise<void> {
  try {
    const { id } = req.params;
    const location = await db('active_locations as locations').where({ id, client_id: req.clientId }).first();
    if (!location) { notFound(res, 'Location not found'); return; }

    const countRow = await db('keywords').where({ location_id: id }).count('id as cnt').first();
    const count = parseInt(String((countRow as Record<string, unknown>)?.cnt ?? 0), 10);

    if (count > 0) {
      ok(res, { seeded: false, keywordCount: count });
      return;
    }

    const clientRow = await db('clients').where({ id: req.clientId }).first();
    const industry = (clientRow as Record<string, unknown> | undefined)?.industry as string | null;
    await seedDefaultKeywords(id, location.name as string, industry, location.city as string | null);
    const newCountRow = await db('keywords').where({ location_id: id }).count('id as cnt').first();
    const newCount = parseInt(String((newCountRow as Record<string, unknown>)?.cnt ?? 0), 10);
    logger.info('Default keywords seeded for location', { locationId: id, count: newCount });
    ok(res, { seeded: true, keywordCount: newCount });
  } catch (e) {
    next(e);
  }
}

async function geocodeAndSave(
  locationId: string,
  address: string | null | undefined,
  city: string | null | undefined,
  state: string | null | undefined,
  zip: string | null | undefined,
): Promise<void> {
  const coords = await geocodeAddress(address, city, state, zip);
  if (!coords) return;
  // A slow response for the old address must not overwrite a more recent edit.
  const saved = await db('active_locations as locations').where({ id: locationId })
    .whereRaw("COALESCE(address, '') = ? AND COALESCE(city, '') = ? AND COALESCE(state, '') = ? AND COALESCE(zip, '') = ?", [address ?? '', city ?? '', state ?? '', zip ?? ''])
    .update({ lat: coords.lat, lng: coords.lng }).catch((e) =>
    logger.warn('Failed to save geocoded coordinates', { locationId, error: (e as Error).message }),
  );
  if (!saved) return;
  logger.info('Location geocoded', { locationId, lat: coords.lat, lng: coords.lng });
}

export async function remove(req: Request, res: Response, next: NextFunction): Promise<void> {
  try {
    const { id } = req.params;
    const client = req.client;

    const location = await db('active_locations as locations').where({ id, client_id: req.clientId }).first();
    if (!location) { notFound(res, 'Location not found'); return; }

    const totalCountRow = await db('active_locations as locations').where({ client_id: req.clientId }).count('id as cnt').first();
    const totalCount = parseInt(String((totalCountRow as Record<string, unknown>)?.cnt ?? 0), 10);

    // Prevent deleting the primary location if it's the only one
    if (location.is_primary && totalCount <= 1) {
      err(res, 'Cannot delete the only location', 400, 'CANNOT_DELETE_ONLY_LOCATION');
      return;
    }

    await db.transaction(async trx => {
      const current = await trx('clients').where({ id: req.clientId }).forUpdate().first();
      if (await trx('billing_changes').where({ client_id: req.clientId }).whereIn('status', ['confirming', 'payment_required']).first()) throw Object.assign(new Error('Finish the pending billing change before editing locations.'), { status: 409 });
      const target = await trx('active_locations as locations').where({ id, client_id: req.clientId }).first();
      if (!target) return;
      const count = await trx('active_locations as locations').where({ client_id: req.clientId }).count('id as cnt').first();
      if (Number(count?.cnt ?? 0) <= 1) throw Object.assign(new Error('Cannot delete the only location'), { status: 400 });
      if (current.stripe_subscription_id && current.product_line === 'pro' && current.locations_limit > 1) {
        await removeLocationFromSubscription(current.stripe_subscription_id, undefined, `remove-location-${id}`);
        await syncPaidSubscription(current.stripe_subscription_id, trx);
      }
      await trx('active_locations as locations').where({ id }).delete();
    });

    noContent(res);
  } catch (e) {
    next(e);
  }
}

export async function initialScanStatus(req: Request, res: Response, next: NextFunction): Promise<void> {
  try {
    const rows = await db('initial_scans').join('active_locations as locations', 'locations.id', 'initial_scans.location_id')
      .where({ 'initial_scans.client_id': req.clientId, 'locations.client_id': req.clientId })
      .select('initial_scans.location_id as locationId', 'locations.name as locationName', 'step', 'status', 'reason', 'started_at as startedAt', 'completed_at as completedAt', 'initial_scans.updated_at as updatedAt');
    ok(res, rows.map(r => r.status === 'running' && new Date(r.startedAt).getTime() < Date.now() - 20 * 60 * 1000
      ? { ...r, status: 'needs_attention', reason: 'The scan is taking longer than expected. Support should check it before retrying.' } : r));
  } catch (e) { next(e); }
}
