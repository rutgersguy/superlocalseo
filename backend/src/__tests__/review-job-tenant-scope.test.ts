import { randomUUID } from 'crypto';
import { db } from '../db/connection';
import { processReviews } from '../jobs/reviews.job';
import { syncGBPReviews } from '../services/gbp.service';
import { syncFacebookReviews } from '../services/facebook.service';

jest.mock('../services/gbp.service', () => ({ ...jest.requireActual('../services/gbp.service'), syncGBPReviews: jest.fn() }));
jest.mock('../services/facebook.service', () => ({ ...jest.requireActual('../services/facebook.service'), syncFacebookReviews: jest.fn() }));

describe('Review job tenant scope across direct providers', () => {
  const ownerIds = [randomUUID(), randomUUID()];
  const clientIds = [randomUUID(), randomUUID()];
  const oldFlag = process.env.GBP_SYNC_ENABLED;
  beforeAll(async () => {
    delete process.env.GBP_SYNC_ENABLED;
    for (let i = 0; i < 2; i++) {
      await db('users').insert({ id: ownerIds[i], email: `review-scope-${ownerIds[i]}@example.test`, password_hash: 'fixture' });
      await db('clients').insert({ id: clientIds[i], user_id: ownerIds[i], business_name: `Scope fixture ${i}` });
      await db('integrations').insert([
        { client_id: clientIds[i], provider: 'google', status: 'connected', oauth_access_token: `google-access-${i}`, oauth_refresh_token: `google-refresh-${i}` },
        { client_id: clientIds[i], provider: 'facebook', status: 'connected', oauth_access_token: `facebook-access-${i}`, external_account_id: `facebook-page-${i}` },
      ]);
    }
  });
  beforeEach(() => { jest.clearAllMocks(); });
  afterAll(async () => {
    await db('users').whereIn('id', ownerIds).delete();
    if (oldFlag === undefined) delete process.env.GBP_SYNC_ENABLED; else process.env.GBP_SYNC_ENABLED = oldFlag;
  });
  it('reads only the requested customer’s Google and Facebook integrations', async () => {
    await processReviews({ data: { clientId: clientIds[0] } } as any);
    expect(syncGBPReviews).toHaveBeenCalledTimes(1);
    expect(syncGBPReviews).toHaveBeenCalledWith(clientIds[0], 'google-access-0', 'google-refresh-0', null);
    expect(syncFacebookReviews).toHaveBeenCalledTimes(1);
    expect(syncFacebookReviews).toHaveBeenCalledWith(clientIds[0], 'facebook-page-0', 'facebook-access-0');
    expect((await db('integrations').where({ client_id: clientIds[1], provider: 'google' }).first()).status).toBe('connected');
  });
  it('does not fall back to other customers when the requested client has no integration', async () => {
    await processReviews({ data: { clientId: randomUUID() } } as any);
    expect(syncGBPReviews).not.toHaveBeenCalled();
    expect(syncFacebookReviews).not.toHaveBeenCalled();
  });
});
