import { randomUUID } from 'crypto';
import request from 'supertest';
import app from '../app';
import { db } from '../db/connection';
import { redis } from '../db/redis';
import { reviewsQueue } from '../jobs/queue';
import { processReviews } from '../jobs/reviews.job';
import { encrypt } from '../utils/crypto';
import { signAccessToken } from '../utils/jwt';
import { mappingIdentity } from '../services/provider_mapping.service';
import { ensureEmrTenancy } from '../services/emr_provisioning';
import { createConnectLink, createOrganization, fetchAllReviews, listConnectLinks } from '../services/embedmyreviews.service';

jest.mock('../config', () => {
  const { config } = jest.requireActual('../config');
  return { config: { ...config, embedmyreviews: { ...config.embedmyreviews, apiKey: 'test-only', baseUrl: 'https://app.superlocalseo.com' } } };
});
jest.mock('../services/embedmyreviews.service', () => ({
  ...jest.requireActual('../services/embedmyreviews.service'),
  createOrganization: jest.fn(), createConnectLink: jest.fn(), listConnectLinks: jest.fn(),
  fetchAllReviews: jest.fn(), fetchCampaigns: jest.fn().mockResolvedValue([]),
}));

describe('multi-location release acceptance with isolated tenants', () => {
  const users = [randomUUID(), randomUUID()];
  const a = randomUUID(), b = randomUUID(), a1 = randomUUID(), a2 = randomUUID(), b1 = randomUUID();
  const token = signAccessToken({ userId: users[0], role: 'client' });
  const endpoint = '/api/integrations/emr/google';
  const selected = (id: number) => ({ token: `used-${id}`, provider: 'google', locationId: id, status: 'used',
    connectUrl: `https://app.superlocalseo.com/connect/used-${id}`, usedAt: '2026-12-01T00:00:00Z',
    completedOauthAt: '2026-12-01T00:00:00Z', expiresAt: null, createdAt: null });
  const snapshot = (id: string, body = 'Saved branch review') => ({ id, platform: 'Google', author: 'Isolated fixture',
    rating: 5, body, date: '2026-12-01T00:00:00Z', url: null, replied: false, replyDate: null,
    replyText: null, hidden: false, avatarUrl: null, verified: null });

  beforeAll(async () => {
    jest.spyOn(reviewsQueue, 'add').mockResolvedValue({} as never);
    await db('users').insert(users.map(id => ({ id, email: `multi-location-${id}@example.invalid`, password_hash: 'isolated fixture only', role: 'client' })));
    await db('clients').insert([
      { id: a, user_id: users[0], business_name: 'Two-branch fixture', subscription_status: 'active', product_line: 'pro', locations_limit: 3, emr_organization_id: 881100, emr_location_id: 881101 },
      { id: b, user_id: users[1], business_name: 'Foreign tenant fixture', subscription_status: 'active', product_line: 'pro', emr_organization_id: 881200, emr_location_id: 881201 },
    ]);
    await db('provider_organization_owners').insert([{ client_id: a, organization_id: '881100' }, { client_id: b, organization_id: '881200' }]);
    await db('locations').insert([
      { id: a1, client_id: a, name: 'First branch', google_place_id: 'ChIJ-first-fixture', is_primary: true },
      { id: a2, client_id: a, name: 'Second branch', google_place_id: 'ChIJ-second-fixture' },
      { id: b1, client_id: b, name: 'Foreign branch', google_place_id: 'ChIJ-foreign-fixture' },
    ]);
    await db('integrations').insert([a, b].map(client_id => ({ client_id, provider: 'embedmyreviews', status: 'connected', api_key_encrypted: encrypt('fixture') })));
  });
  beforeEach(async () => {
    jest.clearAllMocks();
    await db('locations').where({ id: a1 }).update({ name: 'First branch', archived_at: null });
    await db('locations').where({ id: a2 }).update({ name: 'Second branch', archived_at: null });
    await db('locations').where({ id: b1 }).update({ archived_at: null });
    await db('reviews').whereIn('client_id', [a, b]).delete();
    await db('review_sync_state').whereIn('client_id', [a, b]).delete();
    await db('provider_location_mappings').whereIn('client_id', [a, b]).delete();
    for (const [id, providerId] of [[a1, '881101'], [a2, '881102'], [b1, '881201']]) {
      const location = await db('locations').where({ id }).first();
      await db('provider_location_mappings').insert({ location_id: id, client_id: location.client_id,
        organization_id: id === b1 ? '881200' : '881100', provider_location_id: providerId,
        google_place_id: location.google_place_id, revision: 1, verified_at: new Date(),
        evidence: JSON.stringify({ localIdentity: mappingIdentity(location) }), note: 'Isolated source inspection fixture' });
    }
    await db('integrations').whereIn('client_id', [a, b]).update({ last_pull_at: null, error_message: null });
    await redis.del(`emr:sync:${a}:${a1}`, `emr:sync:${a}:${a2}`, `emr:connect-state:${a}:881101:1`, `emr:connect-state:${a}:881102:1`);
    (listConnectLinks as jest.Mock).mockResolvedValue([]);
    (fetchAllReviews as jest.Mock).mockResolvedValue([]);
  });
  afterAll(async () => {
    await db('users').whereIn('id', users).delete();
    await redis.del(`emr:sync:${a}:${a1}`, `emr:sync:${a}:${a2}`, `emr:connect-state:${a}:881101:1`, `emr:connect-state:${a}:881102:1`);
  });
  const auth = (method: 'get' | 'post', url: string) => request(app)[method](url).set('Authorization', `Bearer ${token}`);

  it('requires a branch even when one location is primary and provider default IDs exist', async () => {
    for (const [method, path] of [['get', 'connect-link'], ['post', 'connect-link'], ['post', 'sync']] as const) {
      const response = await auth(method, `${endpoint}/${path}`);
      expect(response.status).toBe(409);
      expect(response.body.success).toBe(false);
    }
    expect(listConnectLinks).not.toHaveBeenCalled();
    expect(createConnectLink).not.toHaveBeenCalled();
    await expect(ensureEmrTenancy(a)).rejects.toMatchObject({ status: 409 });
    expect(createOrganization).not.toHaveBeenCalled();
    expect((await db('clients').where({ id: a }).first()).emr_location_id).toBe(881101);
  });

  it('rejects every foreign-location read or connection mutation before consulting the provider', async () => {
    const requests = [
      auth('get', `${endpoint}/connect-link?locationId=${b1}`),
      auth('post', `${endpoint}/connect-link`).send({ locationId: b1 }),
      auth('post', `${endpoint}/sync`).send({ locationId: b1 }),
      auth('get', `/api/reviews?locationId=${b1}`),
      auth('get', `/api/reviews/sync-status?locationId=${b1}`),
    ];
    for (const pending of requests) expect((await pending).status).toBe(404);
    expect(listConnectLinks).not.toHaveBeenCalled();
    expect(createConnectLink).not.toHaveBeenCalled();
    expect(reviewsQueue.add).not.toHaveBeenCalled();
  });

  it('does not treat provisioned defaults or customer-wide sync timestamps as branch readiness', async () => {
    await db('integrations').where({ client_id: a, provider: 'embedmyreviews' }).update({ last_pull_at: new Date() });
    const response = await auth('get', `${endpoint}/connect-link?locationId=${a2}`);
    expect(response.status).toBe(200);
    expect(response.body.data).toMatchObject({ phase: 'not_started', profileSelected: false, localLocationId: a2, reviewCount: null, lastSyncAt: null });
    const health = await auth('get', '/api/reviews/sync-status');
    expect(health.body.data.locations).toEqual(expect.arrayContaining([
      expect.objectContaining({ locationId: a1, status: 'not_checked', lastSuccessAt: null, sourceCount: null }),
      expect.objectContaining({ locationId: a2, status: 'not_checked', lastSuccessAt: null, sourceCount: null }),
    ]));
  });

  it('records a successful empty import only for the selected branch', async () => {
    (listConnectLinks as jest.Mock).mockImplementation(async (_key, id) => [selected(id)]);
    await processReviews({ data: { clientId: a, locationId: a1, emrOnly: true } } as any);
    const first = await auth('get', `${endpoint}/connect-link?locationId=${a1}`);
    const second = await auth('get', `${endpoint}/connect-link?locationId=${a2}`);
    expect(first.body.data).toMatchObject({ profileSelected: true, reviewCount: 0, lastSyncAt: expect.any(String) });
    expect(second.body.data).toMatchObject({ profileSelected: true, reviewCount: null, lastSyncAt: null });
    const health = await auth('get', '/api/reviews/sync-status');
    expect(health.body.data.locations).toEqual(expect.arrayContaining([
      expect.objectContaining({ locationId: a1, status: 'succeeded', sourceCount: 0, storedCount: 0 }),
      expect.objectContaining({ locationId: a2, status: 'not_checked', sourceCount: null }),
    ]));
    expect(await db('review_sync_state').where({ client_id: b })).toHaveLength(0);
  });

  it('reuses one connection link per branch under concurrent retries without sharing sibling links', async () => {
    const links = new Map<number, any[]>();
    (listConnectLinks as jest.Mock).mockImplementation(async (_key, id) => links.get(id) ?? []);
    (createConnectLink as jest.Mock).mockImplementation(async (_key, _provider, id) => {
      const link = { ...selected(id), status: 'active', usedAt: null, completedOauthAt: null,
        token: `active-${id}`, connectUrl: `https://app.superlocalseo.com/connect/active-${id}`, expiresAt: '2030-01-01T00:00:00Z' };
      links.set(id, [link]); return link;
    });
    const responses = await Promise.all([a1, a1, a1, a2, a2].map(locationId => auth('post', `${endpoint}/connect-link`).send({ locationId })));
    expect(responses.map(r => r.status)).toEqual([200, 200, 200, 200, 200]);
    expect(responses.map(r => r.body.data.connectUrl)).toEqual([
      ...Array(3).fill('https://app.superlocalseo.com/connect/active-881101'),
      ...Array(2).fill('https://app.superlocalseo.com/connect/active-881102'),
    ]);
    expect(createConnectLink).toHaveBeenCalledTimes(2);
    expect(createOrganization).not.toHaveBeenCalled();
  });

  it('deduplicates concurrent import requests per branch and leaves sibling retries independent', async () => {
    (listConnectLinks as jest.Mock).mockImplementation(async (_key, id) => [selected(id)]);
    const first = await Promise.all([1, 2, 3].map(() => auth('post', `${endpoint}/sync`).send({ locationId: a1 })));
    expect(first.map(r => r.status).sort()).toEqual([202, 429, 429]);
    expect((await auth('post', `${endpoint}/sync`).send({ locationId: a2 })).status).toBe(202);
    expect(reviewsQueue.add).toHaveBeenCalledTimes(2);
    for (const locationId of [a1, a2]) expect(reviewsQueue.add).toHaveBeenCalledWith('google-connection-import', { clientId: a, locationId, emrOnly: true }, expect.anything());
  });

  it('retains the original branch when another branch returns the same provider review ID', async () => {
    (fetchAllReviews as jest.Mock).mockResolvedValue([snapshot('branch-owned-review')]);
    await processReviews({ data: { clientId: a, locationId: a1, emrOnly: true } } as any);
    const original = await db('reviews').where({ client_id: a }).first();
    (fetchAllReviews as jest.Mock).mockResolvedValue([snapshot('branch-owned-review', 'Wrong branch snapshot')]);
    await processReviews({ data: { clientId: a, locationId: a2, emrOnly: true } } as any);
    expect(await db('reviews').where({ client_id: a })).toEqual([original]);
    const health = await auth('get', '/api/reviews/sync-status');
    expect(health.body.data.locations).toEqual(expect.arrayContaining([
      expect.objectContaining({ locationId: a1, status: 'succeeded', sourceCount: 1 }),
      expect.objectContaining({ locationId: a2, status: 'failed', sourceCount: null, storedCount: 0 }),
    ]));
  });

  it('rejects an import result if its branch is archived during the provider read', async () => {
    (fetchAllReviews as jest.Mock).mockResolvedValue([snapshot('archive-owned-review')]);
    await processReviews({ data: { clientId: a, locationId: a1, emrOnly: true } } as any);
    const original = await db('reviews').where({ client_id: a }).first();
    (fetchAllReviews as jest.Mock).mockImplementation(async () => {
      await db('locations').where({ id: a1 }).update({ archived_at: new Date() });
      return [snapshot('archive-owned-review', 'Must not commit after archival')];
    });
    await processReviews({ data: { clientId: a, locationId: a1, emrOnly: true } } as any);
    expect(await db('reviews').where({ client_id: a })).toEqual([original]);
    const health = await auth('get', '/api/reviews/sync-status');
    expect(health.body.data.locations).toHaveLength(1);
    expect(health.body.data.locations[0]).toMatchObject({ locationId: a2, status: 'not_checked' });
  });

  it.each([false, true])('retains legacy archived reviews without reusing its provider default (replacement branch: %s)', async replacement => {
    await db('provider_location_mappings').where({ client_id: b }).delete();
    (fetchAllReviews as jest.Mock).mockResolvedValue([snapshot('archived-legacy-review')]);
    await processReviews({ data: { clientId: b, locationId: b1, emrOnly: true } } as any);
    const original = await db('reviews').where({ client_id: b }).first();
    expect(original.location_id).toBe(b1);
    await db('locations').where({ id: b1 }).update({ archived_at: new Date() });
    const replacementId = randomUUID();
    if (replacement) await db('locations').insert({ id: replacementId, client_id: b, name: 'Different replacement business', google_place_id: 'ChIJ-replacement-fixture' });
    try {
      (fetchAllReviews as jest.Mock).mockClear();
      await processReviews({ data: { clientId: b, emrOnly: true } } as any);
      expect(await db('reviews').where({ client_id: b })).toEqual([original]);
      expect(fetchAllReviews).not.toHaveBeenCalled();
    } finally {
      if (replacement) await db('locations').where({ id: replacementId }).delete();
    }
  });

  it('exposes changed branch identity as a mapping problem and blocks customer access to agency operations', async () => {
    await db('locations').where({ id: a2 }).update({ name: 'Changed intended business' });
    expect((await auth('get', `${endpoint}/connect-link?locationId=${a2}`)).status).toBe(409);
    const health = await auth('get', `/api/reviews/sync-status?locationId=${a2}`);
    expect(health.body.data.locations[0]).toMatchObject({ locationId: a2, status: 'mapping_required', sourceCount: null, lastSuccessAt: null });
    for (const path of ['/api/admin/provider-mappings', '/api/admin/campaign-setup', '/api/admin/clients']) {
      expect((await auth('get', path)).status).toBe(403);
    }
    expect(listConnectLinks).not.toHaveBeenCalled();
  });
});
