import { db } from '../db/connection';
// The one-off operator script exports its guards/mutation for isolated DB rehearsal.
const { validatePlan, applyPlan, clientId, locationId, pairs, oldTime, duplicateTime, repairAction } = require('../../../scripts/repair-nerdbox-review-ids.cjs');

describe('guarded NerdBox duplicate repair rehearsal', () => {
  let userId: string;
  const route = { clientId, localLocationId: locationId, organizationId: '26', providerLocationId: '33', mode: 'legacy', revision: null };
  const foreignKeys = [{ table_name: 'review_responses', definition: 'FOREIGN KEY (review_id) REFERENCES reviews(id) ON DELETE CASCADE' }];
  async function fixture() {
    for (const [oldId, newId, originalUuid, duplicateUuid] of pairs) {
      const common = { client_id: clientId, location_id: locationId, emr_provider_location_id: '33', source: 'emr', platform: 'Google', author_name: `Fixture ${oldId}`, rating: 5, body: `Exact fixture ${oldId}`, review_date: new Date('2026-09-01'), status: 'new', sentiment: null, platform_url: null, replied: ['9', '15'].includes(oldId) };
      await db('reviews').insert([{ ...common, id: originalUuid, external_review_id: oldId, ingested_at: new Date(oldTime) }, { ...common, id: duplicateUuid, external_review_id: newId, ingested_at: new Date(duplicateTime) }]);
    }
    const rows = await db('reviews').where({ client_id: clientId });
    const snapshot = rows.filter(r => Number(r.external_review_id) >= 257).map(r => ({ id: r.external_review_id, platform: r.platform, author: r.author_name, rating: r.rating, body: r.body, date: r.review_date.toISOString(), replied: r.replied }));
    return { rows, snapshot, route, foreignKeys, responses: [], audits: [] };
  }
  beforeAll(async () => {
    // This suite only runs on the dedicated test DB; no live connection or API calls.
    expect(String(db.client.config.connection)).not.toContain('superlocalseo-postgres');
    userId = (await db('users').insert({ email: `repair-rehearsal-${Date.now()}@example.com`, password_hash: 'not-a-login' }).returning('id'))[0].id;
    await db('clients').insert({ id: clientId, user_id: userId, business_name: 'Isolated repair fixture' });
    await db('locations').insert({ id: locationId, client_id: clientId, name: 'Isolated repair fixture' });
  });
  beforeEach(async () => { await db('reviews').where({ client_id: clientId }).delete(); await db('audit_logs').where({ action: repairAction }).delete(); });
  afterAll(async () => { await db('users').where({ id: userId }).delete(); await db('audit_logs').where({ action: repairAction }).delete(); });
  it('retains eight original UUIDs and all original data; audits removed identities and the private backup hash', async () => {
    const input = await fixture();
    const originalIds = new Set(pairs.map((p: string[]) => p[2]));
    const originals = input.rows.filter(r => originalIds.has(r.id));
    const plan = validatePlan(input);
    expect(plan).toHaveLength(8);
    // Preview only built a plan and has not deleted or updated rows.
    expect(await db('reviews').where({ client_id: clientId })).toEqual(input.rows);
    await db.transaction(trx => applyPlan(trx, plan, route, 'a'.repeat(64)));
    const after = await db('reviews').where({ client_id: clientId });
    expect(after).toHaveLength(8);
    for (const original of originals) {
      const newId = pairs.find((p: string[]) => p[2] === original.id)[1];
      expect(after.find(r => r.id === original.id)).toEqual({ ...original, external_review_id: newId });
    }
    const audits = await db('audit_logs').where({ action: repairAction });
    expect(audits).toHaveLength(8);
    expect(new Set(audits.map(a => a.metadata.removedDuplicateUuid))).toEqual(new Set(pairs.map((p: string[]) => p[3])));
    for (const audit of audits) {
      expect(audit.metadata.backupSha256).toBe('a'.repeat(64));
      expect(JSON.stringify(audit.metadata)).not.toContain('Exact fixture');
    }
    expect(() => validatePlan({ ...input, rows: after })).toThrow('sixteen');
  });
  it.each(['manual state', 'new dependency', 'response', 'audit', 'timestamp', 'provider snapshot', 'saved content', 'local UUID'])('refuses changed %s before any mutation', async change => {
    const input: any = await fixture();
    const duplicate = input.rows.find((r: any) => r.id === pairs[0][3]);
    if (change === 'manual state') duplicate.status = 'flagged';
    if (change === 'new dependency') input.foreignKeys = [...foreignKeys, { table_name: 'new_history', definition: 'another foreign key' }];
    if (change === 'response') input.responses = [{ review_id: pairs[0][2] }];
    if (change === 'audit') input.audits = [{ resource_id: duplicate.id }];
    if (change === 'timestamp') duplicate.ingested_at = new Date();
    if (change === 'provider snapshot') input.snapshot.pop();
    if (change === 'saved content') duplicate.body = 'Different history';
    if (change === 'local UUID') duplicate.id = '00000000-0000-4000-8000-000000000000';
    expect(() => validatePlan(input)).toThrow();
    expect(await db('reviews').where({ client_id: clientId })).toHaveLength(16);
    expect(await db('audit_logs').where({ action: repairAction })).toHaveLength(0);
  });
  it('rolls back the complete repair if the second pair changes after planning', async () => {
    const input = await fixture(), plan = validatePlan(input);
    await db('reviews').where({ id: pairs[1][3] }).update({ external_review_id: 'unexpected' });
    await expect(db.transaction(trx => applyPlan(trx, plan, route, 'a'.repeat(64)))).rejects.toThrow('Duplicate changed');
    expect(await db('reviews').where({ client_id: clientId })).toHaveLength(16);
    expect((await db('reviews').where({ id: pairs[0][2] }).first()).external_review_id).toBe('9');
    expect(await db('audit_logs').where({ action: repairAction })).toHaveLength(0);
  });
});
