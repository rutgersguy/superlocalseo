import { confirmCbCampaign, findOrProvisionBlLocation, getCbCampaignLookup, getExactBlBusinessCategory, parseCbCampaign } from '../../services/brightlocal.service';
import { config } from '../../config';

// BrightLocal Management API public OpenAPI, read 2026-12-15:
// Campaign -> campaigns[] -> CampaignAggregated -> citations[] -> Citation.
describe('BrightLocal campaign response contract', () => {
  const order = { campaign_id: '123', paid: false, status: 'saved', citations_ordered: 0, publishers: [], citations: [] };
  it('recognizes only an explicitly unpaid empty saved primary order', () => {
    expect(parseCbCampaign({ campaign_id: 123, location_id: 55, campaigns: [order] }, '123')).toMatchObject({ status: 'saved', safeUnpaidDraft: true, locationId: 55 });
    for (const campaigns of [[], [order, { ...order, campaign_id: 'secondary' }], [{ ...order, paid: true }], [{ ...order, paid: undefined }], [{ ...order, citations_ordered: 10 }], [{ ...order, status: 'confirmed' }], [{ ...order, publishers: undefined }]]) {
      expect(parseCbCampaign({ campaign_id: 123, location_id: 55, campaigns }, '123').safeUnpaidDraft).toBe(false);
    }
  });
  it('reads nested directory status and profile_url without inventing verification or live dates', () => {
    const result = parseCbCampaign({ campaign_id: 123, location_id: 55, campaigns: [{ ...order, paid: true, status: 'in_progress', citations: [{ domain: 'yelp.com', status: 'pending_approval', profile_url: 'https://yelp.com/biz/example' }] }] }, '123');
    expect(result.citations).toEqual([{ domain: 'yelp.com', status: 'pending_approval', listingUrl: 'https://yelp.com/biz/example' }]);
    expect(result.safeUnpaidDraft).toBe(false);
  });
  describe('HTTP contract', () => {
    const originalKey = config.brightlocal.apiKey;
    beforeEach(() => { (config.brightlocal as { apiKey: string }).apiKey = 'fixture-only'; });
    afterEach(() => { jest.restoreAllMocks(); (config.brightlocal as { apiKey: string }).apiKey = originalKey; });
    it('never retries a paid 429 response', async () => {
      const fetch = jest.spyOn(global, 'fetch').mockResolvedValue(new Response('rate limited', { status: 429 }));
      await expect(confirmCbCampaign('123', { packageId: 'cb10', citations: ['yelp.com'], publishers: [] })).rejects.toThrow('429');
      expect(fetch).toHaveBeenCalledTimes(1);
    });
    it.each([
      { status: 503, body: {} }, { status: 200, body: {} }, { status: 200, body: { items: [] } },
      { status: 200, body: { total_count: 1, items: [] } }, { status: 200, body: { total_count: 1, items: [{}] } },
    ])('does not provision after ambiguous reference lookup %j', async fixture => {
      const fetch = jest.spyOn(global, 'fetch').mockResolvedValue(new Response(JSON.stringify(fixture.body), { status: fixture.status }));
      await expect(findOrProvisionBlLocation({ id: 'fixture-location', name: 'Fixture', address: '10 Main', phone: '3035550110', website: 'https://fixture.example' }, true, 1234)).rejects.toThrow();
      expect(fetch).toHaveBeenCalledTimes(1); expect(fetch.mock.calls[0][1]?.method).toBeUndefined();
    });
    it('reads available citations from the identified campaign, not a fuzzy list search', async () => {
      const fetch = jest.spyOn(global, 'fetch').mockImplementation(async input => String(input).endsWith('/lookup')
        ? new Response(JSON.stringify({ lookup_status: 'complete', citations: [] }))
        : new Response(JSON.stringify({ campaign_id: 123, available_citations: ['yelp.com'] })));
      expect((await getCbCampaignLookup('123')).availableCitations).toEqual(['yelp.com']);
      expect(fetch.mock.calls.map(call => call[0])).toEqual(expect.arrayContaining(['https://api.brightlocal.com/manage/v1/citation-builder/123']));
    });
    it('does not choose a fuzzy or ambiguous business category', async () => {
      const fetch = jest.spyOn(global, 'fetch').mockResolvedValue(new Response(JSON.stringify({ items: [{ id: 7, name: 'Personal Training' }, { id: 8, name: 'Physician' }] })));
      expect(await getExactBlBusinessCategory('Personal Training')).toBe(7);
      fetch.mockResolvedValue(new Response(JSON.stringify({ items: [{ id: 8, name: 'Physician' }] })));
      expect(await getExactBlBusinessCategory('Personal Training')).toBeNull();
      fetch.mockResolvedValue(new Response(JSON.stringify({ items: [{ id: 7, name: 'Personal Training' }, { id: 9, name: 'Personal Training' }] })));
      expect(await getExactBlBusinessCategory('Personal Training')).toBeNull();
    });
  });
});
