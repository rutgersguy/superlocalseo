/** Provider payload simulations against the real authenticated routes and isolated PostgreSQL. */
import request from 'supertest';
import { db } from '../db/connection';
import { issueTokens } from '../services/auth.service';
import { mappingIdentity } from '../services/provider_mapping.service';

jest.mock('../config', () => {
  const { config } = jest.requireActual('../config');
  return { config: { ...config, embedmyreviews: { ...config.embedmyreviews, webhookToken: 'feedback-update-fixture', webhookSecret: '' } } };
});
const app = require('../app').default;

describe('vendor private-feedback update delivery', () => {
  const org = 891206, foreignOrg = 891207, providerLocation = 8912061;
  const createdAt = '2026-12-01T10:00:00.000Z';
  const updatedAt = '2026-12-02T10:00:00.000Z';
  let clientId: string, otherClient: string, locationId: string, siblingId: string, ownerId: string, token: string;
  const users: string[] = [];
  const snapshot = (id: string, changes: Record<string, unknown> = {}) => ({
    webhook_event: 'private-feedback-created', id, organization_id: org, location_id: providerLocation,
    author: 'Alex Morgan', email: 'alex@example.com', phone: '+15551234567', rating: 2, message: 'Original response',
    replied: false, reply_message: null, reply_published_on: null, source: 'email', source_name: 'Campaign form',
    created_at: createdAt, updated_at: createdAt, ...changes,
  });
  const send = (payload: object, path = '/webhooks/emr') => request(app).post(path).set('x-webhook-token', 'feedback-update-fixture').send(payload);
  const row = (id: string) => db('private_feedback').where({ emr_feedback_id: id }).first();

  beforeAll(async () => {
    for (const label of ['owner', 'foreign']) {
      const [user] = await db('users').insert({ email: `vendor-feedback-${label}-${Date.now()}@example.com`, password_hash: 'unused-isolated-fixture' }).returning('*');
      users.push(user.id);
      const [client] = await db('clients').insert({ user_id: user.id, business_name: 'Private feedback simulation', product_line: 'pro' }).returning('*');
      if (label === 'owner') { clientId = client.id; ownerId = user.id; } else otherClient = client.id;
    }
    const locations = await db('locations').insert([
      { client_id: clientId, name: 'First simulated branch', google_place_id: 'ChIJ-feedback-first' },
      { client_id: clientId, name: 'Sibling simulated branch', google_place_id: 'ChIJ-feedback-sibling' },
      { client_id: otherClient, name: 'Foreign simulated branch', google_place_id: 'ChIJ-feedback-foreign' },
    ]).returning('*');
    [locationId, siblingId] = locations.map(location => location.id);
    await db('provider_organization_owners').insert([{ organization_id: String(org), client_id: clientId }, { organization_id: String(foreignOrg), client_id: otherClient }]);
    for (const [i, location] of locations.entries()) await db('provider_location_mappings').insert({
      client_id: location.client_id, location_id: location.id, organization_id: String(i === 2 ? foreignOrg : org),
      provider_location_id: String(providerLocation + i), google_place_id: location.google_place_id, revision: 1,
      evidence: JSON.stringify({ localIdentity: mappingIdentity(location) }), note: 'Isolated provider payload simulation', verified_at: new Date(),
    });
    token = (await issueTokens(ownerId, 'client')).accessToken;
  });
  beforeEach(async () => { await db('private_feedback').whereIn('client_id', [clientId, otherClient]).delete(); });
  afterAll(async () => { await db('users').whereIn('id', users).delete(); });

  it.each(['/webhooks/emr', '/api/reviews/webhook'])('updates saved source fields through %s while preserving local workflow and receipt', async path => {
    const id = `versioned-${path}`;
    expect((await send(snapshot(id), path)).body).toEqual({ received: true });
    const original = await row(id);
    expect((await request(app).patch(`/api/reviews/feedback/${original.id}`).set('Authorization', `Bearer ${token}`).send({ version: 0, status: 'in_progress', assignedUserId: ownerId, notes: 'Keep the local task' })).status).toBe(200);
    const local = await row(id);
    const result = await send(snapshot(id, { webhook_event: 'private-feedback-updated', updated_at: updatedAt, rating: 4, message: 'Corrected response', author: 'Taylor Morgan', email: 'taylor@example.com', phone: '+15557654321', replied: true, reply_message: 'Vendor response', reply_published_on: updatedAt }), path);
    expect(result.status).toBe(200); expect(result.body).toEqual({ received: true });
    const saved = await row(id);
    expect(saved).toMatchObject({ rating: 4, message: 'Corrected response', contact_name: 'Taylor Morgan', contact_email: 'taylor@example.com', contact_phone: '+15557654321', source: 'emr', vendor_replied: true, vendor_reply_message: 'Vendor response', vendor_organization_id: String(org), vendor_location_id: String(providerLocation) });
    for (const field of ['received_at', 'created_at', 'follow_up_status', 'follow_up_notes', 'follow_up_version', 'assigned_user_id', 'follow_up_updated_at', 'follow_up_updated_by', 'contact_consent']) expect(saved[field]).toEqual(local[field]);
    expect(saved.vendor_updated_at.toISOString()).toBe(updatedAt);
    const listed = await request(app).get('/api/reviews/feedback').set('Authorization', `Bearer ${token}`);
    expect(listed.status).toBe(200);
    expect(listed.body.data.feedback[0]).toMatchObject({ message: 'Corrected response', rating: 4, contactName: 'T*** M***', contactEmail: 't***@example.com', status: 'in_progress', notes: 'Keep the local task', version: 1, receivedAt: createdAt });
    const csv = await request(app).get('/api/reviews/feedback/export').set('Authorization', `Bearer ${token}`);
    expect(csv.status).toBe(200); expect(csv.text).toContain('Corrected response'); expect(csv.text).not.toContain('Keep the local task'); expect(csv.text).not.toContain('taylor@example.com');
  });

  it('accepts an update as the first known snapshot and ignores duplicates, equal-version conflicts and delayed creates', async () => {
    const fresh = snapshot('first-update', { webhook_event: 'private-feedback-updated', updated_at: updatedAt, message: 'Latest first' });
    expect((await send(fresh)).status).toBe(200);
    const original = await row('first-update');
    for (const event of [fresh, { ...fresh, message: 'Conflicting same timestamp' }, snapshot('first-update')]) expect((await send(event)).status).toBe(200);
    expect(await row('first-update')).toEqual(original);
  });

  it('keeps the newest version under concurrent deliveries, including fractional timestamps', async () => {
    await send(snapshot('concurrent'));
    const responses = await Promise.all(['000101', '000100', '000102', '000101'].map(fraction => send(snapshot('concurrent', { webhook_event: 'private-feedback-updated', updated_at: `2026-12-02T10:00:00.${fraction}Z`, message: fraction }))));
    expect(responses.map(response => response.status)).toEqual([200, 200, 200, 200]);
    expect((await row('concurrent')).message).toBe('000102');
  });

  it('preserves absent fields in sparse updates, honors explicit null, and prefers author over raw meta or legacy names', async () => {
    await send(snapshot('sparse', { campaign_id: 'original-campaign', first_name: 'Wrong', last_name: 'Name', meta: { name: 'Also wrong' } }));
    expect((await row('sparse')).contact_name).toBe('Alex Morgan');
    await send({ webhook_event: 'private-feedback-updated', organization_id: org, location_id: providerLocation, id: 'sparse', updated_at: updatedAt, message: 'Sparse edit' });
    expect(await row('sparse')).toMatchObject({ message: 'Sparse edit', contact_name: 'Alex Morgan', contact_email: 'alex@example.com', contact_phone: '+15551234567', rating: 2, campaign_id: 'original-campaign' });
    await send({ webhook_event: 'private-feedback-updated', organization_id: org, location_id: providerLocation, id: 'sparse', updated_at: '2026-12-03T10:00:00Z', message: null, author: null, email: null, phone: null, rating: null, campaign_id: null });
    expect(await row('sparse')).toMatchObject({ message: null, contact_name: null, contact_email: null, contact_phone: null, rating: null, campaign_id: null });
    const legacy = snapshot('legacy-name'); delete (legacy as Record<string, unknown>).author;
    await send({ event: 'private-feedback-created', organization_id: org, location_id: providerLocation, data: { ...legacy, first_name: 'Robin', last_name: 'Lee' } });
    expect((await row('legacy-name')).contact_name).toBe('Robin Lee');
    await send({ ...legacy, id: 'first-name-only', first_name: 'Robin' });
    expect((await row('first-name-only')).contact_name).toBe('Robin');
    await send({ ...legacy, updated_at: updatedAt, first_name: 'Partial change', message: 'Safe sparse content' });
    expect(await row('legacy-name')).toMatchObject({ contact_name: 'Robin Lee', message: 'Safe sparse content' });
  });

  it.each([
    { updated_at: undefined }, { updated_at: null }, { updated_at: 'not-a-date' }, { updated_at: '2026-02-30T10:00:00Z' },
    { updated_at: '2026-12-02 10:00:00' }, { updated_at: '2999-12-01T10:00:00Z' }, { created_at: 'invalid' },
    { updated_at: '2026-11-01T10:00:00Z' }, { updated_at: '2026-12-01T10:00:00.000001Z', created_at: '2026-12-01T10:00:00.000002Z' },
    { rating: 6 }, { rating: '4' }, { author: {} }, { message: {} }, { email: [] }, { phone: 123 }, { replied: 'true' },
  ])('rejects malformed snapshots without changing trusted data or its version: %j', async changes => {
    await send(snapshot('invalid'));
    const original = await row('invalid');
    await send(snapshot('invalid', { webhook_event: 'private-feedback-updated', updated_at: updatedAt, message: 'Must not persist', ...changes }));
    expect(await row('invalid')).toEqual(original);
    await send(snapshot('bad-new', { updated_at: updatedAt, ...changes }));
    expect(await row('bad-new')).toBeUndefined();
  });

  it('preserves legacy rows until a full matching source snapshot establishes a version', async () => {
    const [legacy] = await db('private_feedback').insert({ client_id: clientId, location_id: locationId, emr_feedback_id: 'legacy-row', contact_name: 'Alex Morgan', contact_email: 'alex@example.com', contact_phone: '+15551234567', rating: 2, message: 'Original response', received_at: createdAt, follow_up_status: 'resolved', follow_up_notes: 'Old staff notes', follow_up_version: 7 }).returning('*');
    await send(snapshot('legacy-row', { updated_at: updatedAt, message: 'Unproven later edit' }));
    expect(await row('legacy-row')).toEqual(legacy);
    await send({ webhook_event: 'private-feedback-updated', organization_id: org, location_id: providerLocation, id: 'legacy-row', updated_at: updatedAt, message: 'Original response' });
    expect(await row('legacy-row')).toEqual(legacy);
    await send(snapshot('legacy-row'));
    const baseline = await row('legacy-row');
    expect(baseline.vendor_updated_at.toISOString()).toBe(createdAt);
    expect(baseline.message).toBe(legacy.message); expect(baseline.received_at).toEqual(legacy.received_at);
    await send(snapshot('legacy-row', { webhook_event: 'private-feedback-updated', updated_at: updatedAt, message: 'Proven newer edit' }));
    expect(await row('legacy-row')).toMatchObject({ message: 'Proven newer edit', follow_up_status: 'resolved', follow_up_notes: 'Old staff notes', follow_up_version: 7 });
  });

  it('rejects feedback ID collisions across tenants, branches and native submissions', async () => {
    await send(snapshot('bound'));
    const bound = await row('bound');
    for (const changes of [{ organization_id: foreignOrg, location_id: providerLocation + 2 }, { location_id: providerLocation + 1 }]) await send(snapshot('bound', { ...changes, updated_at: updatedAt, message: 'Foreign overwrite' }));
    expect(await row('bound')).toEqual(bound); expect((await row('bound')).location_id).not.toBe(siblingId);
    for (const id of ['native-collision', `native:${locationId}:1c181dfe-72ed-402b-a1f2-828b286a3db9`]) {
      const [native] = await db('private_feedback').insert({ client_id: clientId, location_id: locationId, emr_feedback_id: id, source: 'native', contact_name: 'Native customer', message: 'Keep native', contact_consent: true, received_at: createdAt }).returning('*');
      await send(snapshot(id, { updated_at: updatedAt }));
      expect(await row(id)).toEqual(native);
    }
    await send({ event: 'private-feedback-updated', organization_id: org, location_id: providerLocation, data: snapshot('bound', { organization_id: foreignOrg, location_id: providerLocation + 2, updated_at: updatedAt, message: 'Conflicting envelope' }) });
    expect(await row('bound')).toEqual(bound);
  });

  it('does not bind unknown-location legacy feedback to a branch or bootstrap it from a different receipt time', async () => {
    for (const [id, location, receipt] of [['unknown-location', null, createdAt], ['wrong-receipt', locationId, updatedAt]]) {
      const [legacy] = await db('private_feedback').insert({ client_id: clientId, location_id: location, emr_feedback_id: id, contact_name: 'Alex Morgan', contact_email: 'alex@example.com', contact_phone: '+15551234567', rating: 2, message: 'Original response', received_at: receipt }).returning('*');
      await send(snapshot(id!));
      expect(await row(id!)).toEqual(legacy);
    }
  });

  it('does not repurpose a saved row after the same local branch is remapped to another provider location', async () => {
    await send(snapshot('remap'));
    const original = await row('remap');
    await db('provider_location_mappings').where({ location_id: locationId }).update({ provider_location_id: '8912099', revision: 2 });
    try {
      await send(snapshot('remap', { location_id: 8912099, updated_at: updatedAt, message: 'Wrong original provider branch' }));
      expect(await row('remap')).toEqual(original);
    } finally { await db('provider_location_mappings').where({ location_id: locationId }).update({ provider_location_id: String(providerLocation), revision: 1 }); }
  });
});
