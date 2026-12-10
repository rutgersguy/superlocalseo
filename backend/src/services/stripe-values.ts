// Stripe timestamps are numeric Unix seconds. Unknown values must stay unknown:
// coercion turns null into 1970 and missing/invalid values into invalid SQL dates.
export function stripeDate(value: unknown): Date | null {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value <= 0) return null;
  const date = new Date(value * 1000);
  return Number.isFinite(date.getTime()) ? date : null;
}

export function subscriptionPeriodEnd(subscription: {
  current_period_end?: unknown;
  items?: { data?: unknown[]; has_more?: boolean };
}): number | null {
  const top = stripeDate(subscription.current_period_end);
  if (top) return top.getTime() / 1000;
  // Newer Stripe responses put periods on items. One renewal date is accurate
  // only when every item has a known, shared end; mixed periods remain unknown.
  if (subscription.items?.has_more) return null;
  const items = subscription.items?.data ?? [];
  const ends = items.map(item => stripeDate(item && typeof item === 'object' ? (item as { current_period_end?: unknown }).current_period_end : undefined)?.getTime());
  return ends.length && ends[0] !== undefined && ends.every(end => end === ends[0]) ? ends[0] / 1000 : null;
}

export function isMissingStripeResource(error: unknown): boolean {
  const e = error as { type?: string; code?: string; statusCode?: number } | null;
  return e?.type === 'StripeInvalidRequestError' && e.code === 'resource_missing' && e.statusCode === 404;
}
