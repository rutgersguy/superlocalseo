import { useState, useEffect } from 'react';
import { BillingInterval, PlanKey } from './usePlans';

// This is a nonbinding choice on this browser. Only a reviewed checkout can subscribe.
export function readBillingSelection(): { plan: PlanKey; interval: BillingInterval } {
  try {
    const plan = localStorage.getItem('selectedPlan');
    return { plan: plan === 'multi' ? 'multi' : plan === 'starter' || plan === 'lite' ? 'starter' : 'pro',
      interval: localStorage.getItem('selectedInterval') === 'year' ? 'year' : 'month' };
  } catch { return { plan: 'pro', interval: 'month' }; }
}

export function saveBillingSelection(plan: PlanKey, interval: BillingInterval) {
  try {
    localStorage.setItem('selectedPlan', plan);
    localStorage.setItem('selectedInterval', interval);
  } catch { /* Storage may be unavailable; the visible choice still works for this page. */ }
}

export function useBillingSelection(fromCheckoutUrl = false) {
  const [selection, setSelection] = useState(() => {
    const saved = readBillingSelection();
    if (!fromCheckoutUrl) return saved;
    const params = new URLSearchParams(window.location.search);
    const plan = params.get('plan'); const interval = params.get('interval');
    return { plan: plan === 'starter' || plan === 'pro' || plan === 'multi' ? plan : saved.plan,
      interval: interval === 'month' || interval === 'year' ? interval : saved.interval };
  });
  useEffect(() => {
    if (!fromCheckoutUrl) return;
    saveBillingSelection(selection.plan, selection.interval);
    // Carry explicit choices through reload even when browser storage is blocked.
    const url = new URL(window.location.href);
    url.searchParams.set('plan', selection.plan); url.searchParams.set('interval', selection.interval);
    window.history.replaceState(window.history.state, '', url);
  }, [selection, fromCheckoutUrl]);
  const update = (next: typeof selection) => { saveBillingSelection(next.plan, next.interval); setSelection(next); };
  return { ...selection, setPlan: (plan: PlanKey) => update({ ...selection, plan }),
    setInterval: (interval: BillingInterval) => update({ ...selection, interval }) };
}
