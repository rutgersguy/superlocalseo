import { db } from '../db/connection';
import { processReviews } from '../jobs/reviews.job';
import { encrypt } from '../utils/crypto';
import { fetchAllReviews } from '../services/embedmyreviews.service';
jest.mock('../services/embedmyreviews.service', () => ({ ...jest.requireActual('../services/embedmyreviews.service'), fetchAllReviews: jest.fn(), fetchCampaigns: jest.fn().mockResolvedValue([]) }));

describe('complete snapshot import after provider IDs are replaced', () => {
  let userId: string, clientId: string, locationId: string;
  beforeAll(async () => {
    userId = (await db('users').insert({ email: `reid-import-${Date.now()}@example.com`, password_hash: 'not-a-login' }).returning('id'))[0].id;
    clientId = (await db('clients').insert({ user_id: userId, business_name: 'Re-ID import fixture', emr_organization_id: 885900, emr_location_id: 885901 }).returning('id'))[0].id;
    locationId = (await db('locations').insert({ client_id: clientId, name: 'Re-ID fixture' }).returning('id'))[0].id;
    await db('integrations').insert({ client_id: clientId, provider: 'embedmyreviews', status: 'connected', api_key_encrypted: encrypt('fixture') });
  });
  afterAll(async () => {
    await db('users').where({ id: userId }).delete();
    await db('audit_logs').where({ action: 'review.provider_id_rebound' }).whereRaw("metadata->>'clientId' = ?", [clientId]).delete();
  });
  it('keeps eight stable local reviews after repeated complete replacement snapshots and a failed fetch', async () => {
    const originals: any[] = [];
    const snapshot = [];
    for (let i = 0; i < 8; i++) {
      originals.push((await db('reviews').insert({ client_id: clientId, location_id: locationId, emr_provider_location_id: '885901', source: 'emr', platform: 'Google', external_review_id: String(i + 9), author_name: `Author ${i}`, rating: 5, body: `Exact body ${i}`, review_date: new Date('2026-09-01'), status: 'flagged', sentiment: 'positive' }).returning('*'))[0]);
      snapshot.push({ id: String(i + 257), platform: 'Google', author: `Author ${i}`, rating: 5, body: `Exact body ${i}`, date: '2026-09-01T00:00:00Z', url: null, replied: false, replyDate: null, replyText: null, hidden: false, avatarUrl: null, verified: null });
    }
    const [response] = await db('review_responses').insert({ client_id: clientId, review_id: originals[0].id, draft_body: 'Keep draft history', status: 'draft' }).returning('*');
    (fetchAllReviews as jest.Mock).mockResolvedValue(snapshot);
    const run = () => processReviews({ data: { clientId, emrOnly: true } } as any);
    await run(); await run();
    (fetchAllReviews as jest.Mock).mockRejectedValueOnce(new Error('Incomplete provider snapshot'));
    await run();
    const rows = await db('reviews').where({ client_id: clientId });
    expect(rows).toHaveLength(8);
    for (let i = 0; i < 8; i++) expect(rows.find(r => r.id === originals[i].id)).toMatchObject({ external_review_id: String(i + 257), status: 'flagged', sentiment: 'positive' });
    expect(await db('review_responses').where({ id: response.id }).first()).toEqual(response);
    expect(await db('audit_logs').where({ action: 'review.provider_id_rebound' }).whereRaw("metadata->>'clientId' = ?", [clientId])).toHaveLength(8);
    expect((await db('review_sync_state').where({ client_id: clientId }).first()).status).toBe('failed');
  });
});
