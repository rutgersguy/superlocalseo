import request from 'supertest';
import app from '../app';
import { db } from '../db/connection';
import { campaignRoute } from '../services/campaign_route';

describe('Assisted campaign setup recovery', () => {
  let token: string, adminToken: string, clientId: string, locationId: string, requestId: string;
  let externalRequest: jest.SpyInstance;
  const emails: string[] = [];
  const campaignId = 'recovery-campaign';
  const proof = { campaignId, googlePlaceId: 'ChIJ-recovery', templateVersion: 'honest-email-v1',
    identity: true, equalAccess: true, optionalFeedback: true, sender: true, optOut: true, schedule: true, noEnrollment: true };
  const submit = () => request(app).post('/api/campaigns/setup').set('Authorization', `Bearer ${token}`).send({ locationId });
  const status = () => request(app).get('/api/campaigns/setup').set('Authorization', `Bearer ${token}`);
  const queue = () => request(app).get('/api/admin/campaign-setup').set('Authorization', `Bearer ${adminToken}`);
  const update = (revision: number, state: string, extra = {}) => request(app).patch(`/api/admin/campaign-setup/${requestId}`)
    .set('Authorization', `Bearer ${adminToken}`).send({ revision, status: state, note: `Recovery fixture: ${state}`, ...extra });
  const stored = () => db('campaign_setup_requests').where({ id: requestId }).first();
  const events = () => db('campaign_setup_events').where({ request_id: requestId }).orderBy('revision');
  const campaigns = () => db('emr_campaigns').where({ client_id: clientId });

  beforeAll(async () => {
    for (const role of ['owner', 'admin']) {
      const email = `setup-recovery-${role}-${Date.now()}@example.com`; emails.push(email);
      expect((await request(app).post('/api/auth/register').send({ email, password: 'Password123!', businessName: 'Recovery fixture' })).status).toBe(201);
      const user = await db('users').where({ email }).first();
      if (role === 'admin') await db('users').where({ id: user.id }).update({ role: 'admin' });
      const login = await request(app).post('/api/auth/login').send({ email, password: 'Password123!' });
      expect(login.status).toBe(200);
      if (role === 'admin') adminToken = login.body.data.accessToken;
      else { token = login.body.data.accessToken; clientId = (await db('clients').where({ user_id: user.id }).first()).id; }
    }
    await db('clients').where({ id: clientId }).update({ emr_organization_id: 991201, emr_location_id: 991202 });
  });
  beforeEach(async () => {
    externalRequest = jest.spyOn(global, 'fetch').mockRejectedValue(new Error('Setup recovery must not contact external providers'));
    const [location] = await db('locations').insert({ client_id: clientId, name: 'Recovery branch', google_place_id: proof.googlePlaceId }).returning('*');
    locationId = location.id;
    await db('emr_campaigns').insert({ client_id: clientId, emr_campaign_id: campaignId, name: 'Existing working campaign',
      invited: 3, opened: 2, reviewed: 1, metrics_pulled_at: new Date() });
    const result = await submit(); expect(result.status).toBe(200); requestId = result.body.data.id;
  });
  afterEach(async () => {
    const externalCalls = externalRequest.mock.calls.length;
    externalRequest.mockRestore();
    await db('locations').where({ client_id: clientId }).delete();
    await db('emr_campaigns').where({ client_id: clientId }).delete();
    expect(externalCalls).toBe(0);
  });
  afterAll(async () => { await db('users').whereIn('email', emails).delete(); });

  it('reuses one task across concurrent retries, blocked recovery and verified setup without changing campaigns', async () => {
    const originalCampaigns = await campaigns();
    for (const [revision, state] of [[0, 'in_progress'], [1, 'blocked'], [2, 'requested'], [3, 'in_progress'], [4, 'verified']] as const) {
      expect((await update(revision, state, state === 'verified' ? { proof } : {})).status).toBe(200);
      const saved = await stored(); const history = await events();
      const repeated = await Promise.all(Array.from({ length: 5 }, submit));
      repeated.forEach(r => { expect(r.status).toBe(200); expect(r.body.data).toMatchObject({ id: requestId, status: state, revision: revision + 1 }); });
      expect(await stored()).toEqual(saved); expect(await events()).toEqual(history);
    }
    expect(await db('campaign_setup_requests').where({ client_id: clientId })).toHaveLength(1);
    expect(await campaigns()).toEqual(originalCampaigns);
    expect(await db('campaign_invite_batches').where({ client_id: clientId })).toHaveLength(0);
    expect((await events()).map(e => e.status)).toEqual(['in_progress', 'blocked', 'requested', 'in_progress', 'verified']);
  });

  it('keeps failed verification recoverable on the same revision and campaign', async () => {
    expect((await update(0, 'blocked')).status).toBe(200);
    const before = await stored(); const history = await events(); const originalCampaigns = await campaigns();
    expect((await update(1, 'verified', { proof: { ...proof, campaignId: 'not-synced' } })).status).toBe(409);
    expect(await stored()).toEqual(before); expect(await events()).toEqual(history);
    expect((await submit()).body.data).toMatchObject({ id: requestId, status: 'blocked', revision: 1 });
    expect((await update(1, 'verified', { proof })).status).toBe(200);
    // A lost successful response must not append a second verification on retry.
    expect((await update(1, 'verified', { proof })).status).toBe(409);
    expect((await status()).body.data.requests[0]).toMatchObject({ id: requestId, status: 'verified', revision: 2 });
    expect(await events()).toHaveLength(2); expect(await campaigns()).toEqual(originalCampaigns);
  });

  it.each(['honest-email-v0', null])('requires a new attestation for template %s while retaining the campaign and earlier evidence', async templateVersion => {
    expect((await update(0, 'verified', { proof })).status).toBe(200);
    // Model a previously valid template after the application advances its requirement.
    const legacy = { ...(await stored()).verification, templateVersion };
    await db('campaign_setup_requests').where({ id: requestId }).update({ verification: JSON.stringify(legacy) });
    await db('campaign_setup_events').where({ request_id: requestId }).update({ verification: JSON.stringify(legacy) });
    const originalCampaigns = await campaigns(); const history = await events();
    const customer = await status(); expect(customer.status).toBe(200);
    expect(customer.body.data.requests[0]).toMatchObject({ status: 'needs_reverification', verifiedAt: null,
      requiredTemplateVersion: 'honest-email-v1', templateVersion: null });
    const admin = (await queue()).body.data.requests.find((r: any) => r.id === requestId);
    expect(admin).toMatchObject({ status: 'needs_reverification', requiredTemplateVersion: 'honest-email-v1', verification: { templateVersion } });
    await expect(campaignRoute(clientId, campaignId)).rejects.toMatchObject({ status: 409 });
    expect((await submit()).body.data.status).toBe('needs_reverification');
    expect((await update(1, 'verified', { proof: { ...proof, templateVersion } })).status).toBe(422);
    expect(await events()).toEqual(history);
    expect((await update(1, 'verified', { proof })).status).toBe(200);
    expect((await status()).body.data.requests[0]).toMatchObject({ status: 'verified', revision: 2, templateVersion: 'honest-email-v1' });
    expect((await events())[0]).toEqual(history[0]); expect(await events()).toHaveLength(2);
    expect(await campaigns()).toEqual(originalCampaigns);
    expect(await db('campaign_invite_batches').where({ client_id: clientId })).toHaveLength(0);
  });

  it('omits archived requests from active status and queue counts while retaining their audit history', async () => {
    expect((await update(0, 'verified', { proof })).status).toBe(200);
    const before = await stored(); const history = await events(); const total = (await queue()).body.data.total;
    await db('locations').insert({ client_id: clientId, name: 'Remaining active branch' });
    await db('locations').where({ id: locationId }).update({ archived_at: new Date() });
    const customer = await status(); expect(customer.status).toBe(200); expect(customer.body.data.requests).toEqual([]);
    const admin = await queue(); expect(admin.status).toBe(200);
    expect(admin.body.data.requests.some((r: any) => r.id === requestId)).toBe(false);
    expect(admin.body.data.total).toBe(total - 1);
    expect((await submit()).status).toBe(404);
    await expect(campaignRoute(clientId, campaignId)).rejects.toMatchObject({ status: 409 });
    expect(await stored()).toEqual(before); expect(await events()).toEqual(history);
  });

  it('counts only active-location requests in queue pagination', async () => {
    const total = (await queue()).body.data.total;
    await db('locations').where({ id: locationId }).update({ archived_at: new Date() });
    const admin = await queue(); expect(admin.status).toBe(200);
    expect(admin.body.data.requests.some((r: any) => r.id === requestId)).toBe(false);
    expect(admin.body.data.total).toBe(total - 1);
  });

  it('returns a readiness conflict for an archived campaign even when another active branch remains', async () => {
    expect((await update(0, 'verified', { proof })).status).toBe(200);
    await db('locations').insert({ client_id: clientId, name: 'Remaining active branch' });
    await db('locations').where({ id: locationId }).update({ archived_at: new Date() });
    await expect(campaignRoute(clientId, campaignId)).rejects.toMatchObject({ status: 409 });
  });
});
