import { listReviewSources } from '../../services/embedmyreviews.service';
import { sendOnboardingEmail, OnboardingEmail } from '../../services/onboarding_email';

describe('Onboarding provider contracts', () => {
  const original = global.fetch;
  afterEach(() => { global.fetch = original; });
  it('scopes writable sources and exposes no invented Google proof fields', async () => {
    global.fetch = jest.fn(async () => new Response(JSON.stringify({ data: [{ id: 42, name: 'Google-looking label', type: 'custom',
      google_place_id: 'untrusted-extra', import_completed: true, location_id: 17 }] }), { status: 200 })) as any;
    expect(await listReviewSources('fixture-key', 17)).toEqual([{ id: 42, name: 'Google-looking label' }]);
    expect(String((global.fetch as jest.Mock).mock.calls[0][0])).toContain('/reviews/sources?location_id=17');
  });
  it('rejects a missing or malformed source collection, without including the provider body in errors', async () => {
    global.fetch = jest.fn(async () => new Response('private-provider-error-token', { status: 403 })) as any;
    await expect(listReviewSources('fixture-key', 17)).rejects.toThrow('EMR listReviewSources failed: 403');
    global.fetch = jest.fn(async () => new Response('{}', { status: 200 })) as any;
    await expect(listReviewSources('fixture-key', 17)).rejects.toThrow('Invalid writable source response');
  });
  it('uses a durable key and explicit reply-to, and only accepts an actual provider receipt', async () => {
    const payload: OnboardingEmail = { from: 'support@example.test', to: 'fixture@example.test', reply_to: 'help@example.test', subject: 'Fixture', html: '<p>Fixture</p>', text: 'Fixture' };
    global.fetch = jest.fn(async () => new Response('{"id":"fake-receipt"}', { status: 200 })) as any;
    expect(await sendOnboardingEmail(payload, 'durable-id')).toBe('fake-receipt');
    const options = (global.fetch as jest.Mock).mock.calls[0][1];
    expect(options.headers['Idempotency-Key']).toBe('onboarding/durable-id');
    expect(JSON.parse(options.body).reply_to).toBe('help@example.test');
    global.fetch = jest.fn(async () => new Response('{}', { status: 200 })) as any;
    await expect(sendOnboardingEmail(payload, 'durable-id')).rejects.toThrow('acceptance was not confirmed');
  });
});
