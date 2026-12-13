import { fetchReviews, readReplyState } from '../../services/embedmyreviews.service';
const row = { id: 142, location_id: 33, organization_id: 26, source: 'Google', date: '2026-01-01T00:00:00Z', rating: 5, author: 'Fixture', message: 'Review', reply: null, reply_date: null };
const removed = { source_status: 'removed', source_removed_at: '2026-12-12T00:00:00Z', source_last_seen_at: '2026-12-10T00:00:00Z', source_restored_at: null };
describe('provider review source presence', () => {
  const original = global.fetch;
  afterEach(() => { global.fetch = original; });
  it('retains removal evidence from a scoped snapshot', async () => {
    global.fetch = jest.fn().mockResolvedValue(new Response(JSON.stringify({ data: [{ ...row, ...removed }], meta: { current_page: 1, last_page: 1 } })));
    expect((await fetchReviews('fixture', { locationId: '33', organizationId: '26' })).reviews[0]).toMatchObject({ sourceStatus: 'removed', sourceRemovedAt: removed.source_removed_at, sourceLastSeenAt: removed.source_last_seen_at, sourceRestoredAt: null });
  });
  it('keeps omitted presence unknown and identifies restored as live', async () => {
    global.fetch = jest.fn().mockResolvedValue(new Response(JSON.stringify({ data: [row, { ...row, id: 143, source_status: 'live', source_restored_at: '2026-12-13T00:00:00Z' }], meta: { current_page: 1, last_page: 1 } })));
    const reviews = (await fetchReviews('fixture')).reviews;
    expect(reviews[0]).toMatchObject({ sourceStatus: null, sourceRemovedAt: undefined, sourceLastSeenAt: undefined, sourceRestoredAt: undefined });
    expect(reviews[1]).toMatchObject({ sourceStatus: 'live', sourceRestoredAt: '2026-12-13T00:00:00Z' });
  });
  it.each([{ source_status: 'restored' }, { source_status: 'removed', source_removed_at: 'bad-date' }, { source_status: 'live', source_restored_at: '0' }, { source_status: 'removed', source_removed_at: '2026-02-30T00:00:00Z' }, { source_status: 'removed', source_removed_at: '2026-12-13T00:00:00' }])('rejects invalid presence instead of silently inventing live state %#', async fields => {
    global.fetch = jest.fn().mockResolvedValue(new Response(JSON.stringify({ data: [{ ...row, ...fields }], meta: { current_page: 1, last_page: 1 } })));
    await expect(fetchReviews('fixture')).rejects.toThrow();
  });
  it('retains presence on the authoritative reply preflight read', async () => {
    global.fetch = jest.fn().mockResolvedValue(new Response(JSON.stringify({ data: { ...row, ...removed } })));
    expect(await readReplyState('fixture', '142')).toMatchObject({ sourceStatus: 'removed', sourceRemovedAt: removed.source_removed_at });
  });
});
