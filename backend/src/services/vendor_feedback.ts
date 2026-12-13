import type { Knex } from 'knex';
import type { ProviderRoute } from './provider_routing';

type Fields = Record<string, string | number | boolean | null>;
type Snapshot = { id: string; version: string; createdAt: string | null; fields: Fields; partialName?: string | null };
export type FeedbackDelivery = 'inserted' | 'updated' | 'duplicate_or_stale' | 'legacy_baselined' | 'legacy_needs_reconciliation' | 'binding_mismatch' | 'invalid';
const own = (value: Record<string, unknown>, key: string) => Object.prototype.hasOwnProperty.call(value, key);
const sourceFields = ['contact_name', 'contact_email', 'contact_phone', 'rating', 'message'];

/** Require a real calendar instant with an explicit timezone, retaining PostgreSQL microseconds. */
function timestamp(value: unknown, now: Date): string | null {
  if (typeof value !== 'string') return null;
  const parts = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})(?:\.\d{1,6})?(Z|[+-]\d{2}:\d{2})$/.exec(value);
  if (!parts) return null;
  const [, year, month, day, hour, minute, second, zone] = parts;
  if (+year < 1970 || +month < 1 || +month > 12 || +day < 1 || +day > new Date(Date.UTC(+year, +month, 0)).getUTCDate()
    || +hour > 23 || +minute > 59 || +second > 59
    || (zone !== 'Z' && (+zone.slice(1, 3) > 23 || +zone.slice(4) > 59))) return null;
  const millis = Date.parse(value);
  return Number.isFinite(millis) && millis <= now.getTime() + 5 * 60_000 ? value : null;
}

function identifier(value: unknown): string | null {
  if (typeof value === 'number') return Number.isSafeInteger(value) && value > 0 ? String(value) : null;
  return typeof value === 'string' && value.trim() === value && value.length > 0 && value.length <= 255 ? value : null;
}

function instantMicros(value: string): bigint {
  const fraction = /\.(\d+)(?:Z|[+-])/.exec(value)?.[1] ?? '';
  return BigInt(Date.parse(value)) * 1000n + BigInt(fraction.padEnd(6, '0').slice(3));
}

function normalize(data: Record<string, unknown>, now: Date): Snapshot | null {
  const id = identifier(data.id);
  const version = timestamp(data.updated_at, now);
  const createdAt = own(data, 'created_at') ? timestamp(data.created_at, now) : null;
  if (!id || id.startsWith('native:') || !version || (own(data, 'created_at') && !createdAt)
    || (createdAt && instantMicros(createdAt) > instantMicros(version))) return null;
  const fields: Fields = {};
  let partialName: string | null | undefined;
  for (const [input, output, limit] of [
    ['author', 'contact_name', 255], ['email', 'contact_email', 255], ['phone', 'contact_phone', 100], ['message', 'message', 100_000],
    ['reply_message', 'vendor_reply_message', 100_000], ['source', 'vendor_source', 100], ['source_name', 'vendor_source_name', 255],
  ] as const) {
    if (!own(data, input)) continue;
    const value = data[input];
    if (value !== null && (typeof value !== 'string' || value.length > limit)) return null;
    fields[output] = value as string | null;
  }
  // Legacy first/last-only submissions can create a name, but a partial pair cannot
  // safely replace an existing full name or establish a complete legacy baseline.
  if (!own(data, 'author') && (own(data, 'first_name') || own(data, 'last_name'))) {
    const names = ['first_name', 'last_name'].filter(key => own(data, key)).map(key => data[key]);
    if (names.some(value => value !== null && typeof value !== 'string')) return null;
    const name = names.filter(Boolean).join(' ') || null;
    if (name && name.length > 255) return null;
    if (own(data, 'first_name') && own(data, 'last_name')) fields.contact_name = name;
    else partialName = name;
  }
  if (own(data, 'campaign_id')) {
    const campaignId = data.campaign_id === null ? null : identifier(data.campaign_id);
    if (data.campaign_id !== null && !campaignId) return null;
    fields.campaign_id = campaignId;
  }
  if (own(data, 'rating')) {
    if (data.rating !== null && (typeof data.rating !== 'number' || !Number.isInteger(data.rating) || data.rating < 1 || data.rating > 5)) return null;
    fields.rating = data.rating as number | null;
  }
  if (own(data, 'replied')) {
    if (data.replied !== null && typeof data.replied !== 'boolean') return null;
    fields.vendor_replied = data.replied as boolean | null;
  }
  if (own(data, 'reply_published_on')) {
    const date = data.reply_published_on === null ? null : timestamp(data.reply_published_on, now);
    if (data.reply_published_on !== null && !date) return null;
    fields.vendor_reply_published_at = date;
  }
  return Object.keys(fields).length ? { id, version, createdAt, fields, partialName } : null;
}

/** Called inside withProviderRoute's transaction, which serializes first inserts and mapping changes. */
export async function applyVendorFeedback(trx: Knex.Transaction, route: ProviderRoute, data: Record<string, unknown>, envelope: Record<string, unknown>, now = new Date()): Promise<FeedbackDelivery> {
  if (!data || typeof data !== 'object' || Array.isArray(data)) return 'invalid';
  // Validate both copies instead of letting a correct envelope hide a foreign nested payload.
  for (const [key, expected] of [['organization_id', route.organizationId], ['location_id', route.providerLocationId]] as const) {
    if (!own(envelope, key) && !own(data, key)) return 'invalid';
    for (const value of [envelope, data]) if (own(value, key) && String(value[key]) !== expected) return 'binding_mismatch';
  }
  const snapshot = normalize(data, now);
  if (!snapshot) return 'invalid';
  const existing = await trx('private_feedback').where({ emr_feedback_id: snapshot.id }).forUpdate().first();
  const provenance = { vendor_updated_at: snapshot.version, vendor_organization_id: route.organizationId, vendor_location_id: route.providerLocationId };
  if (!existing) {
    // Do not create empty records from reply-only or metadata-only notifications.
    if (!own(snapshot.fields, 'message') && !own(snapshot.fields, 'rating')) return 'invalid';
    await trx('private_feedback').insert({
      client_id: route.clientId, location_id: route.localLocationId, emr_feedback_id: snapshot.id, source: 'emr',
      received_at: snapshot.createdAt ?? now, contact_name: snapshot.partialName ?? null, ...snapshot.fields, ...provenance,
    });
    return 'inserted';
  }
  if (existing.source !== 'emr' || existing.client_id !== route.clientId || existing.location_id !== route.localLocationId
    || (existing.vendor_organization_id !== null && existing.vendor_organization_id !== route.organizationId)
    || (existing.vendor_location_id !== null && existing.vendor_location_id !== route.providerLocationId)
    || (existing.vendor_updated_at && (!existing.vendor_organization_id || !existing.vendor_location_id))) return 'binding_mismatch';

  if (!existing.vendor_updated_at) {
    // A local receipt/update time is not a vendor version. Only an identical, complete
    // snapshot can anchor a legacy row; mismatches need authoritative reconciliation.
    if (!snapshot.createdAt || !sourceFields.every(key => own(snapshot.fields, key) && snapshot.fields[key] === existing[key])
      || (snapshot.fields.campaign_id ?? null) !== existing.campaign_id) return 'legacy_needs_reconciliation';
    const matched = await trx('private_feedback').where({ id: existing.id, received_at: snapshot.createdAt }).update(provenance);
    return matched ? 'legacy_baselined' : 'legacy_needs_reconciliation';
  }
  // SQL compares full timestamp precision, unlike pg's JavaScript Date projection.
  // Equal timestamps (including conflicting content) are deliberately first-wins.
  const changed = await trx('private_feedback').where({ id: existing.id, source: 'emr', client_id: route.clientId, location_id: route.localLocationId })
    .where('vendor_updated_at', '<', snapshot.version)
    .update({ ...snapshot.fields, ...provenance, updated_at: now });
  return changed ? 'updated' : 'duplicate_or_stale';
}
