const mockRetrieve = jest.fn();
const mockInvoiceRetrieve = jest.fn();
const mockFirst = jest.fn().mockResolvedValue(undefined);
const mockUpdate = jest.fn().mockResolvedValue(1);
const mockWhere = jest.fn(() => ({ update: mockUpdate, first: mockFirst }));
jest.mock('stripe', () => ({ __esModule: true, default: jest.fn(() => ({ subscriptions: { retrieve: mockRetrieve }, invoices: { retrieve: mockInvoiceRetrieve } })) }));
jest.mock('../../db/connection', () => ({ db: jest.fn(() => ({ where: mockWhere })) }));
jest.mock('../../services/email.service', () => ({ sendPaymentFailedEmail: jest.fn() }));
jest.mock('../../services/emr_provisioning', () => ({ deprovisionClient: jest.fn() }));
import { handleWebhookEvent } from '../../services/stripe.service';
import Stripe from 'stripe';

function paid(type = 'invoice.payment_succeeded'): Stripe.Event {
  return { id: 'evt_qa', type, data: { object: { id: 'in_paid', subscription: 'sub_qa' } } } as unknown as Stripe.Event;
}
function subscription(status = 'active', latest_invoice: unknown = 'in_paid') {
  return { id: 'sub_qa', status, latest_invoice, metadata: { plan: 'pro' }, items: { data: [] } };
}
beforeEach(() => { jest.clearAllMocks(); mockRetrieve.mockReset(); mockInvoiceRetrieve.mockReset(); });
describe('paid invoice event ordering', () => {
  it.each(['canceled', 'past_due', 'unpaid', 'incomplete_expired', 'paused'])('does not grant access when Stripe currently reports %s', async status => {
    mockRetrieve.mockResolvedValue(subscription(status));
    await handleWebhookEvent(paid());
    expect(mockUpdate).not.toHaveBeenCalled();
  });
  it('does not use an older paid invoice to grant a newer upgrade', async () => {
    mockRetrieve.mockResolvedValue(subscription('active', 'in_newer_unpaid_upgrade'));
    await handleWebhookEvent(paid());
    expect(mockUpdate).not.toHaveBeenCalled();
  });
  it.each(['invoice.payment_succeeded', 'invoice.paid'])('grants the paid plan for the current active invoice (%s)', async type => {
    mockRetrieve.mockResolvedValue(subscription('active', { id: 'in_paid', paid: true }));
    await handleWebhookEvent(paid(type));
    expect(mockWhere).toHaveBeenCalledWith({ stripe_subscription_id: 'sub_qa' });
    expect(mockUpdate).toHaveBeenCalledWith(expect.objectContaining({ subscription_status: 'active', product_line: 'pro', payment_failed_at: null, locations_limit: 1 }));
  });
  it('propagates provider failure for retry without granting access', async () => {
    mockRetrieve.mockRejectedValue(new Error('Stripe temporarily unavailable'));
    await expect(handleWebhookEvent(paid())).rejects.toThrow('Stripe temporarily unavailable');
    expect(mockUpdate).not.toHaveBeenCalled();
  });
});

describe('failed invoice event ordering', () => {
  it('ignores a delayed failure after the same invoice was paid', async () => {
    mockRetrieve.mockResolvedValue(subscription());
    mockInvoiceRetrieve.mockResolvedValue({ id: 'in_paid', paid: true, status: 'paid' });
    await handleWebhookEvent(paid('invoice.payment_failed'));
    expect(mockUpdate).not.toHaveBeenCalled();
  });
  it.each(['canceled', 'incomplete_expired'])('preserves terminal subscription status %s', async status => {
    mockRetrieve.mockResolvedValue(subscription(status));
    await handleWebhookEvent(paid('invoice.payment_failed'));
    expect(mockUpdate).not.toHaveBeenCalled();
  });
  it('ignores failure for an older invoice', async () => {
    mockRetrieve.mockResolvedValue(subscription('active', 'in_new'));
    await handleWebhookEvent(paid('invoice.payment_failed'));
    expect(mockUpdate).not.toHaveBeenCalled();
  });
  it.each(['incomplete', 'past_due'])('records current unpaid invoice with subscription status %s', async status => {
    mockRetrieve.mockResolvedValue(subscription(status));
    mockInvoiceRetrieve.mockResolvedValue({ id: 'in_paid', paid: false, status: 'open' });
    await handleWebhookEvent(paid('invoice.payment_failed'));
    expect(mockUpdate).toHaveBeenCalledWith(expect.objectContaining({ subscription_status: 'past_due' }));
  });
  it('propagates invoice lookup errors so Stripe can retry', async () => {
    mockRetrieve.mockResolvedValue(subscription());
    mockInvoiceRetrieve.mockRejectedValue(new Error('Stripe invoice unavailable'));
    await expect(handleWebhookEvent(paid('invoice.payment_failed'))).rejects.toThrow('Stripe invoice unavailable');
    expect(mockUpdate).not.toHaveBeenCalled();
  });
});

describe('subscription update event ordering', () => {
  it('scopes a superseded unpaid checkout event to its own subscription', async () => {
    mockRetrieve.mockResolvedValue({ ...subscription('incomplete_expired'), id: 'sub_superseded', metadata: { userId: 'user_qa', plan: 'lite' } });
    await handleWebhookEvent({ type: 'customer.subscription.updated', data: { object: { id: 'sub_superseded', metadata: { userId: 'user_qa' } } } } as unknown as Stripe.Event);
    expect(mockWhere).toHaveBeenCalledWith({ user_id: 'user_qa', stripe_subscription_id: 'sub_superseded' });
    expect(mockWhere).not.toHaveBeenCalledWith({ user_id: 'user_qa' });
  });
  it('uses current Stripe state instead of an older subscription status', async () => {
    mockRetrieve.mockResolvedValue({ ...subscription('active'), metadata: { userId: 'user_qa', plan: 'lite' } });
    await handleWebhookEvent({ type: 'customer.subscription.updated', data: { object: { id: 'sub_qa', status: 'past_due', metadata: { userId: 'user_qa' } } } } as unknown as Stripe.Event);
    expect(mockUpdate).toHaveBeenCalledWith(expect.objectContaining({ subscription_status: 'active' }));
  });
});


describe('pending upgrade does not revoke the existing paid plan', () => {
  it('ignores failed payment on an unapplied pending upgrade', async () => {
    mockRetrieve.mockResolvedValue({ ...subscription(), pending_update: { expires_at: 1800000000 } });
    await handleWebhookEvent(paid('invoice.payment_failed'));
    expect(mockUpdate).not.toHaveBeenCalled();
  });
  it('does not grant a plan before Stripe applies its pending update', async () => {
    mockRetrieve.mockResolvedValue({ ...subscription(), pending_update: { expires_at: 1800000000 } });
    await handleWebhookEvent(paid());
    expect(mockUpdate).not.toHaveBeenCalled();
  });
});

it.each(['incomplete', 'unpaid', 'paused', 'incomplete_expired'])('does not turn %s into a trial', async status => {
  mockRetrieve.mockResolvedValue({ ...subscription(status), metadata: { userId: 'user_qa' } });
  await handleWebhookEvent({ type: 'customer.subscription.updated', data: { object: { id: 'sub_qa' } } } as unknown as Stripe.Event);
  expect(mockUpdate).toHaveBeenCalledWith(expect.objectContaining({ subscription_status: status }));
});


describe('billing period recovery (#200)', () => {
  const event = { type: 'customer.subscription.updated', data: { object: { id: 'sub_qa' } } } as unknown as Stripe.Event;
  it.each([undefined, null, NaN, Infinity, -1, 0, 1e20, 'invalid', '1800000000'])('stores an unknown period instead of an invalid or invented date for %s', async end => {
    mockRetrieve.mockResolvedValue({ ...subscription('past_due'), current_period_end: end, metadata: { userId: 'user_qa' } });
    await handleWebhookEvent(event);
    expect(mockUpdate).toHaveBeenCalledWith(expect.objectContaining({ subscription_status: 'past_due', subscription_current_period_end: null }));
  });
  it('uses the shared item period when Stripe omits the older subscription-level field', async () => {
    mockRetrieve.mockResolvedValue({ ...subscription('past_due'), metadata: { userId: 'user_qa' }, items: { data: [{ current_period_end: 1800000000 }, { current_period_end: 1800000000 }] } });
    await handleWebhookEvent(event);
    expect(mockUpdate).toHaveBeenCalledWith(expect.objectContaining({ subscription_current_period_end: new Date(1800000000000) }));
  });
  it('does not choose an arbitrary date when item periods disagree', async () => {
    mockRetrieve.mockResolvedValue({ ...subscription('past_due'), metadata: { userId: 'user_qa' }, items: { data: [{ current_period_end: 1800000000 }, { current_period_end: 1800100000 }] } });
    await handleWebhookEvent(event);
    expect(mockUpdate).toHaveBeenCalledWith(expect.objectContaining({ subscription_current_period_end: null }));
  });
  it('still restores a paid plan when its renewal date is unavailable', async () => {
    mockRetrieve.mockResolvedValue(subscription('active', { id: 'in_paid', paid: true }));
    await handleWebhookEvent(paid());
    expect(mockUpdate).toHaveBeenCalledWith(expect.objectContaining({ subscription_status: 'active', payment_failed_at: null, subscription_current_period_end: null }));
  });
});
