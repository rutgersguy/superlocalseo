import { createHash } from 'crypto';
import type { Knex } from 'knex';
import { db } from '../db/connection';

type BusinessRow = Record<string, unknown>;
export function listingDetailsSnapshot(location: BusinessRow, client: BusinessRow) {
  const value = (key: string) => typeof location[key] === 'string' ? (location[key] as string).trim() : '';
  return {
    name: value('name'), address: value('address'), city: value('city'), state: value('state'), zip: value('zip'),
    phone: value('phone'), website: value('website'), industry: String(client.industry ?? '').trim(),
    serviceArea: Array.isArray(location.service_area) ? location.service_area : [],
  };
}
export type ListingDetails = ReturnType<typeof listingDetailsSnapshot>;
export function listingDetailsHash(details: ListingDetails): string {
  return createHash('sha256').update(JSON.stringify(details)).digest('hex');
}
export function confirmationIsCurrent(confirmation: BusinessRow | undefined, location: BusinessRow, client: BusinessRow): boolean {
  return !!confirmation && confirmation.details_hash === listingDetailsHash(listingDetailsSnapshot(location, client));
}
export function listingError(message: string, status = 409): never {
  throw Object.assign(new Error(message), { status, code: 'LISTING_CONFIRMATION' });
}

export async function requireCurrentListingConfirmation(query: Knex | Knex.Transaction, client: BusinessRow, location: BusinessRow, expectedHash: string): Promise<void> {
  const confirmation = await query('citation_listing_confirmations').where({ location_id: location.id, client_id: client.id }).first();
  if (!confirmationIsCurrent(confirmation, location, client) || confirmation?.details_hash !== expectedHash) {
    listingError('Your business details changed. The owner must review and confirm them again.');
  }
}

export async function confirmListingDetails(clientId: string, locationId: string, actorId: string, expectedHash: string): Promise<void> {
  await db.transaction(async trx => {
    const client = await trx('clients').where({ id: clientId, user_id: actorId }).forUpdate().first();
    if (!client) listingError('Only the account owner can confirm business details.', 403);
    const location = await trx('active_locations as locations').where({ id: locationId, client_id: clientId }).forUpdate().first();
    if (!location) listingError('Location not found.', 404);
    const details = listingDetailsSnapshot(location, client);
    if (listingDetailsHash(details) !== expectedHash) listingError('Your business details changed. Reload and review them before confirming.');
    if (![details.name, details.phone, details.website, details.industry].every(Boolean)) listingError('Add your business name, phone, website and industry in Settings before confirming.', 422);
    if (!details.address && !details.serviceArea.length) listingError('Add your address or service area in Settings before confirming.', 422);
    const prior = await trx('citation_listing_confirmations').where({ location_id: locationId }).first();
    if (prior?.details_hash === expectedHash) return;
    const saved = { location_id: locationId, client_id: clientId, confirmed_by: actorId, confirmed_at: new Date(), details_snapshot: JSON.stringify(details), details_hash: expectedHash };
    await trx('citation_listing_confirmations').insert(saved).onConflict('location_id').merge(saved);
    await trx('citation_listing_events').insert({ location_id: locationId, client_id: clientId, actor: `owner:${actorId}`, event: 'details_confirmed', evidence: JSON.stringify({ detailsHash: expectedHash, snapshot: details }) });
  });
}

export async function getListingDetailsReminder(locationId: string, clientId: string): Promise<{ waitingCustomer: boolean; since: Date | null }> {
  const [location, client, confirmation, automation, order] = await Promise.all([
    db('active_locations as locations').where({ id: locationId, client_id: clientId }).first(),
    db('clients').where({ id: clientId }).first(),
    db('citation_listing_confirmations').where({ location_id: locationId, client_id: clientId }).first(),
    db('citation_listing_automation').where({ location_id: locationId, client_id: clientId }).first(),
    db('citation_orders').where({ location_id: locationId, client_id: clientId }).first(),
  ]);
  const waitingCustomer = !!location && !!client && client.product_line === 'pro' && client.subscription_status === 'active'
    && !!automation?.paid_verified_at && automation.status === 'details_required' && !order && !confirmationIsCurrent(confirmation, location, client);
  return { waitingCustomer, since: waitingCustomer ? new Date(automation.state_since) : null };
}
