import request from 'supertest';
import { randomUUID } from 'crypto';
import app from '../app';
import { db } from '../db/connection';
import { signAccessToken } from '../utils/jwt';
import { stripe } from '../services/stripe.service';
import * as provider from '../services/brightlocal.service';
import { confirmListingDetails, getListingDetailsReminder, listingDetailsHash, listingDetailsSnapshot } from '../services/listing_confirmation.service';
import { decideListingDirectories } from '../services/listing_decision.service';
import { processInitialListingAutomation } from '../jobs/initial_listings.job';
import { submitInitialListings } from '../services/citation_submission.service';

jest.mock('../services/brightlocal.service', () => ({ createCbCampaign: jest.fn(), findOrProvisionBlLocation: jest.fn(), getCbCampaign: jest.fn(), getCbCampaignLookup: jest.fn(), confirmCbCampaign: jest.fn(), getExactBlBusinessCategory: jest.fn() }));
jest.mock('../services/listing_decision.service', () => ({ ...jest.requireActual('../services/listing_decision.service'), decideListingDirectories: jest.fn() }));
jest.mock('../services/email.service', () => ({ sendVerificationEmail: jest.fn(), sendWelcomeEmail: jest.fn() }));
const ownerId = randomUUID(), viewerId = randomUUID(), adminId = randomUUID(), outsiderId = randomUUID(), clientId = randomUUID(), otherClientId = randomUUID(), locationId = randomUUID();
const token = (id: string) => signAccessToken({ userId: id, role: 'client' });
const subscription = jest.fn(), invoice = jest.fn();
const processJob = () => processInitialListingAutomation({ data: { clientId, locationId } } as any);
const baseLocation = { id: locationId, client_id: clientId, name: 'Listing Test Bakery', address: '10 Main St', city: 'Denver', state: 'CO', zip: '80202', phone: '3035550110', website: 'https://listing-fixture.example', service_area: [] };
let hash: string;
const lookup = { lookupStatus: 'complete', lookupCompletedAt: new Date().toISOString(), availableCitations: ['yelp.com'], citations: [{ domain: 'yelp.com', profileUrl: 'https://www.yelp.com/biz/listing-test-bakery', nap: { name: 'Old Bakery Name', address: '10 Main St', phone: '3035550110' } }] };
const options = { packageId: 'cb10', citations: ['yelp.com'], publishers: [], detailsConfirmed: true };

async function confirmed() { await confirmListingDetails(clientId, locationId, ownerId, hash); }
async function prepared() {
  await confirmed(); await processJob();
  expect((await db('citation_listing_automation').where({ location_id: locationId }).first()).status).toBe('lookup_pending');
  await db('citation_snapshots').insert({ location_id: locationId, directory: 'yelp', verification_status: 'listed', listed: true, nap_match: false, nap_name_match: false, nap_address_match: true, nap_phone_match: true,
    listed_name: 'Old Bakery Name', listed_address: '10 Main St', listed_phone: '3035550110', listing_url: lookup.citations[0].profileUrl, details_hash: hash });
}
describe('owner-confirmed first listing automation', () => {
  beforeAll(async () => {
    Object.assign(stripe, { subscriptions: { retrieve: subscription }, invoices: { retrieve: invoice } });
    await db('users').insert([ownerId, viewerId, adminId, outsiderId].map(id => ({ id, email: `${id}@example.com`, password_hash: 'fixture', role: 'client' })));
    await db('clients').insert([{ id: clientId, user_id: ownerId, business_name: 'Listing Test Bakery', product_line: 'pro', industry: 'Personal Training' }, { id: otherClientId, user_id: outsiderId, business_name: 'Other Tenant', product_line: 'pro' }]);
    await db('team_members').insert([{ client_id: clientId, user_id: viewerId, email: `${viewerId}@example.com`, role: 'viewer', accepted_at: new Date() }, { client_id: clientId, user_id: adminId, email: `${adminId}@example.com`, role: 'admin', accepted_at: new Date() }]);
    await db('locations').insert({ ...baseLocation, service_area: JSON.stringify([]) });
    hash = listingDetailsHash(listingDetailsSnapshot(baseLocation, { industry: 'Personal Training' }));
  });
  beforeEach(async () => {
    jest.clearAllMocks(); process.env.LISTING_PAID_SUBMISSIONS_ENABLED = 'true';
    for (const table of ['citation_orders', 'citation_submissions', 'citation_listing_events', 'citation_listing_confirmations', 'citation_listing_automation', 'citation_snapshots']) await db(table).where({ location_id: locationId }).delete();
    await db('clients').where({ id: clientId }).update({ subscription_status: 'active', stripe_subscription_id: 'sub_listing_fixture', product_line: 'pro', industry: 'Personal Training' });
    await db('locations').where({ id: locationId }).update({ ...baseLocation, service_area: JSON.stringify([]), brightlocal_location_id: null });
    subscription.mockResolvedValue({ id: 'sub_listing_fixture', status: 'active', metadata: { plan: 'pro' }, latest_invoice: 'in_listing_fixture' });
    invoice.mockResolvedValue({ id: 'in_listing_fixture', subscription: 'sub_listing_fixture', paid: true, status: 'paid', amount_paid: 34900, livemode: true });
    (provider.findOrProvisionBlLocation as jest.Mock).mockResolvedValue(258001);
    (provider.getExactBlBusinessCategory as jest.Mock).mockResolvedValue(1234);
    (provider.createCbCampaign as jest.Mock).mockResolvedValue('listing-campaign');
    (provider.getCbCampaign as jest.Mock).mockResolvedValue({ campaignId: 'listing-campaign', locationId: 258001, status: 'saved', safeUnpaidDraft: true, citations: [] });
    (provider.getCbCampaignLookup as jest.Mock).mockResolvedValue(lookup);
    (provider.confirmCbCampaign as jest.Mock).mockResolvedValue(undefined);
    (decideListingDirectories as jest.Mock).mockResolvedValue({ decision: 'submit', domains: ['yelp.com'], reason: 'corroborated_corrections' });
  });
  afterAll(async () => {
    delete process.env.LISTING_PAID_SUBMISSIONS_ENABLED;
    await db('citation_orders').where({ client_id: clientId }).delete();
    await db('citation_listing_confirmations').where({ client_id: clientId }).delete();
    await db('users').whereIn('id', [ownerId, viewerId, adminId, outsiderId]).delete();
  });
  it('returns exact saved details and records owner, time and snapshot once', async () => {
    const setup = await request(app).get('/api/citations/setup').set('Authorization', `Bearer ${token(ownerId)}`);
    expect(setup.status).toBe(200); expect(setup.body.data.locations[0]).toMatchObject({ detailsHash: hash, confirmed: false, details: { name: baseLocation.name, address: baseLocation.address, industry: 'Personal Training' } });
    for (let attempt = 0; attempt < 2; attempt++) expect((await request(app).post('/api/citations/confirm-details').set('Authorization', `Bearer ${token(ownerId)}`).send({ locationId, detailsHash: hash, confirmed: true })).status).toBe(200);
    const row = await db('citation_listing_confirmations').where({ location_id: locationId }).first();
    expect(row).toMatchObject({ confirmed_by: ownerId, details_hash: hash }); expect(row.confirmed_at).toBeTruthy(); expect(row.details_snapshot.name).toBe(baseLocation.name);
    expect(await db('citation_listing_events').where({ location_id: locationId, event: 'details_confirmed' })).toHaveLength(1);
  });
  it('denies viewers spending and owner confirmation; a team admin cannot impersonate the owner', async () => {
    for (const actor of [viewerId, adminId]) expect((await request(app).post('/api/citations/confirm-details').set('Authorization', `Bearer ${token(actor)}`).send({ locationId, detailsHash: hash, confirmed: true })).status).toBe(403);
    const response = await request(app).post('/api/citations/campaign/listing-campaign/confirm').set('Authorization', `Bearer ${token(viewerId)}`).send({ ...options, locationId });
    expect(response.status).toBe(403); expect(provider.confirmCbCampaign).not.toHaveBeenCalled();
    expect((await request(app).post('/api/citations/confirm-details').set('Authorization', `Bearer ${token(outsiderId)}`).send({ locationId, detailsHash: hash, confirmed: true })).status).toBe(404);
  });
  it('scopes campaign lookup/status to the tenant while preserving team read access', async () => {
    await db('locations').where({ id: locationId }).update({ brightlocal_location_id: 258001 });
    for (const path of ['/api/citations/campaign/listing-campaign', '/api/citations/campaign/listing-campaign/lookup']) {
      expect((await request(app).get(path).set('Authorization', `Bearer ${token(outsiderId)}`)).status).toBe(404);
      expect((await request(app).get(path).set('Authorization', `Bearer ${token(viewerId)}`)).status).toBe(200);
    }
  });
  it('rejects a stale browser confirmation and rejects attempted payment overrides', async () => {
    await db('locations').where({ id: locationId }).update({ phone: '3035550999' });
    expect((await request(app).post('/api/citations/confirm-details').set('Authorization', `Bearer ${token(ownerId)}`).send({ locationId, detailsHash: hash, confirmed: true })).status).toBe(409);
    expect((await request(app).post('/api/citations/confirm-details').set('Authorization', `Bearer ${token(ownerId)}`).send({ locationId, detailsHash: hash, confirmed: true, paid: true })).status).toBe(400);
  });
  it.each(['trialing', 'canceled', 'past_due'])('does not prepare or spend for %s', async subscription_status => {
    await confirmed(); await db('clients').where({ id: clientId }).update({ subscription_status }); await processJob();
    expect(provider.createCbCampaign).not.toHaveBeenCalled(); expect(provider.confirmCbCampaign).not.toHaveBeenCalled();
  });
  it.each([{ amount_paid: 0 }, { paid_out_of_band: true }, { subscription: 'sub_another' }, { status: 'open' }])('cannot unlock preparation with invoice %j', async invalid => {
    invoice.mockResolvedValue({ id: 'in_listing_fixture', subscription: 'sub_listing_fixture', paid: true, status: 'paid', amount_paid: 34900, livemode: true, ...invalid });
    await confirmed(); await processJob(); expect(provider.createCbCampaign).not.toHaveBeenCalled();
    expect((await db('citation_listing_automation').where({ location_id: locationId }).first()).status).toBe('waiting_payment');
  });
  it('starts a stable reminder clock only after payment proof without confirmation', async () => {
    await processJob(); const before = await getListingDetailsReminder(locationId, clientId); expect(before.waitingCustomer).toBe(true);
    await processJob(); expect((await getListingDetailsReminder(locationId, clientId)).since).toEqual(before.since);
    await confirmed(); expect((await getListingDetailsReminder(locationId, clientId)).waitingCustomer).toBe(false);
  });
  it('creates once, waits for real lookup and submits a single 10-credit correction order', async () => {
    await prepared(); (provider.getCbCampaignLookup as jest.Mock).mockResolvedValueOnce({ ...lookup, lookupStatus: 'processing' });
    await processJob(); expect(provider.confirmCbCampaign).not.toHaveBeenCalled();
    await processJob(); await processJob();
    expect(provider.createCbCampaign).toHaveBeenCalledTimes(1); expect(provider.confirmCbCampaign).toHaveBeenCalledTimes(1);
    expect((await db('citation_orders').where({ location_id: locationId }).first())).toMatchObject({ status: 'submitted', credits_reserved: 10 });
  });
  it('prepares an auditable proposal with paid submission disabled', async () => {
    await prepared(); delete process.env.LISTING_PAID_SUBMISSIONS_ENABLED; await processJob(); await processJob();
    expect((await db('citation_listing_automation').where({ location_id: locationId }).first()).status).toBe('awaiting_submission');
    expect(decideListingDirectories).toHaveBeenCalledTimes(1); expect(provider.confirmCbCampaign).not.toHaveBeenCalled();
  });
  it('cannot spend if another decision escalates the location while the model is running', async () => {
    await prepared();
    (decideListingDirectories as jest.Mock).mockImplementationOnce(async () => {
      await db('citation_listing_automation').where({ location_id: locationId }).update({ status: 'needs_review', reason_code: 'conflicting_evidence' });
      return { decision: 'submit', domains: ['yelp.com'], reason: 'corroborated_corrections' };
    });
    await processJob(); expect(provider.confirmCbCampaign).not.toHaveBeenCalled();
    expect((await db('citation_listing_automation').where({ location_id: locationId }).first()).status).toBe('needs_review');
  });
  it('does not automatically retry an ambiguous paid response or a submitting reservation', async () => {
    await prepared(); (provider.confirmCbCampaign as jest.Mock).mockRejectedValue(new Error('timeout'));
    await processJob(); await processJob(); expect(provider.confirmCbCampaign).toHaveBeenCalledTimes(1);
    expect((await db('citation_orders').where({ location_id: locationId }).first()).status).toBe('needs_review');
    await db('citation_orders').where({ location_id: locationId }).update({ status: 'submitting' }); await processJob(); expect(provider.confirmCbCampaign).toHaveBeenCalledTimes(1);
  });
  it('retains the reservation if local persistence fails after provider acceptance', async () => {
    await prepared();
    await db.raw(`CREATE FUNCTION listing_fixture_insert_failure() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN IF NEW.location_id::text = '${locationId}' THEN RAISE EXCEPTION 'Fixture persistence failure'; END IF; RETURN NEW; END; $$`);
    await db.raw('CREATE TRIGGER listing_fixture_insert_failure BEFORE INSERT ON citation_submissions FOR EACH ROW EXECUTE FUNCTION listing_fixture_insert_failure()');
    try {
      await processJob(); await processJob();
      expect(provider.confirmCbCampaign).toHaveBeenCalledTimes(1);
      expect((await db('citation_orders').where({ location_id: locationId }).first()).status).toBe('needs_review');
      expect(await db('citation_submissions').where({ location_id: locationId })).toHaveLength(0);
    } finally {
      await db.raw('DROP TRIGGER listing_fixture_insert_failure ON citation_submissions');
      await db.raw('DROP FUNCTION listing_fixture_insert_failure()');
    }
  });
  it('deduplicates concurrent preparation and concurrent paid jobs', async () => {
    await confirmed();
    await db('citation_snapshots').insert({ location_id: locationId, directory: 'yelp', verification_status: 'listed', listed: true, nap_match: false, nap_name_match: false, nap_address_match: true, nap_phone_match: true, listed_name: 'Old Bakery Name', listed_address: '10 Main St', listed_phone: '3035550110', listing_url: lookup.citations[0].profileUrl, details_hash: hash });
    await Promise.all([processJob(), processJob()]); expect(provider.createCbCampaign).toHaveBeenCalledTimes(1);
    await Promise.all([processJob(), processJob()]);
    expect({ calls: (provider.confirmCbCampaign as jest.Mock).mock.calls.length, state: await db('citation_listing_automation').where({ location_id: locationId }).first() }).toMatchObject({ calls: 1, state: { status: 'submitted' } });
  });
  it('leaves an in-flight paid reservation with its worker instead of escalating a duplicate delivery', async () => {
    await prepared();
    let providerStarted!: () => void, finishProvider!: () => void;
    const started = new Promise<void>(resolve => { providerStarted = resolve; });
    const pending = new Promise<void>(resolve => { finishProvider = resolve; });
    (provider.confirmCbCampaign as jest.Mock).mockImplementationOnce(() => { providerStarted(); return pending; });
    const first = processJob(); await started; await processJob();
    expect((await db('citation_orders').where({ location_id: locationId }).first()).status).toBe('submitting');
    finishProvider(); await first;
    expect(provider.confirmCbCampaign).toHaveBeenCalledTimes(1);
    expect((await db('citation_listing_automation').where({ location_id: locationId }).first()).status).toBe('submitted');
  });
  it('blocks changed confirmation at the final spending boundary', async () => {
    await prepared(); await db('locations').where({ id: locationId }).update({ phone: '3035550999' });
    await expect(submitInitialListings(clientId, locationId, 'listing-campaign', options, hash)).rejects.toMatchObject({ status: 409 });
    expect(provider.confirmCbCampaign).not.toHaveBeenCalled();
  });
  it('also requires the current owner snapshot on the manual team-admin spending route', async () => {
    await db('locations').where({ id: locationId }).update({ brightlocal_location_id: 258001 });
    const response = await request(app).post('/api/citations/campaign/listing-campaign/confirm').set('Authorization', `Bearer ${token(adminId)}`).send({ ...options, locationId });
    expect(response.status).toBe(409); expect(provider.confirmCbCampaign).not.toHaveBeenCalled();
    await confirmed();
    expect((await request(app).post('/api/citations/campaign/listing-campaign/confirm').set('Authorization', `Bearer ${token(adminId)}`).send({ ...options, locationId })).status).toBe(200);
  });
  it('does not let a manual confirmation bypass stale provider campaign details', async () => {
    await prepared(); await db('locations').where({ id: locationId }).update({ phone: '3035550999' });
    const updated = await db('locations').where({ id: locationId }).first();
    await confirmListingDetails(clientId, locationId, ownerId, listingDetailsHash(listingDetailsSnapshot(updated, { industry: 'Personal Training' })));
    for (const campaignId of ['listing-campaign', 'another-campaign']) {
      expect((await request(app).post(`/api/citations/campaign/${campaignId}/confirm`).set('Authorization', `Bearer ${token(adminId)}`).send({ ...options, locationId })).status).toBe(409);
    }
    expect(provider.confirmCbCampaign).not.toHaveBeenCalled();
  });
  it('never downgrades a live preparation claim on another delivery', async () => {
    await confirmed();
    let release!: (value: number) => void;
    const pending = new Promise<number>(resolve => { release = resolve; });
    (provider.findOrProvisionBlLocation as jest.Mock).mockReturnValueOnce(pending);
    const first = processJob();
    for (let retry = 0; retry < 100; retry++) {
      if ((await db('citation_listing_automation').where({ location_id: locationId }).first())?.status === 'preparing') break;
      await new Promise(resolve => setTimeout(resolve, 5));
    }
    subscription.mockRejectedValue(new Error('transient Stripe outage'));
    await processJob();
    expect((await db('citation_listing_automation').where({ location_id: locationId }).first()).status).toBe('preparing');
    release(258001); await first;
    expect(provider.createCbCampaign).toHaveBeenCalledTimes(1);
  });
  it('protects preparation from a stale reader whose payment check fails later', async () => {
    await confirmed();
    let failPayment!: (error: Error) => void, releaseProvider!: (id: number) => void;
    const delayedPayment = new Promise<never>((_, reject) => { failPayment = reject; });
    const delayedProvider = new Promise<number>(resolve => { releaseProvider = resolve; });
    let paymentStarted!: () => void; const started = new Promise<void>(resolve => { paymentStarted = resolve; });
    subscription.mockImplementationOnce(() => { paymentStarted(); return delayedPayment; });
    const stale = processJob(); await started;
    (provider.findOrProvisionBlLocation as jest.Mock).mockReturnValueOnce(delayedProvider);
    const creator = processJob();
    for (let retry = 0; retry < 100; retry++) {
      if ((await db('citation_listing_automation').where({ location_id: locationId }).first())?.status === 'preparing') break;
      await new Promise(resolve => setTimeout(resolve, 5));
    }
    failPayment(new Error('late Stripe failure')); await stale;
    expect((await db('citation_listing_automation').where({ location_id: locationId }).first()).status).toBe('preparing');
    releaseProvider(258001); await creator; expect(provider.createCbCampaign).toHaveBeenCalledTimes(1);
  });
  it.each(['legacy_scan', 'missing_listing', 'unreadable_listing', 'agent_override'])('escalates %s without spending', async reason => {
    await prepared();
    if (reason === 'legacy_scan') await db('citation_snapshots').where({ location_id: locationId }).update({ details_hash: null });
    if (reason === 'missing_listing') await db('citation_snapshots').where({ location_id: locationId }).update({ verification_status: 'not_found' });
    if (reason === 'unreadable_listing') await db('citation_snapshots').where({ location_id: locationId }).update({ nap_phone_match: null });
    if (reason === 'agent_override') (decideListingDirectories as jest.Mock).mockResolvedValue({ decision: 'submit', domains: ['healthgrades.com'], reason: 'corroborated_corrections' });
    await processJob(); expect(provider.confirmCbCampaign).not.toHaveBeenCalled();
    expect((await db('citation_listing_automation').where({ location_id: locationId }).first()).status).toBe('needs_review');
  });
  it('escalates service-area businesses and historical submissions', async () => {
    await db('locations').where({ id: locationId }).update({ address: null, service_area: JSON.stringify(['Denver']) });
    const location = await db('locations').where({ id: locationId }).first(); const serviceHash = listingDetailsHash(listingDetailsSnapshot(location, { industry: 'Personal Training' }));
    await confirmListingDetails(clientId, locationId, ownerId, serviceHash); await processJob();
    expect((await db('citation_listing_automation').where({ location_id: locationId }).first()).reason_code).toBe('service_area_without_address');
    await db('citation_listing_automation').where({ location_id: locationId }).delete();
    await db('citation_submissions').insert({ location_id: locationId, client_id: clientId, directory: 'yelp.com', status: 'live' }); await processJob();
    expect((await db('citation_listing_automation').where({ location_id: locationId }).first()).reason_code).toBe('older_submission_history');
    expect(provider.createCbCampaign).not.toHaveBeenCalled();
  });
});
