import { randomUUID } from 'crypto';
import request from 'supertest';
import app from '../app';
import { db } from '../db/connection';
import { config } from '../config';
import { encrypt } from '../utils/crypto';
import { signAccessToken } from '../utils/jwt';
import { checkGoogleOnboarding, googleCheckDecision, googleConfirmationSnapshot } from '../services/google_onboarding';
import { loadOnboardingSignals, OnboardingSignal } from '../services/onboarding_signals';
import { remindLocation, previewOnboardingReminders } from '../services/onboarding_reminders';
import { onboardingEmail, unsubscribeToken, OnboardingEmail } from '../services/onboarding_email';
import { resolveProviderRoute } from '../services/provider_routing';
import { startReviewSync, completeReviewSync } from '../services/review_sync_state';
import { withProviderRoute } from '../services/provider_routing';
import * as provider from '../services/embedmyreviews.service';
import { GOOGLE_AGENT } from '../services/google_onboarding';
import { processOnboardingReminders } from '../jobs/onboarding_reminders.job';
import { sendOnboardingEmail } from '../services/onboarding_email';
import { verificationBinding, CAMPAIGN_TEMPLATE_VERSION } from '../services/campaign_verification';
jest.mock('../services/embedmyreviews.service', () => ({ ...jest.requireActual('../services/embedmyreviews.service'), listConnectLinks: jest.fn(), listReviewSources: jest.fn() }));
jest.mock('../services/email.service');
jest.mock('../services/onboarding_email', () => ({ ...jest.requireActual('../services/onboarding_email'), sendOnboardingEmail: jest.fn().mockRejectedValue(new Error('Real email transport is forbidden in tests')) }));

describe('Onboarding agent and durable reminder delivery', () => {
  const now = new Date('2026-12-15T12:00:00Z');
  const hour = 3600000;
  let userId: string, clientId: string, locationId: string, oldKey: string;
  const send = jest.fn(async (_payload: OnboardingEmail, _deliveryId: string) => 'fake-email-receipt');
  const link = { token: 'private-do-not-store', provider: 'google', locationId: 992581,
    connectUrl: 'https://app.superlocalseo.com/connect/private-do-not-store', status: 'used',
    usedAt: '2026-12-10T00:00:00Z', completedOauthAt: '2026-12-10T00:00:00Z', expiresAt: null, createdAt: null };
  const signal = (overrides: Partial<OnboardingSignal> = {}): OnboardingSignal => ({ step: 'google_connection', state: 'not_started', audience: 'customer', kind: 'reminder',
    since: new Date(now.getTime() - 48 * hour), action: 'not_started', ...overrides });
  beforeAll(() => { oldKey = config.embedmyreviews.apiKey; Object.assign(config.embedmyreviews, { apiKey: 'fixture-only-key' }); });
  beforeEach(async () => {
    jest.clearAllMocks(); send.mockResolvedValue('fake-email-receipt');
    [userId, clientId, locationId] = [randomUUID(), randomUUID(), randomUUID()];
    await db('users').insert({ id: userId, email: `${userId}@example.test`, password_hash: 'fixture' });
    await db('clients').insert({ id: clientId, user_id: userId, business_name: 'Isolated example business', subscription_status: 'active', emr_organization_id: 992580, emr_location_id: 992581, emr_provisioning_status: 'provisioned' });
    await db('locations').insert({ id: locationId, client_id: clientId, name: 'Example location', google_place_id: 'ChIJ-fixture-only' });
    await db('integrations').insert({ client_id: clientId, provider: 'embedmyreviews', status: 'connected', api_key_encrypted: encrypt('fixture-only-key') });
    (provider.listConnectLinks as jest.Mock).mockResolvedValue([link]);
    (provider.listReviewSources as jest.Mock).mockResolvedValue([{ id: 1, name: 'Example location' }]);
  });
  afterEach(async () => { await db('audit_logs').where({ resource_id: locationId }).del(); await db('users').where({ id: userId }).del(); });
  afterAll(() => { Object.assign(config.embedmyreviews, { apiKey: oldKey }); });
  async function imported() {
    const route = (await resolveProviderRoute(clientId, locationId))!;
    const attempt = await startReviewSync(route);
    await withProviderRoute(route, trx => completeReviewSync(trx, route, attempt.generation, 0));
  }
  const run = (signals: OnboardingSignal[], time = now) => remindLocation(clientId, locationId, time, { signals: async () => signals, send });

  it('requires 48 hours exactly; retries and concurrent workers send once, then waits another 72 hours and stops at two', async () => {
    const s = signal();
    await run([s], new Date(now.getTime() - 1)); expect(send).not.toHaveBeenCalled();
    await Promise.all([run([s]), run([s]), run([s])]); expect(send).toHaveBeenCalledTimes(1);
    await run([s], new Date(now.getTime() + 72 * hour - 1)); expect(send).toHaveBeenCalledTimes(1);
    await run([s], new Date(now.getTime() + 72 * hour)); expect(send).toHaveBeenCalledTimes(2);
    await run([s], new Date(now.getTime() + 1000 * hour)); expect(send).toHaveBeenCalledTimes(2);
  });
  it('cancels resolved states, does not repeat an old state, and separately times a new step', async () => {
    await run([signal()]); await run([]);
    await run([signal()]); expect(send).toHaveBeenCalledTimes(1);
    await run([signal({ state: 'select_business', action: 'select_business', since: now })]);
    expect(send).toHaveBeenCalledTimes(1);
    expect(await db('onboarding_stalls').where({ location_id: locationId }).whereNull('resolved_at')).toHaveLength(1);
  });
  it('rechecks changing state just before delivery', async () => {
    const signals = jest.fn().mockResolvedValueOnce([signal()]).mockResolvedValue([]);
    await remindLocation(clientId, locationId, now, { signals, send });
    expect(send).not.toHaveBeenCalled();
  });
  it('honors unsubscribe for reminders and statuses; owner preference never blocks one operator alert', async () => {
    await db('users').where({ id: userId }).update({ onboarding_unsubscribed_at: now });
    await run([signal(), signal({ step: 'review_ready', state: 'ready', kind: 'status', action: 'review_ready' })]);
    expect(send).not.toHaveBeenCalled();
    const s = signal({ step: 'review_operator', state: 'requested', audience: 'operator', action: 'review_operator' });
    await run([s]); await run([s], new Date(now.getTime() + 1000 * hour)); expect(send).toHaveBeenCalledTimes(1);
    expect(send.mock.calls[0][0].to).toBe(config.resend.fromEmail);
  });
  it('sends ready/submitted status once without a 48h wait', async () => {
    const s = signal({ step: 'listings_submitted', state: 'order-1', kind: 'status', since: now, action: 'listings_submitted' });
    await run([s]); await run([s], new Date(now.getTime() + 200 * hour)); expect(send).toHaveBeenCalledTimes(1);
    expect(send.mock.calls[0][0].subject).toBe('Your listings have been submitted');
  });
  it('retries only the same immutable payload/key, and stops ambiguous delivery before idempotency expires', async () => {
    send.mockRejectedValueOnce(new Error('timeout with private response'));
    await run([signal()]); await run([signal()], new Date(now.getTime() + hour));
    expect(send.mock.calls[0]).toEqual(send.mock.calls[1]);
    expect((await db('onboarding_deliveries').first()).status).toBe('sent');
    const other = signal({ step: 'review_setup', state: 'not_requested', action: 'request_reviews' });
    send.mockRejectedValueOnce(new Error('uncertain'));
    await run([other]); const count = send.mock.calls.length;
    await run([other], new Date(now.getTime() + 23 * hour)); expect(send).toHaveBeenCalledTimes(count);
    expect(await db('onboarding_deliveries').where({ status: 'uncertain' })).toHaveLength(1);
  });
  it('never treats a matching writable label, zero reviews, or successful local import as Google identity proof', async () => {
    await imported(); await checkGoogleOnboarding(clientId, locationId);
    const row = await db('google_onboarding_checks').where({ location_id: locationId }).first();
    expect(row).toMatchObject({ status: 'escalated', reason_code: 'provider_identity_unavailable' });
    expect(provider.listReviewSources).toHaveBeenCalledWith('fixture-only-key', 992581);
    const audit = await db('audit_logs').where({ resource_id: locationId }).first();
    expect(audit.metadata.actor).toBe(GOOGLE_AGENT);
    expect(JSON.stringify(audit)).not.toMatch(/private-do-not-store|fixture-only-key|Example location/);
    await checkGoogleOnboarding(clientId, locationId);
    expect(await db('audit_logs').where({ resource_id: locationId })).toHaveLength(1);
  });
  it('escalates missing import, source conflict and mapping ambiguity without auto-resolving', async () => {
    await checkGoogleOnboarding(clientId, locationId);
    expect((await db('google_onboarding_checks').where({ location_id: locationId }).first()).reason_code).toBe('import_not_proven');
    (provider.listConnectLinks as jest.Mock).mockResolvedValue([]);
    await checkGoogleOnboarding(clientId, locationId);
    expect((await db('google_onboarding_checks').where({ location_id: locationId }).first()).status).toBe('escalated');
    await db('integrations').insert({ client_id: clientId, provider: 'google', status: 'connected', oauth_access_token: 'private' });
    await checkGoogleOnboarding(clientId, locationId);
    expect((await db('google_onboarding_checks').where({ location_id: locationId }).first()).reason_code).toBe('source_conflict');
    for (const phase of ['needs_attention', 'mapping_required', 'source_conflict']) expect(googleCheckDecision(phase, 'succeeded', 1).status).toBe('escalated');
  });
  it('rejects evidence when the saved business changes during the provider read', async () => {
    (provider.listReviewSources as jest.Mock).mockImplementationOnce(async () => {
      await db('locations').where({ id: locationId }).update({ google_place_id: 'ChIJ-new-identity' }); return [];
    });
    await checkGoogleOnboarding(clientId, locationId);
    expect(await db('google_onboarding_checks').where({ location_id: locationId })).toHaveLength(0);
  });
  it('lets only an operator resolve unavailable provider identity with a current audited human inspection', async () => {
    await imported(); await checkGoogleOnboarding(clientId, locationId);
    const check = await db('google_onboarding_checks').where({ location_id: locationId }).first();
    const sync = await db('review_sync_state').where({ client_id: clientId }).first();
    const payload = { snapshot: googleConfirmationSnapshot(check, sync), googlePlaceId: 'ChIJ-fixture-only',
      note: 'Inspected the attached fixture profile and completed upstream import.', identityConfirmed: true, ownershipConfirmed: true, upstreamImportCompleted: true };
    const url = `/api/admin/onboarding/google/${locationId}/confirm`;
    expect((await request(app).post(url).set('Authorization', `Bearer ${signAccessToken({ userId, role: 'client' })}`).send(payload)).status).toBe(403);
    const admin = signAccessToken({ userId, role: 'admin' });
    expect((await request(app).post(url).set('Authorization', `Bearer ${admin}`).send({ ...payload, googlePlaceId: 'ChIJ-wrong' })).status).toBe(409);
    const response = await request(app).post(url).set('Authorization', `Bearer ${admin}`).send(payload);
    expect(response.status).toBe(200); expect(response.body.data).toEqual({ status: 'manually_verified', actor: 'operator' });
    await checkGoogleOnboarding(clientId, locationId);
    expect((await db('google_onboarding_checks').where({ location_id: locationId }).first()).status).toBe('manually_verified');
    expect((await loadOnboardingSignals(clientId, locationId)).map(s => s.action)).not.toContain('google_operator');
    const audit = await db('audit_logs').where({ resource_id: locationId, action: 'onboarding.google.manually_confirmed' }).first();
    expect(audit.user_id).toBe(userId); expect(audit.metadata.actor).toBe('operator');
    expect(audit.metadata.inspectedGeneration).toBe(sync.generation);
    await imported(); await checkGoogleOnboarding(clientId, locationId);
    expect((await db('google_onboarding_checks').where({ location_id: locationId }).first()).status).toBe('manually_verified');
    await db('locations').where({ id: locationId }).update({ name: 'Changed fixture business' });
    const readiness = await request(app).get('/api/admin/readiness').query({ search: clientId }).set('Authorization', `Bearer ${admin}`);
    const stale = readiness.body.data.locations.find((l: any) => l.locationId === locationId).onboardingCheck;
    expect(stale.status).toBe('needs_reverification'); expect(stale.confirmationSnapshot).toBeNull();
    await db('locations').where({ id: locationId }).update({ name: 'Example location' });
    (provider.listConnectLinks as jest.Mock).mockResolvedValue([{ ...link, usedAt: new Date().toISOString() }]);
    await checkGoogleOnboarding(clientId, locationId);
    expect((await db('google_onboarding_checks').where({ location_id: locationId }).first()).status).toBe('escalated');
  });
  it('rejects a manual inspection snapshot after an import or identity change and before a new selection has imported', async () => {
    await imported(); await checkGoogleOnboarding(clientId, locationId);
    const check = await db('google_onboarding_checks').where({ location_id: locationId }).first();
    const sync = await db('review_sync_state').where({ client_id: clientId }).first();
    const payload = { snapshot: googleConfirmationSnapshot(check, sync), googlePlaceId: 'ChIJ-fixture-only',
      note: 'Inspected fixture business profile and import.', identityConfirmed: true, ownershipConfirmed: true, upstreamImportCompleted: true };
    await imported();
    const response = await request(app).post(`/api/admin/onboarding/google/${locationId}/confirm`)
      .set('Authorization', `Bearer ${signAccessToken({ userId, role: 'admin' })}`).send(payload);
    expect(response.status).toBe(409);
    (provider.listConnectLinks as jest.Mock).mockResolvedValue([{ ...link, usedAt: new Date(Date.now() + 60000).toISOString() }]);
    await checkGoogleOnboarding(clientId, locationId);
    expect((await db('google_onboarding_checks').where({ location_id: locationId }).first()).reason_code).toBe('import_not_proven');
  });
  it('detects connection/customer setup tasks while generic blocked setup belongs to the operator', async () => {
    (provider.listConnectLinks as jest.Mock).mockResolvedValue([{ ...link, status: 'active', usedAt: null, expiresAt: '2030-01-01T00:00:00Z' }]);
    await checkGoogleOnboarding(clientId, locationId);
    expect((await loadOnboardingSignals(clientId, locationId)).map(s => s.action)).toContain('select_business');
    await db('campaign_setup_requests').insert({ client_id: clientId, location_id: locationId, status: 'blocked' });
    expect((await loadOnboardingSignals(clientId, locationId)).map(s => s.action)).toContain('review_operator');
    await db('campaign_setup_requests').where({ location_id: locationId }).update({ customer_action: 'sender' });
    const signals = await loadOnboardingSignals(clientId, locationId);
    expect(signals.map(s => s.action)).toContain('sender'); expect(signals.map(s => s.action)).not.toContain('review_operator');
    await db('locations').where({ id: locationId }).update({ name: 'Edited business' });
    expect((await loadOnboardingSignals(clientId, locationId)).map(s => s.action)).not.toContain('select_business');
  });
  it('detects review setup not requested, then valid ready configuration, and withdraws ready after an identity edit', async () => {
    await imported(); await checkGoogleOnboarding(clientId, locationId);
    expect((await loadOnboardingSignals(clientId, locationId)).map(s => s.action)).toContain('request_reviews');
    const client = await db('clients').where({ id: clientId }).first();
    const location = await db('locations').where({ id: locationId }).first();
    const [campaign] = await db('emr_campaigns').insert({ client_id: clientId, emr_campaign_id: 'fixture-campaign', name: 'Fixture review requests', emr_organization_id: '992580', metrics_pulled_at: new Date() }).returning('*');
    await db('campaign_setup_requests').insert({ client_id: clientId, location_id: locationId, status: 'verified', verification: JSON.stringify({
      campaignId: campaign.emr_campaign_id, templateVersion: CAMPAIGN_TEMPLATE_VERSION, binding: verificationBinding(location, client, campaign), verifiedAt: new Date().toISOString(),
    }) });
    expect((await loadOnboardingSignals(clientId, locationId)).map(s => s.action)).toContain('review_ready');
    await db('locations').where({ id: locationId }).update({ google_place_id: 'ChIJ-changed' });
    expect((await loadOnboardingSignals(clientId, locationId)).map(s => s.action)).not.toContain('review_ready');
  });
  it('will not send from the scheduled worker without an explicit rollout scope, even when email is enabled', async () => {
    const previous = { enabled: process.env.ONBOARDING_EMAILS_ENABLED, all: process.env.ONBOARDING_EMAIL_ALL_CLIENTS, ids: process.env.ONBOARDING_EMAIL_CLIENT_IDS };
    process.env.ONBOARDING_EMAILS_ENABLED = 'true'; delete process.env.ONBOARDING_EMAIL_ALL_CLIENTS; delete process.env.ONBOARDING_EMAIL_CLIENT_IDS;
    try {
      await processOnboardingReminders({ data: {} } as any);
      expect(sendOnboardingEmail).not.toHaveBeenCalled();
      expect(await db('onboarding_deliveries')).toHaveLength(0);
    } finally {
      for (const [key, value] of Object.entries({ ONBOARDING_EMAILS_ENABLED: previous.enabled, ONBOARDING_EMAIL_ALL_CLIENTS: previous.all, ONBOARDING_EMAIL_CLIENT_IDS: previous.ids }))
        if (value === undefined) delete process.env[key]; else process.env[key] = value;
    }
  });
  it('offers read-only admin preview; customer access denied; unsubscribe GET confirms and POST is idempotent', async () => {
    const ownerToken = signAccessToken({ userId, role: 'client' });
    expect((await request(app).get('/api/admin/onboarding-preview').set('Authorization', `Bearer ${ownerToken}`)).status).toBe(403);
    const adminToken = signAccessToken({ userId, role: 'admin' });
    const response = await request(app).get('/api/admin/onboarding-preview').set('Authorization', `Bearer ${adminToken}`);
    expect(response.status).toBe(200); expect(response.body.data.locations).toBeGreaterThan(0);
    expect(await db('onboarding_deliveries')).toHaveLength(0);
    const url = `/api/onboarding/unsubscribe?user=${userId}&token=${unsubscribeToken(userId)}`;
    expect((await request(app).get(url)).status).toBe(200);
    expect((await db('users').where({ id: userId }).first()).onboarding_unsubscribed_at).toBeNull();
    expect((await request(app).post(url)).status).toBe(200); expect((await request(app).post(url)).status).toBe(200);
    expect((await db('users').where({ id: userId }).first()).onboarding_unsubscribed_at).not.toBeNull();
    expect((await request(app).post(url.replace(/token=.*/, 'token=invalid'))).status).toBe(400);
    expect((await previewOnboardingReminders()).eligibleCustomerReminders).toBe(0);
  });
  it('uses a state-specific button, truthful Google timing, and no raw provider content in copy', () => {
    const email = onboardingEmail(signal({ action: 'google_verification' }), { email: 'fixture@example.test', userId }, locationId);
    expect(email.html).toContain('https://support.google.com/business/answer/7107242');
    expect(email.html).toContain('postcard or video'); expect(email.html).toContain('varies');
    expect(email.html).not.toMatch(/urgent|almost set up|private-do-not-store/);
  });
});
