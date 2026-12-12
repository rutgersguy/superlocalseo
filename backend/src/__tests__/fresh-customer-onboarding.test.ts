import request from 'supertest';
import app from '../app';
import { db } from '../db/connection';
import { config } from '../config';
import { redis } from '../db/redis';
import { initialScansQueue, reviewsQueue } from '../jobs/queue';
import { processReviews } from '../jobs/reviews.job';
import { createOrganization, renameLocation, createConnectLink, listConnectLinks, fetchAllReviews, fetchCampaigns } from '../services/embedmyreviews.service';

jest.mock('../services/geocode.service', () => ({ ...jest.requireActual('../services/geocode.service'), geocodeAddress: jest.fn().mockResolvedValue(null) }));
jest.mock('../services/embedmyreviews.service', () => ({
  ...jest.requireActual('../services/embedmyreviews.service'),
  createOrganization: jest.fn(), renameLocation: jest.fn(), createConnectLink: jest.fn(),
  listConnectLinks: jest.fn(), fetchAllReviews: jest.fn(), fetchCampaigns: jest.fn(),
}));

describe('fresh customer native journey with simulated provider boundaries', () => {
  let token: string, clientId: string;
  let email: string;
  const priorKey = config.embedmyreviews.apiKey;
  const link = { token: 'fresh-fixture', provider: 'google', locationId: 89101,
    connectUrl: 'https://app.superlocalseo.com/connect/fresh-fixture', status: 'active',
    usedAt: null, completedOauthAt: null, expiresAt: '2030-01-01T00:00:00Z', createdAt: null };
  beforeAll(() => {
    jest.spyOn(initialScansQueue, 'add').mockResolvedValue({} as never);
    jest.spyOn(reviewsQueue, 'add').mockResolvedValue({} as never);
  });
  beforeEach(async () => {
    jest.clearAllMocks();
    Object.assign(config.embedmyreviews, { apiKey: '' });
    email = `fresh-onboarding-${Date.now()}-${Math.random().toString(36).slice(2)}@example.invalid`;
    const registered = await request(app).post('/api/auth/register').send({ email, password: 'Password123!', businessName: 'Tulsa service business' });
    expect(registered.status).toBe(201);
    clientId = (await db('clients').where({ user_id: db('users').where({ email }).select('id') }).first()).id;
    token = (await request(app).post('/api/auth/login').send({ email, password: 'Password123!' })).body.data.accessToken;
    (createOrganization as jest.Mock).mockResolvedValue({ id: 89100, defaultLocationId: 89101 });
    (renameLocation as jest.Mock).mockResolvedValue(undefined);
    (listConnectLinks as jest.Mock).mockResolvedValue([]);
    (createConnectLink as jest.Mock).mockResolvedValue(link);
    (fetchAllReviews as jest.Mock).mockResolvedValue([]);
    (fetchCampaigns as jest.Mock).mockResolvedValue([]);
  });
  afterEach(async () => {
    await db('users').where({ email }).delete();
    await redis.del(`emr:connect-state:${clientId}:89101`, `emr:sync:${clientId}`);
    Object.assign(config.embedmyreviews, { apiKey: priorKey });
  });
  const get = (path: string) => request(app).get('/api' + path).set('Authorization', `Bearer ${token}`);
  const post = (path: string, body = {}) => request(app).post('/api' + path).set('Authorization', `Bearer ${token}`).send(body);

  it('does not claim provisioning succeeded while the provider is unconfigured', async () => {
    const completed = await post('/clients/complete-onboarding');
    expect(completed.status).toBe(200);
    expect(completed.body.data.provisioned).toBe(false);
    const retry = await post('/clients/retry-emr-provision');
    expect(retry.body.data.provisioned).toBe(false);
    expect((await get('/clients')).body.data.onboardingStep).toBe(4);
  });

  it('reports a definite provider rejection and permits one successful retry', async () => {
    Object.assign(config.embedmyreviews, { apiKey: 'isolated-fixture-only' });
    (createOrganization as jest.Mock).mockRejectedValueOnce(Object.assign(new Error('Provider denied provisioning'), { providerStatus: 403 }));
    const completed = await post('/clients/complete-onboarding');
    expect(completed.body.data.provisioned).toBe(false);
    expect((await get('/clients')).body.data.emrProvisioningStatus).toBe('failed');
    const retried = await post('/clients/retry-emr-provision');
    expect(retried.body.data.provisioned).toBe(true);
    expect((await db('clients').where({ id: clientId }).first())).toMatchObject({ emr_organization_id: 89100, emr_location_id: 89101 });
    expect(createOrganization).toHaveBeenCalledTimes(2);
  });

  it('retains ambiguous provisioning evidence instead of claiming success or creating another organization', async () => {
    Object.assign(config.embedmyreviews, { apiKey: 'isolated-fixture-only' });
    (createOrganization as jest.Mock).mockRejectedValue(new Error('Response lost after external creation'));
    expect((await post('/clients/complete-onboarding')).body.data.provisioned).toBe(false);
    expect((await post('/clients/retry-emr-provision')).body.data.provisioned).toBe(false);
    expect((await db('clients').where({ id: clientId }).first()).emr_provisioning_status).toBe('creating');
    expect(createOrganization).toHaveBeenCalledTimes(1);
  });

  it('repairs the local integration after tenancy was saved but credential storage was interrupted', async () => {
    Object.assign(config.embedmyreviews, { apiKey: 'isolated-fixture-only' });
    await db('clients').where({ id: clientId }).update({
      emr_organization_id: 89100, emr_location_id: 89101, emr_provisioning_status: 'provisioned',
    });
    expect(await db('integrations').where({ client_id: clientId, provider: 'embedmyreviews' }).first()).toBeUndefined();
    const retried = await post('/clients/retry-emr-provision');
    expect(retried.status).toBe(200);
    expect(retried.body.data.provisioned).toBe(true);
    expect(await db('integrations').where({ client_id: clientId, provider: 'embedmyreviews' }).first())
      .toMatchObject({ status: 'connected', api_key_encrypted: expect.any(String) });
    expect(createOrganization).not.toHaveBeenCalled();
  });

  it('rejects a blank location name and blank service-area city before saving', async () => {
    expect((await post('/locations', { name: '   ', serviceArea: ['Tulsa, OK'] })).status).toBe(422);
    expect((await post('/locations', { name: 'Service team', serviceArea: ['   '] })).status).toBe(422);
    expect(await db('locations').where({ client_id: clientId })).toHaveLength(0);
  });

  it('keeps cancelled or denied consent incomplete, distinguishes selection, and replaces an expired link', async () => {
    Object.assign(config.embedmyreviews, { apiKey: 'isolated-fixture-only' });
    expect((await get('/integrations/emr/google/connect-link')).body.data.phase).toBe('needs_setup');
    expect(createOrganization).not.toHaveBeenCalled();
    const started = await post('/integrations/emr/google/connect-link');
    expect(started.status).toBe(200);
    expect(createConnectLink).toHaveBeenCalledWith('isolated-fixture-only', 'google', 89101);
    // Provider history has no cancellation/denial reason; an unfinished link is all it exposes.
    for (const completedOauthAt of [null, '2026-12-12T12:00:00Z']) {
      (listConnectLinks as jest.Mock).mockResolvedValue([{ ...link, completedOauthAt }]);
      await redis.del(`emr:connect-state:${clientId}:89101`);
      const status = await get('/integrations/emr/google/connect-link');
      expect(status.body.data).toMatchObject({ phase: completedOauthAt ? 'select_business' : 'awaiting_authorization', profileSelected: false, reviewCount: null });
      expect((await post('/integrations/emr/google/sync')).status).toBe(409);
    }
    (listConnectLinks as jest.Mock).mockResolvedValue([{ ...link, expiresAt: '2020-01-01T00:00:00Z' }]);
    await redis.del(`emr:connect-state:${clientId}:89101`);
    expect((await get('/integrations/emr/google/connect-link')).body.data.phase).toBe('expired');
    expect((await post('/integrations/emr/google/connect-link')).status).toBe(200);
    expect(createOrganization).toHaveBeenCalledTimes(1);
    expect(createConnectLink).toHaveBeenCalledTimes(2);
    expect(reviewsQueue.add).not.toHaveBeenCalled();
  });

  it('keeps an addressless location unverified and completes the scoped empty-data journey honestly', async () => {
    const created = await post('/locations', { name: 'Tulsa service team', city: 'Tulsa', state: 'OK', serviceArea: ['Tulsa, OK'] });
    expect(created.status).toBe(201);
    const locationId = created.body.data.id;
    expect(created.body.data).toMatchObject({ address: null, googlePlaceId: null, lat: null, lng: null, serviceArea: ['Tulsa, OK'] });
    expect((await get('/reports')).body.data).toEqual([]);
    expect((await get('/campaigns/collection')).body.data.locations).toEqual([expect.objectContaining({ locationId, ready: false, state: 'not_created', url: null, googleUrl: null })]);
    expect((await post(`/campaigns/collection/${locationId}`, { action: 'create' })).status).toBe(409);
    const setup = await post('/campaigns/setup', { locationId });
    expect(setup.status).toBe(200);
    expect(setup.body.data.status).toBe('requested');
    await post('/campaigns/setup', { locationId });
    expect(await db('campaign_setup_requests').where({ client_id: clientId })).toHaveLength(1);
    Object.assign(config.embedmyreviews, { apiKey: 'isolated-fixture-only' });
    expect((await post('/clients/complete-onboarding')).body.data.provisioned).toBe(true);
    const selected = { ...link, status: 'used', usedAt: new Date().toISOString(), completedOauthAt: new Date().toISOString() };
    (listConnectLinks as jest.Mock).mockResolvedValue([selected]);
    expect((await get('/integrations/emr/google/connect-link')).body.data).toMatchObject({ phase: 'profile_selected', reviewCount: null, lastSyncAt: null });
    await processReviews({ data: { clientId, emrOnly: true } } as any);
    expect(fetchAllReviews).toHaveBeenCalledWith('isolated-fixture-only', '89101', '89100');
    expect((await get('/integrations/emr/google/connect-link')).body.data).toMatchObject({ phase: 'profile_selected', reviewCount: 0 });
    expect((await get('/reports')).body.data).toEqual([]);
    expect(await db('emr_campaigns').where({ client_id: clientId })).toHaveLength(0);
    expect((await get('/campaigns/setup')).body.data.requests[0].status).toBe('requested');
  });
});
