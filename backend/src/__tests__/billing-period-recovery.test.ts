import { db } from '../db/connection';
import { config } from '../config';
jest.unmock('../services/stripe.service');
import { stripe } from '../services/stripe.service';
import { webhook } from '../controllers/billing.controller';

describe('billing period recovery commits in PostgreSQL (#200)', () => {
  let userId: string;
  const prefix = `period-recovery-${Date.now()}`;
  const subId = `sub_${prefix}`;
  const prior = config.stripe.webhookSecret;
  beforeAll(async () => {
    const [user] = await db('users').insert({ email: `${prefix}@example.invalid`, password_hash: 'unused', role: 'client' }).returning('*');
    userId = user.id;
    await db('clients').insert({ user_id: userId, business_name: 'Period recovery QA', stripe_subscription_id: subId, subscription_status: 'past_due' });
    Object.assign(config.stripe, { webhookSecret: 'test' });
  });
  afterAll(async () => {
    await db('stripe_webhook_events').where('id', 'like', `evt_${prefix}%`).delete();
    await db('users').where({ id: userId }).delete();
    Object.assign(config.stripe, { webhookSecret: prior }); jest.restoreAllMocks();
  });
  it.each([undefined, null, NaN, Infinity, -1, 'invalid'])('commits paid access and receipt with unknown period %p', async period => {
    const event = { id: `evt_${prefix}-${String(period)}`, type: 'customer.subscription.updated', data: { object: { id: subId } } };
    jest.spyOn(stripe.webhooks, 'constructEvent').mockReturnValue(event as any);
    jest.spyOn(stripe.subscriptions, 'retrieve').mockResolvedValue({ id: subId, status: 'active', metadata: { userId, plan: 'pro' }, current_period_end: period, items: { data: [{ price: { id: 'price_legacy_qa' } }] }, latest_invoice: { id: 'in_period', paid: true } } as any);
    await db('clients').where({ user_id: userId }).update({ subscription_status: 'past_due', payment_failed_at: new Date(), subscription_current_period_end: new Date('2026-09-01') });
    const res = { status: jest.fn().mockReturnThis(), json: jest.fn() };
    const req = { body: Buffer.from('{}'), headers: { 'stripe-signature': 'test' } };
    await webhook(req as any, res as any, jest.fn());
    expect(res.status).not.toHaveBeenCalledWith(500);
    expect(res.json).toHaveBeenLastCalledWith({ received: true });
    const client = await db('clients').where({ user_id: userId }).first();
    expect(client.subscription_status).toBe('active'); expect(client.payment_failed_at).toBeNull(); expect(client.subscription_current_period_end).toBeNull();
    expect(await db('stripe_webhook_events').where({ id: event.id })).toHaveLength(1);
    await webhook(req as any, res as any, jest.fn());
    expect(res.status).not.toHaveBeenCalledWith(500);
    expect(res.json).toHaveBeenLastCalledWith({ received: true });
    expect(await db('stripe_webhook_events').where({ id: event.id })).toHaveLength(1);
  });
});
