import request from 'supertest';
import app from '../app';
import { up as migratePresence, down as rollbackPresence } from '../db/migrations/20261213000000_review_source_presence';
import { db } from '../db/connection';
import { gatherReportData } from '../services/report.service';
import { encrypt } from '../utils/crypto';
import { processReviews } from '../jobs/reviews.job';
import { fetchAllReviews, readReplyState, replyToReview } from '../services/embedmyreviews.service';
import { reviewsQueue } from '../jobs/queue';
import { handleEmrWebhook } from '../controllers/emr_webhook.controller';
jest.mock('../services/embedmyreviews.service', () => ({ ...jest.requireActual('../services/embedmyreviews.service'), fetchAllReviews: jest.fn(), fetchCampaigns: jest.fn().mockResolvedValue([]), readReplyState: jest.fn(), replyToReview: jest.fn() }));
const review = (fields = {}) => ({ id: 'presence-142', platform: 'Google', author: 'Presence fixture', rating: 1, body: 'Saved review', date: new Date().toISOString(), url: null, replied: false, replyDate: null, replyText: null, hidden: false, avatarUrl: null, verified: null, ...fields });
const removed = { sourceStatus: 'removed', sourceRemovedAt: '2026-12-12T00:00:00Z', sourceLastSeenAt: '2026-12-10T00:00:00Z', sourceRestoredAt: null };
describe('retained review source presence', () => {
  let clientId: string, locationId: string, token: string;
  const email = `source-presence-${Date.now()}@example.com`;
  const run = () => processReviews({ data: { clientId, emrOnly: true } } as any);
  const post = (id: string, path: string, body = {}) => request(app).post(`/api/reviews/${id}/${path}`).set('Authorization', `Bearer ${token}`).send(body);
  const get = (path: string) => request(app).get(path).set('Authorization', `Bearer ${token}`);
  beforeAll(async () => {
    await request(app).post('/api/auth/register').send({ email, password: 'Password123!', businessName: 'Presence fixture' });
    const user = await db('users').where({ email }).first(); clientId = (await db('clients').where({ user_id: user.id }).first()).id;
    token = (await request(app).post('/api/auth/login').send({ email, password: 'Password123!' })).body.data.accessToken;
    await db('clients').where({ id: clientId }).update({ emr_organization_id: 887810, emr_location_id: 887811 });
    locationId = (await db('locations').insert({ client_id: clientId, name: 'Presence fixture' }).returning('id'))[0].id;
    await db('integrations').where({ client_id: clientId, provider: 'embedmyreviews' }).delete();
    await db('integrations').insert({ client_id: clientId, provider: 'embedmyreviews', status: 'connected', api_key_encrypted: encrypt('fixture') });
    jest.spyOn(reviewsQueue, 'add').mockResolvedValue({} as never);
  });
  afterAll(async () => { await db('users').where({ email }).delete(); });
  beforeEach(async () => { jest.clearAllMocks(); await db('reviews').where({ client_id: clientId }).delete(); (fetchAllReviews as jest.Mock).mockResolvedValue([review()]); await run(); });
  it('adds nullable fields on a fresh schema and preserves evidence across rollback and reapply', async () => {
    const rollbackFixture = new Error('rollback isolated migration fixture');
    await expect(db.transaction(async trx => {
      await trx.raw('CREATE SCHEMA review_presence_migration_fixture');
      await trx.raw('SET LOCAL search_path TO review_presence_migration_fixture');
      await trx.schema.createTable('reviews', table => { table.integer('id').primary(); });
      await trx('reviews').insert({ id: 1 });
      await migratePresence(trx);
      expect((await trx('reviews').where({ id: 1 }).first()).source_status).toBeNull();
      await trx('reviews').where({ id: 1 }).update({ source_status: 'removed', source_removed_at: new Date(removed.sourceRemovedAt) });
      await rollbackPresence(trx); await migratePresence(trx);
      expect(await trx('reviews').where({ id: 1 }).first()).toMatchObject({ source_status: 'removed', source_removed_at: new Date(removed.sourceRemovedAt) });
      throw rollbackFixture;
    })).rejects.toBe(rollbackFixture);
  });
  it('retains the review and reply identity when removed and restored', async () => {
    await run(); const before = await db('reviews').where({ client_id: clientId }).first();
    const [reply] = await db('review_responses').insert({ client_id: clientId, review_id: before.id, draft_body: 'Retained draft', status: 'draft' }).returning('*');
    (fetchAllReviews as jest.Mock).mockResolvedValueOnce([review(removed)]); await run();
    expect(await db('reviews').where({ id: before.id }).first()).toMatchObject({ source_status: 'removed', external_review_id: 'presence-142' });
    expect((await get('/api/reviews')).body.data.reviews[0]).toMatchObject({ id: before.id, sourceStatus: 'removed' });
    (fetchAllReviews as jest.Mock).mockResolvedValueOnce([review({ sourceStatus: 'live', sourceRemovedAt: null, sourceLastSeenAt: null, sourceRestoredAt: '2026-12-13T00:00:00Z' })]); await run();
    expect(await db('reviews').where({ id: before.id }).first()).toMatchObject({ source_status: 'live', source_restored_at: new Date('2026-12-13T00:00:00Z') });
    expect((await db('review_responses').where({ review_id: before.id }).first()).id).toBe(reply.id);
  });
  it('never infers removal from absent rows or erases known metadata when later snapshots omit it', async () => {
    const before = await db('reviews').where({ client_id: clientId }).first();
    expect(before.source_status).toBeNull();
    (fetchAllReviews as jest.Mock).mockResolvedValueOnce([]); await run();
    expect((await db('reviews').where({ id: before.id }).first()).source_status).toBeNull();
    (fetchAllReviews as jest.Mock).mockResolvedValueOnce([review(removed)]); await run();
    (fetchAllReviews as jest.Mock).mockResolvedValueOnce([]); await run();
    await run();
    expect(await db('reviews').where({ id: before.id }).first()).toMatchObject({ source_status: 'removed', source_removed_at: new Date(removed.sourceRemovedAt) });
    expect((await post(before.id, 'publish', { body: 'Must not post' })).status).toBe(409);
    const restored = { sourceStatus: 'live', sourceRestoredAt: '2026-12-13T00:00:00Z' };
    (fetchAllReviews as jest.Mock).mockResolvedValueOnce([review(restored)]); await run(); await run();
    expect(await db('reviews').where({ id: before.id }).first()).toMatchObject({ source_status: 'live', source_restored_at: new Date(restored.sourceRestoredAt) });
    expect((await get('/api/reviews?sourceStatus=restored')).body.data.total).toBe(1);
    (fetchAllReviews as jest.Mock).mockResolvedValueOnce([review({ sourceStatus: 'live', sourceRestoredAt: null })]); await run();
    expect((await get('/api/reviews?sourceStatus=restored')).body.data.total).toBe(0);
  });
  it('preserves omitted timestamps on an explicit live observation but accepts explicit timestamp clearing', async () => {
    const saved = await db('reviews').where({ client_id: clientId }).first();
    const fields = { sourceStatus: 'live', sourceLastSeenAt: '2026-12-10T00:00:00Z', sourceRestoredAt: '2026-12-13T00:00:00Z' };
    (fetchAllReviews as jest.Mock).mockResolvedValueOnce([review(fields)]); await run();
    (fetchAllReviews as jest.Mock).mockResolvedValueOnce([review({ sourceStatus: 'live' })]); await run();
    expect(await db('reviews').where({ id: saved.id }).first()).toMatchObject({ source_status: 'live', source_last_seen_at: new Date(fields.sourceLastSeenAt), source_restored_at: new Date(fields.sourceRestoredAt) });
    (fetchAllReviews as jest.Mock).mockResolvedValueOnce([review({ sourceStatus: 'live', sourceLastSeenAt: null, sourceRestoredAt: null })]); await run();
    expect(await db('reviews').where({ id: saved.id }).first()).toMatchObject({ source_status: 'live', source_last_seen_at: null, source_restored_at: null });
  });
  it('excludes removed reviews from current totals, trends and widgets while retaining both exports and inbox filters', async () => {
    (fetchAllReviews as jest.Mock).mockResolvedValueOnce([
      review({ ...removed, rating: 1 }),
      review({ id: 'live', sourceStatus: 'live', rating: 5 }),
      review({ id: 'unknown', rating: 3 }),
    ]); await run();
    const metrics = await get('/api/metrics');
    expect(metrics.status).toBe(200); expect(metrics.body.data).toMatchObject({ totalReviews: 2, avgRating: 4, newReviewsThisMonth: 2 });
    const trend = await get('/api/analytics/reviews/trend?days=90');
    expect(trend.body.data.volume).toHaveLength(1); expect(trend.body.data.volume[0].Google).toBe(2);
    expect(trend.body.data.sentiment[0].avgRating).toBe(4);
    for (const sourceStatus of ['live', 'removed', 'unknown']) expect((await get(`/api/reviews?sourceStatus=${sourceStatus}`)).body.data.total).toBe(1);
    expect((await get('/api/reviews')).body.data.total).toBe(3);
    const health = (await get('/api/reviews/sync-status')).body.data.locations[0];
    expect(health).toMatchObject({ storedCount: 3, sourceCount: 3, removedCount: 1, unknownPresenceCount: 1 });
    const competitor = await get('/api/competitors');
    expect(competitor.body.data.clientStats).toMatchObject({ reviewCount: 2, avgRating: 4 });
    const now = new Date();
    const report = await gatherReportData(clientId, now.getUTCMonth() + 1, now.getUTCFullYear());
    expect(report.reviews).toMatchObject({ total: 2, newThisMonth: 2, avgRating: 4 });
    const widget = await get('/api/widget');
    await db('clients').where({ id: clientId }).update({ widget_config: JSON.stringify({ minRating: 1, maxCount: 10 }) });
    const publicWidget = await request(app).get(`/api/widget/${widget.body.data.widgetKey}`);
    expect(publicWidget.status).toBe(200); expect(publicWidget.body.data.reviews).toHaveLength(2);
    for (const path of ['/api/reports/export/reviews', '/api/analytics/export?type=reviews']) {
      const exported = await get(path); expect(exported.status).toBe(200);
      expect(exported.text).toContain('removed'); expect(exported.text).toContain('unknown'); expect(exported.text).toContain('live');
      expect(exported.text.toLowerCase().replaceAll(' ', '_')).toContain('source_restored_at');
    }
  });
  it('blocks drafting, approval and publication for known removals without calling the provider', async () => {
    const saved = await db('reviews').where({ client_id: clientId }).first();
    await db('review_responses').insert({ client_id: clientId, review_id: saved.id, draft_body: 'Keep this draft', status: 'draft' });
    (fetchAllReviews as jest.Mock).mockResolvedValueOnce([review(removed)]); await run();
    expect((await post(saved.id, 'response/draft')).status).toBe(409);
    expect((await request(app).patch(`/api/reviews/${saved.id}/response`).set('Authorization', `Bearer ${token}`).send({ approve: true })).status).toBe(409);
    const result = await post(saved.id, 'publish', { body: 'Must not post' });
    expect(result.status).toBe(409); expect(result.body.error.code).toBe('REVIEW_REMOVED');
    expect(readReplyState).not.toHaveBeenCalled(); expect(replyToReview).not.toHaveBeenCalled();
    expect((await db('review_responses').where({ review_id: saved.id }).first()).draft_body).toBe('Keep this draft');
  });
  const upstream = (fields = {}) => ({ id: 'presence-142', organizationId: '887810', locationId: '887811', source: 'Google', reply: null, replyDate: null, ...fields });
  it('records authoritative preflight removal and refuses the public write', async () => {
    const saved = await db('reviews').where({ client_id: clientId }).first();
    (readReplyState as jest.Mock).mockResolvedValueOnce(upstream(removed));
    expect((await post(saved.id, 'publish', { body: 'Must not post' })).status).toBe(409);
    expect(replyToReview).not.toHaveBeenCalled();
    expect((await db('reviews').where({ id: saved.id }).first()).source_status).toBe('removed');
  });
  it('allows read-only reconciliation of an uncertain removed review, including omitted presence metadata', async () => {
    const saved = await db('reviews').where({ client_id: clientId }).first();
    await db('review_responses').insert({ client_id: clientId, review_id: saved.id, draft_body: 'Previously attempted', final_body: 'Previously attempted', status: 'uncertain' });
    (fetchAllReviews as jest.Mock).mockResolvedValueOnce([review(removed)]); await run();
    (readReplyState as jest.Mock).mockResolvedValueOnce(upstream());
    expect((await post(saved.id, 'reconcile')).body.data).toMatchObject({ published: false, retryAllowed: false });
    expect((await db('reviews').where({ id: saved.id }).first()).source_status).toBe('removed');
    (readReplyState as jest.Mock).mockResolvedValueOnce(upstream({ ...removed, reply: 'Previously attempted' }));
    expect((await post(saved.id, 'reconcile')).body.data.published).toBe(true);
    expect((await db('review_responses').where({ review_id: saved.id }).first()).status).toBe('posted');
    expect(replyToReview).not.toHaveBeenCalled();
  });
  it('does not let an older in-flight import erase newer reply-preflight removal evidence', async () => {
    const saved = await db('reviews').where({ client_id: clientId }).first();
    let release!: (rows: any[]) => void, started!: () => void;
    const ready = new Promise<void>(resolve => { started = resolve; });
    (fetchAllReviews as jest.Mock).mockImplementationOnce(() => { started(); return new Promise(resolve => { release = resolve; }); });
    const pending = run(); await ready;
    (readReplyState as jest.Mock).mockResolvedValueOnce(upstream(removed));
    expect((await post(saved.id, 'publish', { body: 'Must not post' })).status).toBe(409);
    release([review({ sourceStatus: 'live' })]); await pending;
    expect((await db('reviews').where({ id: saved.id }).first()).source_status).toBe('removed');
    expect(replyToReview).not.toHaveBeenCalled();
  });
  it('does not let an older reply-preflight read erase a newer import removal', async () => {
    const saved = await db('reviews').where({ client_id: clientId }).first();
    let release!: (state: any) => void, started!: () => void;
    const ready = new Promise<void>(resolve => { started = resolve; });
    (readReplyState as jest.Mock).mockImplementationOnce(() => { started(); return new Promise(resolve => { release = resolve; }); });
    const pending = post(saved.id, 'publish', { body: 'Must not post' }).then(result => result);
    await ready;
    (fetchAllReviews as jest.Mock).mockResolvedValueOnce([review(removed)]); await run();
    release(upstream({ sourceStatus: 'live' }));
    expect((await pending).status).toBe(409);
    expect((await db('reviews').where({ id: saved.id }).first()).source_status).toBe('removed');
    expect(replyToReview).not.toHaveBeenCalled();
  });
  it('refuses an authoritative removed preflight even when an earlier live import commits during that read', async () => {
    const saved = await db('reviews').where({ client_id: clientId }).first();
    let releaseImport!: (rows: any[]) => void, importStarted!: () => void;
    const importReady = new Promise<void>(resolve => { importStarted = resolve; });
    (fetchAllReviews as jest.Mock).mockImplementationOnce(() => { importStarted(); return new Promise(resolve => { releaseImport = resolve; }); });
    const pendingImport = run(); await importReady;
    let releasePreflight!: (state: any) => void, preflightStarted!: () => void;
    const preflightReady = new Promise<void>(resolve => { preflightStarted = resolve; });
    (readReplyState as jest.Mock).mockImplementationOnce(() => { preflightStarted(); return new Promise(resolve => { releasePreflight = resolve; }); });
    const pendingReply = post(saved.id, 'publish', { body: 'Must not post' }).then(result => result);
    await preflightReady;
    releaseImport([review({ sourceStatus: 'live' })]); await pendingImport;
    releasePreflight(upstream(removed));
    expect((await pendingReply).status).toBe(409);
    expect(replyToReview).not.toHaveBeenCalled();
  });
  it.each(['review-removed', 'review-restored'])('uses %s only to schedule a tenant-scoped authoritative read', async webhook_event => {
    const before = await db('reviews').where({ client_id: clientId }).first();
    const res: any = { json: jest.fn(), status: jest.fn().mockReturnThis() };
    await handleEmrWebhook({ body: { webhook_event, organization_id: 887810, location_id: 887811, id: 142, source_status: 'removed' } } as any, res);
    expect(reviewsQueue.add).toHaveBeenCalledWith('provider-webhook-import', expect.objectContaining({ clientId, locationId, emrOnly: true }), expect.anything());
    expect(await db('reviews').where({ id: before.id }).first()).toEqual(before);
  });
});
