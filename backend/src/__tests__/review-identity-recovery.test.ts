import { db } from '../db/connection';
import { reconcileEmrReviewIds } from '../services/review_identity_recovery';
import { resolveProviderRoute, withProviderRoute, ProviderRoute } from '../services/provider_routing';
import type { EMRReview } from '../services/embedmyreviews.service';

describe('complete EMR snapshot identity recovery', () => {
  let clientId: string, userId: string, locationId: string, otherLocationId: string, route: ProviderRoute;
  const snapshot = (id = '257', overrides: Partial<EMRReview> = {}): EMRReview => ({
    id, platform: 'Google', author: 'Exact author', rating: 5, body: 'Exact review text',
    date: '2026-09-01T12:00:00Z', url: null, replied: false, replyDate: null,
    replyText: null, hidden: false, avatarUrl: null, verified: null, ...overrides,
  });
  const saved = async (externalId = '9', overrides: Record<string, unknown> = {}) => {
    const [row] = await db('reviews').insert({ client_id: clientId, location_id: locationId,
      emr_provider_location_id: route.providerLocationId, source: 'emr', platform: 'Google',
      external_review_id: externalId, author_name: 'Exact author', rating: 5,
      body: 'Exact review text', review_date: new Date('2026-09-01T12:00:00Z'),
      status: 'flagged', sentiment: 'positive', ingested_at: new Date('2026-09-02'), ...overrides,
    }).returning('*');
    return row;
  };
  const recover = (reviews: EMRReview[]) => withProviderRoute(route, trx => reconcileEmrReviewIds(trx, route, reviews));
  beforeAll(async () => {
    [userId] = (await db('users').insert({ email: `identity-recovery-${Date.now()}@example.com`, password_hash: 'not-a-login' }).returning('id')).map(r => r.id);
    [clientId] = (await db('clients').insert({ user_id: userId, business_name: 'Identity recovery fixture', emr_organization_id: 885800, emr_location_id: 885801 }).returning('id')).map(r => r.id);
    [locationId] = (await db('locations').insert({ client_id: clientId, name: 'Identity recovery fixture' }).returning('id')).map(r => r.id);
    route = (await resolveProviderRoute(clientId))!;
    // A second tenant supplies a valid foreign location for provenance-negative cases.
    const [otherUser] = await db('users').insert({ email: `identity-recovery-other-${Date.now()}@example.com`, password_hash: 'not-a-login' }).returning('id');
    const [otherClient] = await db('clients').insert({ user_id: otherUser.id, business_name: 'Other fixture' }).returning('id');
    [otherLocationId] = (await db('locations').insert({ client_id: otherClient.id, name: 'Other fixture' }).returning('id')).map(r => r.id);
  });
  beforeEach(async () => { await db('reviews').where({ client_id: clientId }).delete(); await db('audit_logs').where({ action: 'review.provider_id_rebound' }).whereRaw("metadata->>'clientId' = ?", [clientId]).delete(); });
  afterAll(async () => {
    const otherLocation = await db('locations').where({ id: otherLocationId }).first();
    const otherClient = await db('clients').where({ id: otherLocation.client_id }).first();
    await db('users').whereIn('id', [userId, otherClient.user_id]).delete();
    await db('audit_logs').where({ action: 'review.provider_id_rebound' }).whereRaw("metadata->>'clientId' = ?", [clientId]).delete();
  });

  it('rebinds eight replacement IDs exactly once while retaining local identity, manual state, replies and audit', async () => {
    const originals: Awaited<ReturnType<typeof saved>>[] = [];
    for (let i = 0; i < 8; i++) originals.push(await saved(String(9 + i), { author_name: `Author ${i}` }));
    const [response] = await db('review_responses').insert({ client_id: clientId, review_id: originals[0].id,
      draft_body: 'Draft history', final_body: 'Approved reply', status: 'posted',
      publishing_started_at: new Date('2026-09-03'), publish_route: JSON.stringify(route),
    }).returning('*');
    const reviews = originals.map((_, i) => snapshot(String(257 + i), { author: `Author ${i}` }));
    expect(await recover(reviews)).toBe(8);
    expect(await recover(reviews)).toBe(0);
    const rows = await db('reviews').where({ client_id: clientId });
    expect(rows).toHaveLength(8);
    for (let i = 0; i < 8; i++) expect(rows.find(r => r.id === originals[i].id)).toEqual({ ...originals[i], external_review_id: String(257 + i) });
    expect(await db('review_responses').where({ id: response.id }).first()).toEqual(response);
    const audits = await db('audit_logs').where({ action: 'review.provider_id_rebound' }).whereRaw("metadata->>'clientId' = ?", [clientId]);
    expect(audits).toHaveLength(8);
    expect(audits.find(a => a.resource_id === originals[0].id).metadata).toMatchObject({ oldExternalId: '9', newExternalId: '257', clientId, route });
  });
  it('does not rebind when the old ID remains in the complete snapshot', async () => {
    const old = await saved();
    expect(await recover([snapshot('9'), snapshot()])).toBe(0);
    expect((await db('reviews').where({ id: old.id }).first()).external_review_id).toBe('9');
  });
  it('does not merge an already inserted duplicate', async () => {
    await saved(); await saved('257');
    expect(await recover([snapshot()])).toBe(0);
    expect(await db('reviews').where({ client_id: clientId })).toHaveLength(2);
  });
  it('does not guess among duplicate old tuples or duplicate incoming tuples', async () => {
    await saved(); await saved('10');
    expect(await recover([snapshot()])).toBe(0);
    await db('reviews').where({ client_id: clientId, external_review_id: '10' }).delete();
    expect(await recover([snapshot(), snapshot('258')])).toBe(0);
  });
  it.each([
    ['author', { author: 'Exact author ' }], ['body', { body: 'Exact review text ' }],
    ['rating', { rating: 4 }], ['platform', { platform: 'Facebook' }],
    ['date', { date: '2026-09-01T12:00:01Z' }], ['invalid date', { date: 'unknown' }],
  ])('requires exact %s rather than semantic similarity', async (_name, changes) => {
    await saved(); expect(await recover([snapshot('257', changes as Partial<EMRReview>)])).toBe(0);
  });
  it.each([
    ['other source', { source: 'gbp' }], ['other provider route', { emr_provider_location_id: '885899' }],
    ['unknown provider route', { emr_provider_location_id: null }], ['unknown local route', { location_id: null }],
    ['missing author', { author_name: null }], ['missing date', { review_date: null }],
  ])('does not rebind %s', async (_name, changes) => {
    await saved('9', changes); expect(await recover([snapshot()])).toBe(0);
  });
  it('cannot change another tenant or local location', async () => {
    const other = await db('locations').where({ id: otherLocationId }).first();
    const foreign = await saved('9', { client_id: other.client_id, location_id: otherLocationId });
    const wrongLocation = await saved('10', { location_id: otherLocationId });
    expect(await recover([snapshot()])).toBe(0);
    expect((await db('reviews').where({ id: foreign.id }).first()).external_review_id).toBe('9');
    expect((await db('reviews').where({ id: wrongLocation.id }).first()).external_review_id).toBe('10');
  });
  it.each(['publishing', 'uncertain'])('aborts a snapshot during %s publication instead of inserting a duplicate', async status => {
    const old = await saved();
    await db('review_responses').insert({ client_id: clientId, review_id: old.id, draft_body: 'Approved reply', status });
    await expect(recover([snapshot()])).rejects.toThrow('publication');
    expect((await db('reviews').where({ id: old.id }).first()).external_review_id).toBe('9');
    expect(await db('audit_logs').where({ resource_id: old.id })).toHaveLength(0);
  });
  it('rolls back any previous rebind if a later candidate has uncertain publication', async () => {
    const old = await saved();
    const blocked = await saved('10', { author_name: 'Other author' });
    await db('review_responses').insert({ client_id: clientId, review_id: blocked.id, draft_body: 'Approved reply', status: 'uncertain' });
    await expect(recover([snapshot(), snapshot('258', { author: 'Other author' })])).rejects.toThrow('publication');
    expect((await db('reviews').where({ id: old.id }).first()).external_review_id).toBe('9');
    expect(await db('audit_logs').where({ resource_id: old.id })).toHaveLength(0);
  });
});
