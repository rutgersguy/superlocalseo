const mockRetrieve = jest.fn();
const mockWrite = jest.fn();
const mockDb = jest.fn((table: string) => {
  const q: any = { update: mockWrite };
  for (const method of ['where', 'leftJoin', 'groupBy', 'select', 'count']) q[method] = jest.fn().mockReturnValue(q);
  q.first = jest.fn().mockResolvedValue(table === 'team_members' ? { n: 0 } : { cnt: 1 });
  q.then = (resolve: Function) => Promise.resolve([]).then(resolve as any);
  return q;
});
jest.mock('../../db/connection', () => ({ db: mockDb }));
jest.mock('../../services/stripe.service', () => ({ stripe: { subscriptions: { retrieve: mockRetrieve } } }));
import { status } from '../../controllers/billing.controller';
const missing = { type: 'StripeInvalidRequestError', code: 'resource_missing', statusCode: 404 };
const client = { pricing_version: 'legacy', product_line: 'pro', subscription_status: 'active', stripe_subscription_id: 'sub_missing', subscription_current_period_end: '2026-09-30', locations_limit: 1 };
beforeEach(() => jest.clearAllMocks());
it('keeps billing available with an explicit missing-reference warning and no invented price or renewal date', async () => {
  mockRetrieve.mockRejectedValue(missing);
  const res = { json: jest.fn(), status: jest.fn().mockReturnThis() }; const next = jest.fn();
  await status({ client, clientId: 'client_qa', teamRole: 'owner' } as any, res as any, next);
  expect(next).not.toHaveBeenCalled();
  expect(res.json).toHaveBeenCalledWith({ success: true, data: expect.objectContaining({ billingIssue: 'SUBSCRIPTION_MISSING', currentPrice: null, currentPeriodEnd: null, status: 'active', pricingVersion: 'legacy', canManageBilling: true }) });
  expect(mockWrite).not.toHaveBeenCalled();
});
it('does not disguise a provider outage as a missing subscription', async () => {
  const failure = { type: 'StripeConnectionError' }; mockRetrieve.mockRejectedValue(failure);
  const res = { json: jest.fn(), status: jest.fn().mockReturnThis() }; const next = jest.fn();
  await status({ client, clientId: 'client_qa' } as any, res as any, next);
  expect(next).toHaveBeenCalledWith(failure); expect(res.json).not.toHaveBeenCalled();
});
