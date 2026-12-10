import { stripeDate, subscriptionPeriodEnd } from '../../services/stripe-values';
it('does not call a partial item page a shared subscription period', () => {
  expect(subscriptionPeriodEnd({ items: { data: [{ current_period_end: 1800000000 }], has_more: true } } as any)).toBeNull();
});
it.each([0.5, 1800000000.5])('rejects fractional Unix seconds %s', value => { expect(stripeDate(value)).toBeNull(); });
