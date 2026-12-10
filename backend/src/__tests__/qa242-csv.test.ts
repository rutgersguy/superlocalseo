import { randomUUID } from 'crypto';
import { db } from '../db/connection';
import * as reports from '../controllers/report.controller';
import { exportCsv } from '../controllers/analytics.controller';

// Parse records independently of the production serializer, including embedded CR/LF.
function parse(text: string): Record<string, string>[] {
  const rows: string[][] = []; let row: string[] = [], cell = '', quoted = false;
  text = text.replace(/^\uFEFF/, '');
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (c === '"') {
      if (quoted && text[i + 1] === '"') { cell += '"'; i++; } else quoted = !quoted;
    } else if (!quoted && c === ',') { row.push(cell); cell = ''; }
    else if (!quoted && (c === '\r' || c === '\n')) {
      row.push(cell); rows.push(row); row = []; cell = '';
      if (c === '\r' && text[i + 1] === '\n') i++;
    } else cell += c;
  }
  if (cell || row.length) { row.push(cell); rows.push(row); }
  const headers = rows.shift()!;
  return rows.map(values => {
    expect(values).toHaveLength(headers.length);
    return Object.fromEntries(headers.map((header, i) => [header, values[i]]));
  });
}

describe('launch CSV evidence', () => {
  const userId = randomUUID(), clientId = randomUUID(), locationId = randomUUID();
  const otherClientId = randomUUID(), otherLocationId = randomUUID(), archivedId = randomUUID();
  const keywordId = randomUUID();
  const at = '2026-01-12T12:34:56.000Z';
  const reviewText = ['=SUM(1,2)', '+1+1', '-1+2', '@SUM(1,2)', ' \t=1+1', 'carriage\rreturn', 'quote "comma,\nand newline'];
  beforeAll(async () => {
    await db('users').insert({ id: userId, email: `csv-${userId}@example.invalid`, password_hash: 'isolated fixture' });
    await db('clients').insert([{ id: clientId, user_id: userId, business_name: 'CSV fixture' }, { id: otherClientId, user_id: userId, business_name: 'Other tenant' }]);
    await db('locations').insert([{ id: locationId, client_id: clientId, name: 'Active branch' }, { id: archivedId, client_id: clientId, name: 'Archived branch', archived_at: new Date() }, { id: otherLocationId, client_id: otherClientId, name: 'Other tenant' }]);
    await db('keywords').insert([{ id: keywordId, location_id: locationId, keyword: 'scoped keyword' }, { location_id: locationId, keyword: 'not checked' }]);
    await db('ranking_snapshots').insert([
      { id: '00000000-0000-4000-8000-000000000241', keyword_id: keywordId, location_id: locationId, search_engine: 'google', geo_location: 'Tulsa', rank: 9, rank_type: 'organic', pulled_at: at },
      { id: '00000000-0000-4000-8000-000000000242', keyword_id: keywordId, location_id: locationId, search_engine: 'google', geo_location: 'Tulsa', rank: 3, rank_type: 'local_pack', pulled_at: at },
      { keyword_id: keywordId, location_id: locationId, search_engine: 'google', geo_location: 'Jenks', rank: null, rank_type: 'organic', pulled_at: at },
      { keyword_id: keywordId, location_id: locationId, search_engine: 'bing', geo_location: 'Tulsa', rank: 12, rank_type: 'organic', pulled_at: at },
    ]);
    for (const id of [otherLocationId, archivedId]) {
      const [keyword] = await db('keywords').insert({ location_id: id, keyword: 'excluded keyword' }).returning('id');
      await db('ranking_snapshots').insert({ keyword_id: keyword.id, location_id: id, rank: 1 });
      await db('citation_snapshots').insert({ location_id: id, directory: 'excluded directory' });
    }
    await db('citation_snapshots').insert([
      { location_id: locationId, directory: 'Unverified', verification_status: 'unverified', listed: false, nap_match: false, unverified_reason: 'internal provider diagnostic' },
      { location_id: locationId, directory: 'Unknown NAP', verification_status: 'listed', listed: true, nap_match: false },
      { location_id: locationId, directory: 'Different NAP', verification_status: 'listed', listed: true, nap_match: false, nap_name_match: true, nap_address_match: false, nap_phone_match: null },
      { location_id: locationId, directory: 'Missing', verification_status: 'not_found', listed: false, nap_match: false },
    ]);
    await db('reviews').insert(reviewText.map((body, i) => ({ client_id: clientId, location_id: locationId, platform: 'google', external_review_id: `${userId}-${i}`, rating: 5, body })));
  });
  afterAll(async () => { await db('users').where({ id: userId }).delete(); });
  async function csv(handler: Function, query = {}) {
    let body = ''; const next = jest.fn();
    await handler({ clientId, query }, { setHeader: jest.fn(), send: (value: string) => { body = value; } }, next);
    expect(next).not.toHaveBeenCalled();
    return parse(body);
  }
  it('exports each latest engine/area observation, including not-found and never-checked keywords', async () => {
    const rows = await csv(reports.exportKeywords);
    expect(rows).toHaveLength(4);
    expect(rows).toEqual(expect.arrayContaining([
      expect.objectContaining({ Keyword: 'scoped keyword', 'Search Engine': 'google', 'Search Area': 'Tulsa', 'Current Rank': '3', 'Result Type': 'local_pack', 'Last Checked': '2026-01-12', 'Observed At': at, 'Observation Status': 'ranked' }),
      expect.objectContaining({ 'Search Engine': 'google', 'Search Area': 'Jenks', 'Current Rank': '', 'Observation Status': 'not_found' }),
      expect.objectContaining({ 'Search Engine': 'bing', 'Search Area': 'Tulsa', 'Current Rank': '12' }),
      expect.objectContaining({ Keyword: 'not checked', 'Current Rank': '', 'Last Checked': '', 'Observation Status': 'not_checked' }),
    ]));
  });
  it('keeps verification and unknown NAP separate from negative findings', async () => {
    const rows = await csv(reports.exportCitations);
    expect(rows).toHaveLength(4);
    expect(JSON.stringify(rows)).not.toContain('internal provider diagnostic');
    expect(Object.keys(rows[0])).not.toContain('Unverified Reason');
    expect(rows.find(r => r.Directory === 'Unverified')).toMatchObject({ Listed: 'Unverified', 'NAP Match': 'Unknown', 'Verification Status': 'unverified' });
    expect(rows.find(r => r.Directory === 'Unknown NAP')).toMatchObject({ Listed: 'Yes', 'NAP Match': 'Unknown' });
    expect(rows.find(r => r.Directory === 'Different NAP')).toMatchObject({ Listed: 'Yes', 'NAP Match': 'No', 'Phone Match': 'Unknown' });
    expect(rows.find(r => r.Directory === 'Missing')).toMatchObject({ Listed: 'No', 'NAP Match': 'Unknown' });
  });
  it('preserves all historical ranks with scope and exact observed time', async () => {
    const rows = await csv(reports.exportRankings);
    expect(rows).toHaveLength(4);
    expect(rows).toEqual(expect.arrayContaining([expect.objectContaining({ 'Search Area': 'Jenks', 'Result Type': 'organic', 'Observed At': at })]));
    const analytics = await csv(exportCsv, { type: 'rankings' });
    expect(analytics).toHaveLength(4);
    expect(analytics).toEqual(expect.arrayContaining([expect.objectContaining({ geo_location: 'Jenks', rank_type: 'organic', pulled_at: at })]));
  });
  it.each(['reports', 'analytics'])('%s review CSV preserves record boundaries and neutralizes spreadsheet formulas', async kind => {
    const rows = await csv(kind === 'reports' ? reports.exportReviews : exportCsv, { type: 'reviews' });
    const bodies = rows.map(row => row[kind === 'reports' ? 'Review Text' : 'body']);
    expect(bodies).toHaveLength(reviewText.length);
    for (const value of reviewText) expect(bodies).toContain(/^[\s]*[=+\-@]/.test(value) ? "'" + value : value);
  });
});
