import request from 'supertest';
import app from '../app';
import { db } from '../db/connection';
import { redis } from '../db/redis';
import { reviewsQueue } from '../jobs/queue';
import { processReviews } from '../jobs/reviews.job';
import { encrypt } from '../utils/crypto';
import { ensureEmrTenancy } from '../services/emr_provisioning';
import { checkGBPConnection, syncGBPReviews } from '../services/gbp.service';
import { logger } from '../utils/logger';
import { createOrganization, renameLocation, createConnectLink, listConnectLinks, fetchAllReviews, fetchCampaigns } from '../services/embedmyreviews.service';

jest.mock('../config', () => { const { config } = jest.requireActual('../config'); return { config: { ...config, embedmyreviews: { ...config.embedmyreviews, apiKey: 'test-only', baseUrl: 'https://app.superlocalseo.com' } } }; });

jest.mock('../services/embedmyreviews.service', () => ({
  ...jest.requireActual('../services/embedmyreviews.service'),
  createOrganization: jest.fn(), createLocation: jest.fn(), renameLocation: jest.fn(),
  createConnectLink: jest.fn(), listConnectLinks: jest.fn(), fetchAllReviews: jest.fn(), fetchCampaigns: jest.fn(),
}));

describe('EMR onboarding isolation and recovery', () => {
  let token: string, clientId: string, otherId: string;
  const email = `emr-onboarding-${Date.now()}@example.com`;
  const otherEmail = `emr-other-${Date.now()}@example.com`;
  const used = { token: 'old', provider: 'google', locationId: 991, connectUrl: 'https://app.superlocalseo.com/connect/old', status: 'used', usedAt: '2026-09-09T00:00:00Z', completedOauthAt: '2026-09-08T00:00:00Z', expiresAt: null, createdAt: null };
  beforeAll(async () => {
    jest.spyOn(logger, 'info');
    jest.spyOn(reviewsQueue, 'add').mockResolvedValue({} as never);
    // Registration provisioning is asynchronous; leave mocks safe and configure specific cases afterwards.
    (createOrganization as jest.Mock).mockResolvedValue({ id: 998, defaultLocationId: 999 });
    (renameLocation as jest.Mock).mockResolvedValue(undefined);
    for (const e of [email, otherEmail]) {
      const reg = await request(app).post('/api/auth/register').send({ email: e, password: 'Password123!', businessName: 'Connection fixture' });
      expect(reg.status).toBe(201);
    }
    clientId = (await db('clients').where({ user_id: db('users').where({ email }).select('id') }).first()).id;
    otherId = (await db('clients').where({ user_id: db('users').where({ email: otherEmail }).select('id') }).first()).id;
    token = (await request(app).post('/api/auth/login').send({ email, password: 'Password123!' })).body.data.accessToken;
  });
  beforeEach(async () => {
    jest.clearAllMocks();
    await db('integrations').where({ client_id: clientId, provider: 'google' }).del();
    await db('integrations').where({ client_id: clientId, provider: 'embedmyreviews' }).update({ last_pull_at: null, error_message: null });
    await db('reviews').where({ client_id: clientId }).del();
    await db('review_sync_state').where({ client_id: clientId }).del();
    await db('locations').where({ client_id: clientId }).del();
    await redis.del(`emr:connect-state:${clientId}:991`, `emr:sync:${clientId}`);
    await db('clients').whereIn('id', [clientId, otherId]).update({ emr_organization_id: null, emr_location_id: null, emr_provisioning_status: 'pending' });
    (listConnectLinks as jest.Mock).mockResolvedValue([]);
    (fetchAllReviews as jest.Mock).mockResolvedValue([]);
    (fetchCampaigns as jest.Mock).mockResolvedValue([]);
    (renameLocation as jest.Mock).mockResolvedValue(undefined);
  });
  afterAll(async () => {
    await db('users').whereIn('email', [email, otherEmail]).del();
    await redis.del(`emr:connect-state:${clientId}:991`, `emr:sync:${clientId}`);
  });
  async function mapped() { await db('clients').where({ id: clientId }).update({ emr_organization_id: 990, emr_location_id: 991 }); }
  it('a status read never provisions an unconnected account', async () => {
    const res = await request(app).get('/api/integrations/emr/google/connect-link').set('Authorization', `Bearer ${token}`);
    expect(res.status).toBe(200); expect(res.body.data.phase).toBe('needs_setup');
    expect(createOrganization).not.toHaveBeenCalled(); expect(listConnectLinks).not.toHaveBeenCalled();
  });
  it('a selected profile with zero reviews is distinguished from authorization only', async () => {
    await mapped(); (listConnectLinks as jest.Mock).mockResolvedValue([used]);
    const res = await request(app).get('/api/integrations/emr/google/connect-link').set('Authorization', `Bearer ${token}`);
    expect(res.body.data).toMatchObject({ phase: 'profile_selected', profileSelected: true, reviewCount: null, lastSyncAt: null });
    expect(createOrganization).not.toHaveBeenCalled();
  });
  it('permits reconnect after profile selection and reuses an active link', async () => {
    await mapped(); (listConnectLinks as jest.Mock).mockResolvedValue([used]);
    const active = { ...used, token: 'new', status: 'active', usedAt: null, completedOauthAt: null, connectUrl: 'https://app.superlocalseo.com/connect/new', expiresAt: '2030-01-01T00:00:00Z' };
    (createConnectLink as jest.Mock).mockImplementation(async () => { (listConnectLinks as jest.Mock).mockResolvedValue([active, used]); return active; });
    const results = await Promise.all([1, 2].map(() => request(app).post('/api/integrations/emr/google/connect-link').set('Authorization', `Bearer ${token}`).send({})));
    results.forEach(r => { expect(r.status).toBe(200); expect(r.body.data.connectUrl).toBe(active.connectUrl); });
    expect(createConnectLink).toHaveBeenCalledTimes(1);
  });
  it('refuses shared mappings without exposing or moving another tenant', async () => {
    await mapped(); await db('clients').where({ id: otherId }).update({ emr_organization_id: 990, emr_location_id: 992 });
    for (const method of ['get', 'post'] as const) {
      const res = await request(app)[method]('/api/integrations/emr/google/connect-link').set('Authorization', `Bearer ${token}`);
      expect(res.status).toBe(409);
    }
    expect(createOrganization).not.toHaveBeenCalled(); expect(listConnectLinks).not.toHaveBeenCalled();
  });
  it('does not convert provider failures into a not-connected response', async () => {
    await mapped(); (listConnectLinks as jest.Mock).mockRejectedValue(new Error('Provider offline'));
    const res = await request(app).get('/api/integrations/emr/google/connect-link').set('Authorization', `Bearer ${token}`);
    expect(res.status).toBe(500); expect(res.body.success).toBe(false);
  });
  it('serializes provisioning and preserves IDs after a naming failure', async () => {
    (createOrganization as jest.Mock).mockResolvedValue({ id: 990, defaultLocationId: 991 });
    (renameLocation as jest.Mock).mockRejectedValue(new Error('Naming unavailable'));
    expect(await Promise.all(Array.from({ length: 10 }, () => ensureEmrTenancy(clientId)))).toEqual(Array(10).fill(991));
    expect(createOrganization).toHaveBeenCalledTimes(1);
  });
  it('does not blindly repeat an ambiguous external creation', async () => {
    (createOrganization as jest.Mock).mockRejectedValue(new Error('Connection lost after request'));
    await expect(ensureEmrTenancy(clientId)).rejects.toThrow();
    await expect(ensureEmrTenancy(clientId)).rejects.toThrow('mapping check');
    expect(createOrganization).toHaveBeenCalledTimes(1);
  });
  it('allows a retry after a definite provider rejection', async () => {
    (createOrganization as jest.Mock).mockRejectedValueOnce(Object.assign(new Error('Rate limited'), { providerStatus: 429 })).mockResolvedValue({ id: 990, defaultLocationId: 991 });
    await expect(ensureEmrTenancy(clientId)).rejects.toThrow('Rate limited');
    await expect(ensureEmrTenancy(clientId)).resolves.toBe(991);
    expect(createOrganization).toHaveBeenCalledTimes(2);
  });
  it('requires business selection, then queues only this client with a cooldown', async () => {
    await mapped();
    const url = '/api/integrations/emr/google/sync';
    expect((await request(app).post(url).set('Authorization', `Bearer ${token}`)).status).toBe(409);
    (listConnectLinks as jest.Mock).mockResolvedValue([used]);
    expect((await request(app).post(url).set('Authorization', `Bearer ${token}`)).status).toBe(202);
    expect(reviewsQueue.add).toHaveBeenCalledWith('google-connection-import', { clientId, emrOnly: true }, expect.anything());
    expect((await request(app).post(url).set('Authorization', `Bearer ${token}`)).status).toBe(429);
    expect(reviewsQueue.add).toHaveBeenCalledTimes(1);
  });
  it('a scoped import cannot sync another client and clears a resolved error', async () => {
    await mapped();
    await db('clients').where({ id: otherId }).update({ emr_organization_id: 992, emr_location_id: 993 });
    for (const id of [clientId, otherId]) {
      await db('integrations').where({ client_id: id, provider: 'embedmyreviews' }).del();
      await db('integrations').insert({ client_id: id, provider: 'embedmyreviews', status: 'connected', api_key_encrypted: encrypt('test-only'), error_message: 'Previous failure' });
    }
    await processReviews({ data: { clientId, emrOnly: true } } as any);
    expect(fetchAllReviews).toHaveBeenCalledTimes(1);
    expect(fetchAllReviews).toHaveBeenCalledWith('test-only', '991', '990');
    expect((await db('integrations').where({ client_id: clientId, provider: 'embedmyreviews' }).first()).error_message).toBeNull();
    expect((await db('integrations').where({ client_id: otherId, provider: 'embedmyreviews' }).first()).error_message).toBe('Previous failure');
  });

  async function directGoogle() {
    await db('integrations').insert({ client_id: clientId, provider: 'google', status: 'connected', oauth_access_token: 'fixture-access', oauth_refresh_token: 'fixture-refresh', error_message: 'Historical API configuration failure' });
  }
  async function emrSource() {
    await db('integrations').where({ client_id: clientId, provider: 'embedmyreviews' }).del();
    await db('integrations').insert({ client_id: clientId, provider: 'embedmyreviews', status: 'connected', api_key_encrypted: encrypt('test-only') });
  }
  const review = { id: 'source-conflict', platform: 'Google', author: 'Fixture', rating: 5, body: 'Retained source', date: '2026-12-01T00:00:00Z', url: null, replied: false, replyDate: null, replyText: null, hidden: false, avatarUrl: null, verified: null };
  it('does not report a successful legacy import when direct Google prevents importing its reviews', async () => {
    await mapped(); await emrSource(); await directGoogle();
    (fetchAllReviews as jest.Mock).mockResolvedValue([review]);
    await processReviews({ data: { clientId, emrOnly: true } } as any);
    expect((await db('review_sync_state').where({ client_id: clientId }).first()).status).toBe('failed');
    expect((await db('integrations').where({ client_id: clientId, provider: 'embedmyreviews' }).first()).last_pull_at).toBeNull();
    expect(await db('reviews').where({ client_id: clientId })).toHaveLength(0);
    expect(logger.info).not.toHaveBeenCalledWith('Reviews pulled successfully', expect.anything());
  });
  it('exposes a recoverable source conflict instead of a historical healthy zero', async () => {
    await mapped(); await emrSource(); await directGoogle();
    await db('locations').insert({ client_id: clientId, name: 'Conflict fixture' });
    await db('integrations').where({ client_id: clientId, provider: 'embedmyreviews' }).update({ last_pull_at: new Date() });
    (listConnectLinks as jest.Mock).mockResolvedValue([used]);
    const res = await request(app).get('/api/integrations/emr/google/connect-link').set('Authorization', `Bearer ${token}`);
    expect(res.status).toBe(200);
    expect(res.body.data).toMatchObject({ phase: 'source_conflict', reviewCount: null, lastSyncAt: null, connectUrl: null, canDisconnectDirectGoogle: true });
    const health = await request(app).get('/api/reviews/sync-status').set('Authorization', `Bearer ${token}`);
    expect(health.body.data.locations[0]).toMatchObject({ status: 'source_conflict', sourceCount: null, lastSuccessAt: null });
    for (const path of ['connect-link', 'sync']) {
      const blocked = await request(app).post('/api/integrations/emr/google/' + path).set('Authorization', `Bearer ${token}`).send({});
      expect(blocked.status).toBe(409); expect(blocked.body.error.code).toBe('GOOGLE_SOURCE_CONFLICT');
    }
    expect(createConnectLink).not.toHaveBeenCalled(); expect(reviewsQueue.add).not.toHaveBeenCalled();
  });
  it('can explicitly disconnect unused direct access then import the scoped EMR reviews', async () => {
    await mapped(); await emrSource();
    await db('locations').insert({ client_id: clientId, name: 'Recovery fixture' });
    await processReviews({ data: { clientId, emrOnly: true } } as any);
    const historical = new Date('2026-01-01T00:00:00Z');
    await db('integrations').where({ client_id: clientId, provider: 'embedmyreviews' }).update({ last_pull_at: historical });
    await db('review_sync_state').where({ client_id: clientId }).update({ last_success_at: historical, started_at: historical, last_source_count: 233 });
    await directGoogle();
    (listConnectLinks as jest.Mock).mockResolvedValue([used]);
    const disconnected = await request(app).delete('/api/integrations/google').set('Authorization', `Bearer ${token}`);
    expect(disconnected.status).toBe(204);
    expect((await db('integrations').where({ client_id: clientId, provider: 'google' }).first())).toMatchObject({ status: 'disconnected', oauth_access_token: null, oauth_refresh_token: null });
    const pending = await request(app).get('/api/integrations/emr/google/connect-link').set('Authorization', `Bearer ${token}`);
    expect(pending.body.data).toMatchObject({ reviewCount: null, lastSyncAt: null });
    const health = await request(app).get('/api/reviews/sync-status').set('Authorization', `Bearer ${token}`);
    expect(health.body.data.locations[0]).toMatchObject({ status: 'not_checked', sourceCount: null, lastSuccessAt: null });
    expect((await db('integrations').where({ client_id: clientId, provider: 'embedmyreviews' }).first()).last_pull_at).toEqual(historical);
    expect((await request(app).post('/api/integrations/emr/google/sync').set('Authorization', `Bearer ${token}`)).status).toBe(202);
    (fetchAllReviews as jest.Mock).mockResolvedValue([review]);
    await processReviews({ data: { clientId, emrOnly: true } } as any);
    expect(await db('reviews').where({ client_id: clientId })).toHaveLength(1);
    expect((await request(app).get('/api/integrations/emr/google/connect-link').set('Authorization', `Bearer ${token}`)).body.data).toMatchObject({ phase: 'profile_selected', reviewCount: 1 });
  });
  it('preserves historical direct reviews and requires reconciliation even after disconnect', async () => {
    await mapped(); await emrSource(); await directGoogle();
    await db('reviews').insert({ client_id: clientId, source: 'gbp', platform: 'Google', external_review_id: 'direct-old', author_name: 'Fixture', rating: 5, body: 'Keep this review', review_date: new Date() });
    expect((await request(app).delete('/api/integrations/google').set('Authorization', `Bearer ${token}`)).status).toBe(204);
    const status = await request(app).get('/api/integrations/emr/google/connect-link').set('Authorization', `Bearer ${token}`);
    expect(status.body.data).toMatchObject({ phase: 'source_conflict', canDisconnectDirectGoogle: false });
    (fetchAllReviews as jest.Mock).mockResolvedValue([review]);
    await processReviews({ data: { clientId, emrOnly: true } } as any);
    expect(await db('reviews').where({ client_id: clientId })).toEqual([expect.objectContaining({ source: 'gbp', body: 'Keep this review' })]);
    expect((await db('review_sync_state').where({ client_id: clientId }).first()).status).toBe('failed');
  });
  it('still imports a non-Google legacy snapshot when direct Google is connected', async () => {
    await mapped(); await emrSource(); await directGoogle();
    (fetchAllReviews as jest.Mock).mockResolvedValue([{ ...review, platform: 'Facebook' }]);
    await processReviews({ data: { clientId, emrOnly: true } } as any);
    expect((await db('reviews').where({ client_id: clientId }).first()).platform).toBe('Facebook');
    expect((await db('review_sync_state').where({ client_id: clientId }).first())).toMatchObject({ status: 'succeeded', last_source_count: 1 });
  });
  it('rejects a Google source connected while the EMR snapshot was in flight', async () => {
    await mapped(); await emrSource();
    (fetchAllReviews as jest.Mock).mockImplementationOnce(async () => { await directGoogle(); return [review]; });
    await processReviews({ data: { clientId, emrOnly: true } } as any);
    expect(await db('reviews').where({ client_id: clientId })).toHaveLength(0);
    expect((await db('review_sync_state').where({ client_id: clientId }).first()).status).toBe('failed');
  });
  it('cannot commit an in-flight direct snapshot after disconnect and an EMR import', async () => {
    await mapped(); await emrSource(); await directGoogle();
    const remote = jest.spyOn(global, 'fetch').mockImplementation(async input => {
      const url = String(input);
      if (url.includes('mybusinessaccountmanagement')) return new Response(JSON.stringify({ accounts: [{ name: 'accounts/1' }] }));
      if (url.includes('mybusinessbusinessinformation')) return new Response(JSON.stringify({ locations: [{ name: 'locations/2' }] }));
      expect(url).toContain('/accounts/1/locations/2/reviews');
      expect((await request(app).delete('/api/integrations/google').set('Authorization', `Bearer ${token}`)).status).toBe(204);
      (fetchAllReviews as jest.Mock).mockResolvedValue([review]);
      await processReviews({ data: { clientId, emrOnly: true } } as any);
      return new Response(JSON.stringify({ reviews: [{ reviewId: 'direct-in-flight', reviewer: { displayName: 'Fixture' }, starRating: 'FIVE', comment: 'Stale direct snapshot', createTime: '2026-12-01T00:00:00Z' }] }));
    });
    try {
      await syncGBPReviews(clientId, 'fixture-access', 'fixture-refresh', null);
      expect(await db('reviews').where({ client_id: clientId })).toEqual([expect.objectContaining({ source: 'emr', body: 'Retained source' })]);
      expect((await db('integrations').where({ client_id: clientId, provider: 'google' }).first()).oauth_access_token).toBeNull();
    } finally { remote.mockRestore(); }
  });
  it('cannot restore tokens when disconnect occurs during direct token refresh', async () => {
    await directGoogle();
    const remote = jest.spyOn(global, 'fetch').mockImplementation(async input => {
      if (String(input).includes('oauth2.googleapis.com')) {
        expect((await request(app).delete('/api/integrations/google').set('Authorization', `Bearer ${token}`)).status).toBe(204);
        return new Response(JSON.stringify({ access_token: 'new-stale-token', expires_in: 3600 }));
      }
      return new Response(JSON.stringify({ accounts: [] }));
    });
    try {
      await syncGBPReviews(clientId, 'fixture-access', 'fixture-refresh', new Date(0));
      expect((await db('integrations').where({ client_id: clientId, provider: 'google' }).first())).toMatchObject({ status: 'disconnected', oauth_access_token: null, oauth_refresh_token: null });
    } finally { remote.mockRestore(); }
  });
  it('does not silently replace retained EMR reviews with direct Google copies', async () => {
    await mapped(); await emrSource();
    (fetchAllReviews as jest.Mock).mockResolvedValue([review]);
    await processReviews({ data: { clientId, emrOnly: true } } as any);
    await directGoogle();
    const remote = jest.spyOn(global, 'fetch').mockImplementation(async input => {
      const url = String(input);
      if (url.includes('mybusinessaccountmanagement')) return new Response(JSON.stringify({ accounts: [{ name: 'accounts/1' }] }));
      if (url.includes('mybusinessbusinessinformation')) return new Response(JSON.stringify({ locations: [{ name: 'locations/2' }] }));
      return new Response(JSON.stringify({ reviews: [{ reviewId: 'direct-copy', reviewer: { displayName: 'Fixture' }, starRating: 'FIVE', createTime: '2026-12-01T00:00:00Z' }] }));
    });
    try {
      await expect(syncGBPReviews(clientId, 'fixture-access', 'fixture-refresh', null)).rejects.toThrow('source');
      expect(await db('reviews').where({ client_id: clientId })).toEqual([expect.objectContaining({ source: 'emr', body: 'Retained source' })]);
    } finally { remote.mockRestore(); }
  });
  it('coalesces covered non-Google legacy notifications even with direct Google access', async () => {
    await mapped(); await emrSource(); await directGoogle();
    (fetchAllReviews as jest.Mock).mockResolvedValue([{ ...review, platform: 'Facebook' }]);
    const queuedAt = Date.now() - 60000;
    await processReviews({ data: { clientId, emrOnly: true } } as any);
    const previous = await db('review_sync_state').where({ client_id: clientId }).first();
    jest.clearAllMocks();
    await processReviews({ name: 'provider-webhook-import', timestamp: queuedAt, data: { clientId, emrOnly: true } } as any);
    expect(fetchAllReviews).not.toHaveBeenCalled();
    expect((await db('review_sync_state').where({ client_id: clientId }).first()).generation).toBe(previous.generation);
  });
  it.each([false, true])('a direct connection status check cannot undo disconnect (refresh=%s)', async refresh => {
    await directGoogle();
    if (refresh) await db('integrations').where({ client_id: clientId, provider: 'google' }).update({ oauth_expires_at: new Date(0) });
    const remote = jest.spyOn(global, 'fetch').mockImplementation(async input => {
      expect((await request(app).delete('/api/integrations/google').set('Authorization', `Bearer ${token}`)).status).toBe(204);
      return new Response(JSON.stringify(String(input).includes('oauth2.googleapis.com')
        ? { access_token: 'status-stale-token', expires_in: 3600 } : { accounts: [] }));
    });
    try {
      expect((await checkGBPConnection(clientId)).reachable).toBe(false);
      expect((await db('integrations').where({ client_id: clientId, provider: 'google' }).first())).toMatchObject({ status: 'disconnected', oauth_access_token: null, oauth_refresh_token: null });
    } finally { remote.mockRestore(); }
  });
  it('a transient direct status error cannot silently switch the active Google source', async () => {
    await directGoogle();
    const remote = jest.spyOn(global, 'fetch').mockResolvedValue(new Response('Provider temporarily unavailable', { status: 503 }));
    try {
      expect((await checkGBPConnection(clientId)).reachable).toBe(false);
      expect((await db('integrations').where({ client_id: clientId, provider: 'google' }).first())).toMatchObject({ status: 'connected', oauth_access_token: 'fixture-access' });
    } finally { remote.mockRestore(); }
  });
  it('a stale direct sync auth failure cannot clear replacement authorization', async () => {
    await directGoogle();
    const remote = jest.spyOn(global, 'fetch').mockImplementation(async () => {
      await db('integrations').where({ client_id: clientId, provider: 'google' }).update({ oauth_access_token: 'replacement-access', oauth_refresh_token: 'replacement-refresh', updated_at: new Date(Date.now() + 1) });
      return new Response('Old token is no longer authorized', { status: 401 });
    });
    try {
      await processReviews({ data: { clientId } } as any);
      expect((await db('integrations').where({ client_id: clientId, provider: 'google' }).first())).toMatchObject({ status: 'connected', oauth_access_token: 'replacement-access', oauth_refresh_token: 'replacement-refresh' });
    } finally { remote.mockRestore(); }
  });
  it('does not treat campaign completion after disconnect as a fresh review import', async () => {
    await mapped(); await emrSource(); await directGoogle();
    await db('locations').insert({ client_id: clientId, name: 'Source epoch fixture' });
    (fetchAllReviews as jest.Mock).mockResolvedValue([]);
    (fetchCampaigns as jest.Mock).mockImplementationOnce(async () => {
      expect((await request(app).delete('/api/integrations/google').set('Authorization', `Bearer ${token}`)).status).toBe(204);
      return [];
    });
    await processReviews({ data: { clientId, emrOnly: true } } as any);
    const connection = await request(app).get('/api/integrations/emr/google/connect-link').set('Authorization', `Bearer ${token}`);
    expect(connection.body.data).toMatchObject({ lastSyncAt: null, reviewCount: null });
    const health = await request(app).get('/api/reviews/sync-status').set('Authorization', `Bearer ${token}`);
    expect(health.body.data.locations[0]).toMatchObject({ status: 'not_checked', lastSuccessAt: null, sourceCount: null });
  });
  it('an older worker auth failure cannot clear a newly refreshed token while status is still checking', async () => {
    await directGoogle();
    let release!: (response: Response) => void;
    let ready!: () => void;
    const refreshed = new Promise<void>(resolve => { ready = resolve; });
    let newer: ReturnType<typeof checkGBPConnection> | undefined;
    const remote = jest.spyOn(global, 'fetch').mockImplementation(async (input, init) => {
      if (String(input).includes('oauth2.googleapis.com')) return new Response(JSON.stringify({ access_token: 'new-refresh-token', expires_in: 3600 }));
      if ((init?.headers as Record<string, string>).Authorization === 'Bearer new-refresh-token') {
        ready(); return new Promise<Response>(resolve => { release = resolve; });
      }
      await db('integrations').where({ client_id: clientId, provider: 'google' }).update({ oauth_expires_at: new Date(0) });
      newer = checkGBPConnection(clientId);
      await refreshed;
      return new Response('Expired old access token', { status: 401 });
    });
    try {
      await processReviews({ data: { clientId } } as any);
      expect((await db('integrations').where({ client_id: clientId, provider: 'google' }).first())).toMatchObject({ status: 'connected', oauth_access_token: 'new-refresh-token', oauth_refresh_token: 'fixture-refresh' });
    } finally {
      release?.(new Response(JSON.stringify({ accounts: [] })));
      await newer;
      remote.mockRestore();
    }
  });

});
