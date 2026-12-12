import { randomUUID } from 'crypto';
import request from 'supertest';
import app from '../app';
import { db } from '../db/connection';
import { config } from '../config';
import { signAccessToken } from '../utils/jwt';
import { encrypt } from '../utils/crypto';
import { mappingIdentity } from '../services/provider_mapping.service';
import { resolveProviderRoute } from '../services/provider_routing';
import { reviewsQueue } from '../jobs/queue';
import { processReviews } from '../jobs/reviews.job';
import * as provider from '../services/embedmyreviews.service';
import * as email from '../services/email.service';
import { createAdminRecoveryQueue, boundedRecoveryQueueOperation } from '../services/admin_recovery_queue';

jest.mock('../services/embedmyreviews.service');
jest.mock('../services/email.service');
jest.mock('../services/admin_recovery_queue', () => ({ ...jest.requireActual('../services/admin_recovery_queue'), createAdminRecoveryQueue: jest.fn() }));

describe('Admin location readiness and recovery', () => {
  const prefix = `readiness-${Date.now()}`;
  let adminId: string, adminToken: string, customerToken: string, clientId: string, locationId: string, siblingId: string;
  let oldKey: string;
  let jobs: Map<string, any>;
  const get = (query = {}) => request(app).get('/api/admin/readiness').set('Authorization', `Bearer ${adminToken}`).query({ search: clientId, ...query });
  const row = async () => (await get()).body.data.locations.find((r: any) => r.locationId === locationId);
  const payload = async (action = 'review_import_retry') => ({ clientId, action, snapshot: (await row()).snapshot, requestId: randomUUID(), note: 'Operator checked this location before recovery.' });
  const recover = (body: any, id = locationId, auth = adminToken) => request(app).post(`/api/admin/readiness/${id}/recover`).set('Authorization', `Bearer ${auth}`).send(body);

  beforeAll(async () => {
    oldKey = config.embedmyreviews.apiKey; Object.assign(config.embedmyreviews, { apiKey: 'fixture-agency-key' });
    const [admin] = await db('users').insert({ email: `${prefix}-admin@example.test`, password_hash: 'fixture', role: 'admin' }).returning('id');
    adminId = admin.id; adminToken = signAccessToken({ userId: adminId, role: 'admin' });
    customerToken = signAccessToken({ userId: adminId, role: 'client' });
    jest.spyOn(reviewsQueue, 'add'); jest.spyOn(reviewsQueue, 'getJob');
  });
  beforeEach(async () => {
    jest.clearAllMocks(); jobs = new Map();
    (createAdminRecoveryQueue as jest.Mock).mockImplementation(() => ({
      run: (fn: any) => boundedRecoveryQueueOperation(Promise.resolve().then(() => fn(reviewsQueue)), jest.fn(), 100), close: jest.fn(),
    }));
    (reviewsQueue.getJob as jest.Mock).mockImplementation(async id => jobs.get(id) ?? null);
    (reviewsQueue.add as jest.Mock).mockImplementation(async (name, data, opts) => {
      const job = { id: opts.jobId, name, data, getState: async () => 'waiting', remove: jest.fn(async () => { jobs.delete(opts.jobId); }) };
      jobs.set(opts.jobId, job); return job;
    });
    (provider.fetchAllReviews as jest.Mock).mockResolvedValue([]);
    (provider.fetchCampaigns as jest.Mock).mockResolvedValue([]);
    const [client] = await db('clients').insert({ user_id: adminId, business_name: `${prefix} customer`, emr_provisioning_status: 'provisioned' }).returning('*');
    clientId = client.id;
    const locations = await db('locations').insert([
      { client_id: clientId, name: 'North branch', google_place_id: 'ChIJ-north-readiness' },
      { client_id: clientId, name: 'South branch', google_place_id: 'ChIJ-south-readiness' },
    ]).returning('*');
    [locationId, siblingId] = locations.map(l => l.id);
    await db('provider_organization_owners').insert({ organization_id: '994800', client_id: clientId });
    await db('provider_location_mappings').insert(locations.map((l, i) => ({ location_id: l.id, client_id: clientId,
      organization_id: '994800', provider_location_id: String(994801 + i), google_place_id: l.google_place_id,
      revision: 1, evidence: JSON.stringify({ localIdentity: mappingIdentity(l) }), note: 'Fixture identity inspection', verified_at: new Date() })));
    await db('integrations').insert({ client_id: clientId, provider: 'embedmyreviews', status: 'connected', api_key_encrypted: encrypt('fixture-agency-key'), error_message: 'private-provider-response' });
  });
  afterEach(async () => {
    await db('clients').where({ id: clientId }).delete();
    await db('admin_readiness_recovery_events').where({ client_id: clientId }).delete();
  });
  afterAll(async () => { Object.assign(config.embedmyreviews, { apiKey: oldKey }); await db('users').where({ id: adminId }).delete(); });

  it('requires admin authorization for reads and recovery', async () => {
    expect((await request(app).get('/api/admin/readiness')).status).toBe(401);
    expect((await request(app).get('/api/admin/readiness').set('Authorization', `Bearer ${customerToken}`)).status).toBe(403);
    expect((await request(app).post(`/api/admin/readiness/${locationId}/recover`)).status).toBe(401);
    expect((await recover({}, locationId, customerToken)).status).toBe(403);
  });

  it('initializes the actual bounded producer against isolated Redis and reads an absent job', async () => {
    const actual = jest.requireActual('../services/admin_recovery_queue').createAdminRecoveryQueue();
    try { expect(await actual.run((queue: any) => queue.getJob(`readiness-missing-${randomUUID()}`))).toBeUndefined(); }
    finally { actual.close(); }
  });

  it('returns factual, paginated, searchable metadata without provider reads or secrets', async () => {
    await db('locations').insert(Array.from({ length: 25 }, (_, i) => ({ client_id: clientId, name: `Additional ${i}${i === 0 ? '%_' : ''}` })));
    const first = await get(); expect(first.status).toBe(200); expect(first.headers['cache-control']).toBe('no-store');
    expect(first.body.data).toMatchObject({ total: 27, page: 1, pageSize: 25, hasMore: true, observedAt: expect.any(String) });
    expect(first.body.data.locations).toHaveLength(25); expect((await get({ page: 2 })).body.data.locations).toHaveLength(2);
    expect((await get({ search: '%_' })).body.data.total).toBe(1);
    expect((await get({ search: `${prefix}-admin@example.test` })).body.data.total).toBe(27);
    const data = [...first.body.data.locations, ...(await get({ page: 2 })).body.data.locations].find(r => r.locationId === locationId);
    expect(data).toMatchObject({ mapping: { status: 'explicit', identityCurrent: true, providerLocationId: '994801' },
      google: { currentStatus: 'unknown', historicalSelection: 'not_checked' },
      reviewSync: { status: 'not_checked', sourceCount: null, storedCount: 0, firstSuccessStatus: 'not_recorded' },
      campaign: { status: 'not_requested', destinationVerified: false }, report: null });
    expect(JSON.stringify(first.body)).not.toMatch(/fixture-source-secret|private-provider-response|api_key_encrypted|oauth_access_token/);
    expect(provider.listConnectLinks).not.toHaveBeenCalled(); expect(provider.fetchAllReviews).not.toHaveBeenCalled();
  });

  it('requires current route and source for last-success evidence and keeps saved count distinct', async () => {
    const route = await resolveProviderRoute(clientId, locationId);
    await db('review_sync_state').insert({ client_id: clientId, provider_location_id: '994801', generation: randomUUID(), route: JSON.stringify(route), status: 'succeeded', started_at: new Date(), last_success_at: new Date(), last_source_count: 0 });
    await db('reviews').insert({ client_id: clientId, location_id: locationId, source: 'emr', emr_provider_location_id: '994801', platform: 'Google', external_review_id: randomUUID(), rating: 5, body: 'Private feedback text' });
    expect((await row()).reviewSync).toMatchObject({ status: 'succeeded', sourceCount: 0, storedCount: 1 });
    await db('review_sync_state').where({ client_id: clientId }).update({ route: JSON.stringify({ ...route, revision: 0 }) });
    expect((await row()).reviewSync).toMatchObject({ status: 'not_checked', lastSuccessAt: null, sourceCount: null, storedCount: 1 });
    await db('locations').where({ id: locationId }).update({ name: 'Changed identity' });
    expect((await row()).reviewSync).toMatchObject({ status: 'mapping_required', storedCount: null });
  });

  it('rejects stale identities, archived or foreign targets and malformed intent', async () => {
    const body = await payload();
    expect((await recover({ ...body, force: true })).status).toBe(422);
    expect((await recover({ ...body, clientId: randomUUID() })).status).toBe(404);
    await db('locations').where({ id: locationId }).update({ name: 'Changed branch' });
    expect((await recover(body)).status).toBe(409);
    expect((await recover(await payload())).status).toBe(409);
    await db('locations').where({ id: locationId }).update({ archived_at: new Date() });
    expect((await recover(body)).status).toBe(404);
    expect((await get()).body.data.locations.some((r: any) => r.locationId === locationId)).toBe(false);
    expect(reviewsQueue.add).not.toHaveBeenCalled(); expect(provider.createOrganization).not.toHaveBeenCalled();
  });

  it('blocks foreign provider ownership and ambiguous creating without external creation', async () => {
    const [foreign] = await db('clients').insert({ user_id: adminId, business_name: 'Foreign claim', emr_organization_id: 994800 }).returning('id');
    expect((await recover(await payload())).status).toBe(409);
    await db('clients').where({ id: foreign.id }).delete();
    await db('provider_location_mappings').where({ client_id: clientId }).delete();
    await db('locations').where({ id: siblingId }).delete();
    await db('clients').where({ id: clientId }).update({ emr_provisioning_status: 'creating', emr_organization_id: 994800 });
    expect((await recover(await payload('provisioning_retry'))).status).toBe(409);
    expect(provider.createOrganization).not.toHaveBeenCalled(); expect(provider.createLocation).not.toHaveBeenCalled();
  });

  it('restores credentials only after validated mapping, audits once and never creates resources', async () => {
    await db('clients').where({ id: clientId }).update({ emr_provisioning_status: 'creating' });
    await db('integrations').where({ client_id: clientId }).update({ status: 'disconnected', api_key_encrypted: null });
    const body = await payload('provisioning_retry');
    const results = await Promise.all([recover(body), recover(body)]);
    expect(results.map(r => r.status)).toEqual([200, 200]);
    expect(results[0].body.data).toMatchObject({ action: 'provisioning_retry', status: 'succeeded', queued: false });
    expect(await db('admin_readiness_recovery_events').where({ client_id: clientId })).toHaveLength(1);
    expect((await db('integrations').where({ client_id: clientId }).first()).status).toBe('connected');
    expect((await db('clients').where({ id: clientId }).first()).emr_provisioning_status).toBe('provisioned');
    expect((await recover({ ...body, note: 'A changed operation note' })).status).toBe(409);
    expect(provider.createOrganization).not.toHaveBeenCalled(); expect(provider.createLocation).not.toHaveBeenCalled();
    expect(reviewsQueue.add).not.toHaveBeenCalled();
  });

  it.each(['canceled', 'unpaid', 'incomplete_expired'])('does not restore an ended %s account', async subscriptionStatus => {
    await db('clients').where({ id: clientId }).update({ subscription_status: subscriptionStatus, emr_provisioning_status: 'failed' });
    await db('integrations').where({ client_id: clientId }).update({ status: 'disconnected' });
    expect((await recover(await payload('provisioning_retry'))).status).toBe(409);
  });

  it('serializes concurrent requests and queues only the chosen route without notifications', async () => {
    const body = await payload();
    const results = await Promise.all([recover(body), recover({ ...body, requestId: randomUUID() })]);
    expect(results.map(r => r.status).sort()).toEqual([202, 409]); expect(reviewsQueue.add).toHaveBeenCalledTimes(1);
    const [name, data] = (reviewsQueue.add as jest.Mock).mock.calls[0];
    expect(data).toMatchObject({ clientId, locationId, emrOnly: true, skipCampaigns: true, expectedProviderRoute: { providerLocationId: '994801' }, expectedLocationIdentity: expect.any(String) });
    await processReviews({ name, data } as any);
    expect(provider.fetchAllReviews).toHaveBeenCalledWith('fixture-agency-key', '994801', '994800');
    expect(provider.fetchAllReviews).toHaveBeenCalledTimes(1); expect(provider.fetchCampaigns).not.toHaveBeenCalled();
    expect(provider.createOrganization).not.toHaveBeenCalled(); expect(provider.replyToReview).not.toHaveBeenCalled();
    expect(email.sendJobFailureAlert).not.toHaveBeenCalled();
    expect(await db('review_sync_state').where({ client_id: clientId, provider_location_id: '994802' })).toHaveLength(0);
  });

  it('records uncertain queue acceptance and reconciles the same accepted request without rerunning it', async () => {
    const body = await payload();
    (reviewsQueue.add as jest.Mock).mockImplementationOnce(async (name, data, opts) => {
      jobs.set(opts.jobId, { name, data, getState: async () => 'completed', remove: jest.fn() });
      throw new Error('private queue connection details');
    });
    const failed = await recover(body); expect(failed.status).toBe(503); expect(JSON.stringify(failed.body)).not.toContain('private queue');
    expect((await db('admin_readiness_recovery_events').where({ id: body.requestId }).first()).status).toBe('queue_unknown');
    expect((await recover(body)).status).toBe(202); expect(reviewsQueue.add).toHaveBeenCalledTimes(1);
    expect((await db('admin_readiness_recovery_events').where({ id: body.requestId }).first()).status).toBe('queued');
  });

  it('permits a safe retry after queue refusal and does not claim import success', async () => {
    const body = await payload(); (reviewsQueue.add as jest.Mock).mockRejectedValueOnce(new Error('queue refused'));
    expect((await recover(body)).status).toBe(503);
    const retry = await recover(body); expect(retry.status).toBe(202); expect(retry.body.data).toMatchObject({ status: 'queued', queued: true });
    expect((await row()).reviewSync.lastSuccessAt).toBeNull();
    expect(await db('admin_readiness_recovery_events').where({ id: body.requestId })).toHaveLength(1);
  });

  it('rejects changed route or archived jobs before reads, never falling back to sibling or all customers', async () => {
    expect((await recover(await payload())).status).toBe(202);
    const [name, data] = (reviewsQueue.add as jest.Mock).mock.calls[0];
    await db('provider_location_mappings').where({ location_id: locationId }).update({ revision: 2 });
    await expect(processReviews({ name, data } as any)).rejects.toThrow('Scoped recovery');
    await db('provider_location_mappings').where({ location_id: locationId }).update({ revision: 1 });
    await db('locations').where({ id: locationId }).update({ archived_at: new Date() });
    await expect(processReviews({ name, data } as any)).rejects.toThrow('Scoped recovery');
    await expect(processReviews({ name, data: { ...data, clientId: undefined } } as any)).rejects.toThrow('Scoped recovery');
    expect(provider.fetchAllReviews).not.toHaveBeenCalled();
  });

  it('rejects a legacy identity change during remote read before committing its snapshot', async () => {
    await db('provider_location_mappings').where({ client_id: clientId }).delete();
    await db('locations').where({ id: siblingId }).delete();
    await db('clients').where({ id: clientId }).update({ emr_organization_id: 994800, emr_location_id: 994801 });
    expect((await recover(await payload())).status).toBe(202);
    const [name, data] = (reviewsQueue.add as jest.Mock).mock.calls[0];
    (provider.fetchAllReviews as jest.Mock).mockImplementationOnce(async () => { await db('locations').where({ id: locationId }).update({ name: 'Replacement business' }); return []; });
    await expect(processReviews({ name, data } as any)).rejects.toThrow('Scoped recovery');
    expect((await db('review_sync_state').where({ client_id: clientId }).first()).status).toBe('failed');
    expect((await db('review_sync_state').where({ client_id: clientId }).first()).last_success_at).toBeNull();
  });

  it.each([encrypt('retired-agency-key'), 'unreadable-ciphertext'])('restores stale or unreadable stored credentials without provider calls', async ciphertext => {
    await db('integrations').where({ client_id: clientId }).update({ api_key_encrypted: ciphertext });
    const current = await row(); expect(current.provisioning.credentialStatus).toBe('stale');
    expect(current.actions.provisioning_retry.allowed).toBe(true); expect(current.actions.review_import_retry.allowed).toBe(false);
    expect((await recover(await payload('provisioning_retry'))).status).toBe(200);
    expect((await row()).provisioning.credentialStatus).toBe('available');
    expect(provider.createOrganization).not.toHaveBeenCalled(); expect(provider.fetchAllReviews).not.toHaveBeenCalled();
  });

  it('releases its database session under a never-resolving queue operation and permits retry', async () => {
    const body = await payload();
    (reviewsQueue.getJob as jest.Mock).mockImplementationOnce(() => new Promise(() => undefined));
    const started = Date.now(); expect((await recover(body)).status).toBe(503); expect(Date.now() - started).toBeLessThan(2000);
    expect((await recover(body)).status).toBe(202);
  });

  it('serves more concurrent retries than the database pool without consuming a second session', async () => {
    const body = await payload();
    const responses = await Promise.all(Array.from({ length: 12 }, () => recover(body)));
    expect(responses.map(r => r.status)).toEqual(Array(12).fill(202));
    expect(reviewsQueue.add).toHaveBeenCalledTimes(1);
  });

  it('retains an uncertain old receipt before a new request replaces its finished queue job', async () => {
    const first = await payload();
    (reviewsQueue.add as jest.Mock).mockImplementationOnce(async (name, data, opts) => {
      jobs.set(opts.jobId, { name, data, getState: async () => 'completed', remove: async () => jobs.delete(opts.jobId) });
      throw new Error('acknowledgement lost');
    });
    expect((await recover(first)).status).toBe(503);
    expect((await recover({ ...first, requestId: randomUUID() })).status).toBe(202);
    expect((await recover(first)).status).toBe(202);
    expect(reviewsQueue.add).toHaveBeenCalledTimes(2);
  });

  it('rechecks Google source after an empty legacy provider read', async () => {
    await db('provider_location_mappings').where({ client_id: clientId }).delete();
    await db('locations').where({ id: siblingId }).delete();
    await db('clients').where({ id: clientId }).update({ emr_organization_id: 994800, emr_location_id: 994801 });
    expect((await recover(await payload())).status).toBe(202);
    const [name, data] = (reviewsQueue.add as jest.Mock).mock.calls[0];
    (provider.fetchAllReviews as jest.Mock).mockImplementationOnce(async () => {
      await db('integrations').insert({ client_id: clientId, provider: 'google', status: 'connected', oauth_access_token: 'fixture-oauth' }); return [];
    });
    await expect(processReviews({ name, data } as any)).rejects.toThrow('Scoped recovery');
    expect((await db('review_sync_state').where({ client_id: clientId }).first()).last_success_at).toBeNull();
  });
});
