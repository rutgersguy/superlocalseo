jest.mock('../../services/checkout-preview', () => ({ checkoutSelection: (b: any) => b, verifyCheckoutPreview: jest.fn().mockReturnValue(0), previewCheckout: jest.fn().mockResolvedValue({ amountDue: 0 }) }));
const mockIntent = jest.fn();
const mockUpdate = jest.fn().mockResolvedValue(1);
const mockClient = { id: 'client_qa', user_id: 'user_qa', stripe_subscription_id: null as string | null, pricing_version: '2026-09', subscription_status: 'trialing', pending_checkout: null as any };
const mockDb = jest.fn((table: string) => {
  const query = { where: jest.fn(), forUpdate: jest.fn(), first: jest.fn(), update: mockUpdate, count: jest.fn() };
  query.where.mockReturnValue(query);
  query.forUpdate.mockReturnValue(query);
  query.count.mockReturnValue(query);
  query.first.mockResolvedValue(table === 'active_locations as locations' ? { n: 0 } : table === 'users' ? { id: 'user_qa', email: 'qa@example.invalid' } : mockClient);
  return query;
});
jest.mock('../../db/connection', () => ({ db: Object.assign(mockDb, { transaction: (fn: Function) => fn(mockDb) }) }));
jest.mock('../../services/stripe.service', () => ({
  stripe: { subscriptions: { retrieve: jest.fn(), cancel: jest.fn(), list: jest.fn().mockResolvedValue({ data: [], has_more: false }) } }, getOrCreateStripeCustomer: jest.fn().mockResolvedValue('cus_qa'),
  createSubscriptionIntent: mockIntent, syncPaidSubscription: jest.fn().mockResolvedValue(true),
}));
import { subscriptionIntent } from '../../controllers/billing.controller';
import { Request, Response } from 'express';
beforeEach(() => { jest.clearAllMocks(); mockClient.stripe_subscription_id = null; mockClient.pricing_version = '2026-09'; mockClient.subscription_status = 'trialing'; mockClient.pending_checkout = null; mockUpdate.mockImplementation(async (update: any) => { if ('pending_checkout' in update) mockClient.pending_checkout = typeof update.pending_checkout === 'string' ? JSON.parse(update.pending_checkout) : update.pending_checkout; return 1; }); });

it.each(['starter', 'pro', 'multi'])('saves verified %s zero-dollar activation before returning success', async plan => {
  mockIntent.mockResolvedValue({ clientSecret: null, subscriptionId: 'sub_qa', paymentRequired: false, currentPeriodEnd: 1800000000 });
  const res = { json: jest.fn(), status: jest.fn().mockReturnThis() };
  const next = jest.fn();
  await subscriptionIntent({ body: { plan, extraLocations: plan === 'starter' ? 0 : 2, promotionCodeId: 'promo_qa' }, userId: 'user_qa', teamRole: 'owner' } as Request, res as unknown as Response, next);
  expect(next).not.toHaveBeenCalled();
  expect(mockUpdate).toHaveBeenCalledWith(expect.objectContaining({
    stripe_subscription_id: 'sub_qa', subscription_status: 'active', product_line: plan === 'starter' ? 'lite' : 'pro',
    locations_limit: plan === 'starter' ? 1 : plan === 'multi' ? 5 : 3, payment_failed_at: null,
    subscription_current_period_end: new Date(1800000000000),
  }));
  expect(res.json).toHaveBeenCalledWith(expect.objectContaining({success: true, data: expect.objectContaining({ clientSecret: null, paymentRequired: false })}));
});
it('does not grant active access before a nonzero invoice is paid', async () => {
  mockIntent.mockResolvedValue({ clientSecret: 'pi_secret', subscriptionId: 'sub_qa', paymentRequired: true, currentPeriodEnd: 1800000000 });
  const res = { json: jest.fn(), status: jest.fn().mockReturnThis() };
  await subscriptionIntent({ body: { plan: 'pro' }, userId: 'user_qa', teamRole: 'owner' } as Request, res as unknown as Response, jest.fn());
  expect(mockUpdate).toHaveBeenCalledWith({ stripe_subscription_id: 'sub_qa', pending_checkout: null, subscription_status: 'trialing', subscription_current_period_end: null, updated_at: expect.any(Date) });
});

it('retains one idempotency key after an ambiguous Stripe response', async () => {
  mockIntent.mockRejectedValueOnce(new Error('Connection lost after create'));
  const res = { json: jest.fn(), status: jest.fn().mockReturnThis() };
  const req = { body: { plan: 'pro', interval: 'year' }, userId: 'user_qa', teamRole: 'owner' } as Request;
  const next = jest.fn();
  await subscriptionIntent(req, res as unknown as Response, next);
  expect(next).toHaveBeenCalled();
  const key = mockIntent.mock.calls[0][6];
  expect(key).toMatch(/^checkout-/);
  mockIntent.mockResolvedValueOnce({ clientSecret: null, subscriptionId: 'sub_qa', paymentRequired: false, currentPeriodEnd: 1800000000 });
  await subscriptionIntent(req, res as unknown as Response, jest.fn());
  expect(mockIntent.mock.calls[1][6]).toBe(key);
  expect(mockClient.pending_checkout).toBeNull();
});

it('blocks a second live subscription found on the customer even if the local pointer is missing', async () => {
  const { stripe } = await import('../../services/stripe.service');
  (stripe.subscriptions.list as jest.Mock).mockResolvedValueOnce({ data: [{ id: 'sub_untracked', status: 'active', metadata: { userId: 'someone_else' } }], has_more: false });
  const next = jest.fn(); const res = { json: jest.fn(), status: jest.fn().mockReturnThis() };
  await subscriptionIntent({ body: { plan: 'pro' }, userId: 'user_qa', teamRole: 'owner' } as Request, res as unknown as Response, next);
  expect(mockIntent).not.toHaveBeenCalled(); expect(next).toHaveBeenCalledWith(expect.objectContaining({ status: 409 }));
});


it('persists an unknown zero-dollar renewal date as null rather than the Unix epoch', async () => {
  mockIntent.mockResolvedValue({ clientSecret: null, subscriptionId: 'sub_qa', paymentRequired: false, currentPeriodEnd: null });
  const res = { json: jest.fn(), status: jest.fn().mockReturnThis() }; const next = jest.fn();
  await subscriptionIntent({ body: { plan: 'pro' }, userId: 'user_qa', teamRole: 'owner' } as Request, res as unknown as Response, next);
  expect(next).not.toHaveBeenCalled();
  expect(mockUpdate).toHaveBeenCalledWith(expect.objectContaining({ subscription_status: 'active', subscription_current_period_end: null }));
});


describe('confirmed missing subscription recovery (#200)', () => {
  const missing = { type: 'StripeInvalidRequestError', code: 'resource_missing', statusCode: 404 };
  async function run() {
    const res = { json: jest.fn(), status: jest.fn().mockReturnThis() }; const next = jest.fn();
    await subscriptionIntent({ body: { plan: 'pro' }, userId: 'user_qa', teamRole: 'owner' } as Request, res as unknown as Response, next);
    return { res, next };
  }
  beforeEach(async () => {
    const { stripe } = await import('../../services/stripe.service');
    mockClient.stripe_subscription_id = 'sub_missing';
    (stripe.subscriptions.retrieve as jest.Mock).mockRejectedValue(missing);
    mockIntent.mockResolvedValue({ clientSecret: 'pi_secret', subscriptionId: 'sub_new', paymentRequired: true, currentPeriodEnd: null });
  });
  it('reaches payment confirmation after checking the existing customer has no live subscription', async () => {
    const { stripe } = await import('../../services/stripe.service'); const { next, res } = await run();
    expect(next).not.toHaveBeenCalled();
    expect(stripe.subscriptions.list).toHaveBeenCalledWith({ customer: 'cus_qa', status: 'all', limit: 100 });
    expect(mockIntent).toHaveBeenCalledTimes(1);
    expect(res.json).toHaveBeenCalledWith(expect.objectContaining({ success: true, data: expect.objectContaining({ paymentRequired: true }) }));
    expect(mockUpdate).not.toHaveBeenCalledWith(expect.objectContaining({ subscription_status: 'active' }));
  });
  it('reattaches the one matching existing subscription without creating another', async () => {
    const { stripe, syncPaidSubscription } = await import('../../services/stripe.service');
    (stripe.subscriptions.list as jest.Mock).mockResolvedValueOnce({ data: [{ id: 'sub_found', status: 'active', metadata: { userId: 'user_qa' } }], has_more: false });
    const { next, res } = await run();
    expect(next).not.toHaveBeenCalled(); expect(mockIntent).not.toHaveBeenCalled();
    expect(mockUpdate).toHaveBeenCalledWith({ stripe_subscription_id: 'sub_found' });
    expect(syncPaidSubscription).toHaveBeenCalledWith('sub_found', mockDb);
    expect(res.status).toHaveBeenCalledWith(409);
  });
  it.each([
    { data: [{ id: 'sub_other', status: 'active', metadata: { userId: 'other' } }], has_more: false },
    { data: [], has_more: true },
  ])('does not create a subscription when customer reconciliation is ambiguous: %j', async page => {
    const { stripe } = await import('../../services/stripe.service');
    (stripe.subscriptions.list as jest.Mock).mockResolvedValueOnce(page);
    const { next } = await run(); expect(mockIntent).not.toHaveBeenCalled(); expect(next).toHaveBeenCalledWith(expect.objectContaining({ status: 409 }));
  });
  it.each([
    { type: 'StripeConnectionError' },
    { type: 'StripeAuthenticationError', statusCode: 401 },
    { type: 'StripeInvalidRequestError', code: 'resource_missing', statusCode: 500 },
  ])('propagates other Stripe failures without creating a replacement: %j', async failure => {
    const { stripe } = await import('../../services/stripe.service');
    (stripe.subscriptions.retrieve as jest.Mock).mockRejectedValue(failure);
    const { next } = await run(); expect(next).toHaveBeenCalledWith(failure);
    expect(stripe.subscriptions.list).not.toHaveBeenCalled(); expect(mockIntent).not.toHaveBeenCalled();
  });
  it('preserves legacy pricing and requires manual review', async () => {
    mockClient.pricing_version = 'legacy'; const { next } = await run();
    expect(next).toHaveBeenCalledWith(expect.objectContaining({ status: 409 })); expect(mockIntent).not.toHaveBeenCalled();
  });
});


it.each(['active', 'past_due', 'canceled'])('does not carry stale %s status or renewal date into a nonzero replacement checkout', async previous => {
  const { stripe } = await import('../../services/stripe.service');
  mockClient.stripe_subscription_id = 'sub_missing'; mockClient.subscription_status = previous;
  (stripe.subscriptions.retrieve as jest.Mock).mockRejectedValue({ type: 'StripeInvalidRequestError', code: 'resource_missing', statusCode: 404 });
  mockIntent.mockResolvedValue({ clientSecret: 'pi_secret', subscriptionId: 'sub_new', paymentRequired: true, currentPeriodEnd: 1800000000 });
  const res = { json: jest.fn(), status: jest.fn().mockReturnThis() }; const next = jest.fn();
  await subscriptionIntent({ body: { plan: 'pro' }, userId: 'user_qa', teamRole: 'owner' } as Request, res as unknown as Response, next);
  expect(next).not.toHaveBeenCalled();
  expect(mockUpdate).toHaveBeenCalledWith(expect.objectContaining({ stripe_subscription_id: 'sub_new', subscription_status: 'incomplete', subscription_current_period_end: null }));
});
it('preserves existing trial access without extending its dates while payment is pending', async () => {
  mockClient.subscription_status = 'trialing';
  mockIntent.mockResolvedValue({ clientSecret: 'pi_secret', subscriptionId: 'sub_new', paymentRequired: true, currentPeriodEnd: 1800000000 });
  const res = { json: jest.fn(), status: jest.fn().mockReturnThis() };
  await subscriptionIntent({ body: { plan: 'pro' }, userId: 'user_qa', teamRole: 'owner' } as Request, res as unknown as Response, jest.fn());
  expect(mockUpdate).toHaveBeenCalledWith(expect.objectContaining({ stripe_subscription_id: 'sub_new', subscription_status: 'trialing', subscription_current_period_end: null }));
  expect(mockUpdate).not.toHaveBeenCalledWith(expect.objectContaining({ trial_ends_at: expect.anything() }));
});


it.each(['past_due', 'unpaid', 'paused', 'active'])('does not claim paid access when reattaching an unverified %s subscription', async stripeStatus => {
  const { stripe, syncPaidSubscription } = await import('../../services/stripe.service');
  mockClient.stripe_subscription_id = 'sub_missing'; mockClient.subscription_status = 'active';
  (stripe.subscriptions.retrieve as jest.Mock).mockRejectedValue({ type: 'StripeInvalidRequestError', code: 'resource_missing', statusCode: 404 });
  (stripe.subscriptions.list as jest.Mock).mockResolvedValueOnce({ data: [{ id: 'sub_found', status: stripeStatus, metadata: { userId: 'user_qa' } }], has_more: false });
  (syncPaidSubscription as jest.Mock).mockResolvedValueOnce(false);
  const res = { json: jest.fn(), status: jest.fn().mockReturnThis() }; const next = jest.fn();
  await subscriptionIntent({ body: { plan: 'pro' }, userId: 'user_qa', teamRole: 'owner' } as Request, res as unknown as Response, next);
  expect(next).not.toHaveBeenCalled(); expect(mockIntent).not.toHaveBeenCalled();
  expect(mockUpdate).toHaveBeenCalledWith(expect.objectContaining({ subscription_status: stripeStatus === 'active' ? 'incomplete' : stripeStatus, subscription_current_period_end: null }));
  expect(res.status).toHaveBeenCalledWith(409);
});

it.each(['other', undefined])('does not cancel or replace an incomplete subscription with unconfirmed owner %p', async owner => {
  const { stripe } = await import('../../services/stripe.service');
  (stripe.subscriptions.list as jest.Mock).mockResolvedValueOnce({ data: [{ id: 'sub_foreign', status: 'incomplete', metadata: { userId: owner } }], has_more: false });
  const res = { json: jest.fn(), status: jest.fn().mockReturnThis() }; const next = jest.fn();
  await subscriptionIntent({ body: { plan: 'pro' }, userId: 'user_qa', teamRole: 'owner' } as Request, res as unknown as Response, next);
  expect(next).toHaveBeenCalledWith(expect.objectContaining({ status: 409 })); expect(stripe.subscriptions.cancel).not.toHaveBeenCalled(); expect(mockIntent).not.toHaveBeenCalled();
});
it.each(['admin', 'viewer'])('requires the account owner for checkout, without creating personal billing for %s', async teamRole => {
  const { subscriptionPreview } = await import('../../controllers/billing.controller');
  const { getOrCreateStripeCustomer } = await import('../../services/stripe.service');
  const res = { json: jest.fn(), status: jest.fn().mockReturnThis() };
  const req = { body: { plan: 'pro' }, userId: 'user_qa', teamRole } as Request;
  await subscriptionPreview(req, res as unknown as Response, jest.fn()); await subscriptionIntent(req, res as unknown as Response, jest.fn());
  expect(res.status).toHaveBeenCalledWith(403); expect(getOrCreateStripeCustomer).not.toHaveBeenCalled(); expect(mockIntent).not.toHaveBeenCalled();
});
