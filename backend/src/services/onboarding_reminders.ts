import { db } from '../db/connection';
import { config } from '../config';
import { loadOnboardingSignals, OnboardingSignal } from './onboarding_signals';
import { onboardingEmail, sendOnboardingEmail, OnboardingEmail, onboardingOperatorEmail } from './onboarding_email';

const HOUR = 3600000;
export function reminderOrdinal(signal: OnboardingSignal, startedAt: Date, deliveries: any[], now: Date): number | null {
  if (deliveries.some(d => ['uncertain', 'suppressed'].includes(d.status))) return null;
  const first = deliveries.find(d => d.ordinal === 1);
  if (!first) return signal.kind === 'status' || now.getTime() >= startedAt.getTime() + 48 * HOUR ? 1 : null;
  if (first.status !== 'sent') return 1;
  if (signal.audience === 'operator' || signal.kind === 'status') return null;
  const second = deliveries.find(d => d.ordinal === 2);
  if (second) return second.status === 'sent' ? null : 2;
  return now.getTime() >= new Date(first.sent_at).getTime() + 72 * HOUR ? 2 : null;
}

type Dependencies = {
  signals?: typeof loadOnboardingSignals;
  send?: (payload: OnboardingEmail, deliveryId: string) => Promise<string>;
};

/** Read-only release preview: counts only; no recipients, payloads or credentials. */
export async function previewOnboardingReminders(now = new Date()) {
  const result = { locations: 0, eligibleCustomerReminders: 0, eligibleStatusEmails: 0, eligibleOperatorAlerts: 0,
    unsubscribed: 0, uncertain: 0, byAction: {} as Record<string, number> };
  const locations = await db('active_locations as l').join('clients as c', 'c.id', 'l.client_id').join('users as u', 'u.id', 'c.user_id')
    .select('l.id', 'l.client_id', 'u.onboarding_unsubscribed_at');
  for (const location of locations) {
    result.locations++;
    const signals = await loadOnboardingSignals(location.client_id, location.id, now);
    for (const signal of signals) {
      const stall = await db('onboarding_stalls').where({ location_id: location.id, step: signal.step, state: signal.state }).orderBy('started_at').first();
      const deliveries = stall ? await db('onboarding_deliveries').where({ stall_id: stall.id }) : [];
      if (deliveries.some(d => d.status === 'uncertain' || (['sending', 'retryable'].includes(d.status) && now.getTime() - new Date(d.first_attempt_at).getTime() >= 23 * HOUR))) { result.uncertain++; continue; }
      if (!reminderOrdinal(signal, stall ? new Date(stall.started_at) : signal.since, deliveries, now)) continue;
      if (signal.audience === 'customer' && location.onboarding_unsubscribed_at) { result.unsubscribed++; continue; }
      if (signal.audience === 'operator') result.eligibleOperatorAlerts++;
      else if (signal.kind === 'status') result.eligibleStatusEmails++;
      else result.eligibleCustomerReminders++;
      result.byAction[signal.action] = (result.byAction[signal.action] ?? 0) + 1;
    }
  }
  return result;
}

/** A session lock covers the committed outbox receipt and remote acknowledgement.
 * The same immutable payload/key can retry for 23h; beyond that the outcome needs
 * operator review, because Resend only retains idempotency keys for 24h.
 */
export async function remindLocation(clientId: string, locationId: string, now = new Date(), dependencies: Dependencies = {}) {
  const load = dependencies.signals ?? loadOnboardingSignals;
  const send = dependencies.send ?? sendOnboardingEmail;
  const connection = await db.client.acquireConnection();
  const raw = (sql: string, bindings: any[] = []) => db.raw(sql, bindings).connection(connection);
  const query = (table: string) => db(table).connection(connection);
  let reusable = true;
  try {
    const lock = await raw('SELECT pg_try_advisory_lock(hashtext(?)) as acquired', [`onboarding-reminders:${locationId}`]);
    if (!lock.rows[0].acquired) return;
    const signals = await load(clientId, locationId, now);
    const active = await query('onboarding_stalls').where({ client_id: clientId, location_id: locationId }).whereNull('resolved_at');
    for (const stall of active) if (!signals.some(s => s.step === stall.step && s.state === stall.state))
      await query('onboarding_stalls').where({ id: stall.id }).update({ resolved_at: now });
    for (const signal of signals) {
      let stall = await query('onboarding_stalls').where({ client_id: clientId, location_id: locationId, step: signal.step, state: signal.state }).orderBy('started_at').first();
      if (stall?.resolved_at) {
        await query('onboarding_stalls').where({ id: stall.id }).update({ resolved_at: null });
      } else if (!stall) {
        [stall] = await query('onboarding_stalls').insert({ client_id: clientId, location_id: locationId, step: signal.step,
          state: signal.state, audience: signal.audience, started_at: signal.since }).returning('*');
      }
      const deliveries = await query('onboarding_deliveries').where({ stall_id: stall.id });
      const ordinal = reminderOrdinal(signal, new Date(stall.started_at), deliveries, now);
      if (!ordinal) continue;
      // Re-read the current state and opt-out immediately before claiming delivery.
      const currentSignals = await load(clientId, locationId, now);
      if (!currentSignals.some(s => s.step === signal.step && s.state === signal.state && s.action === signal.action)) continue;
      const owner = await query('clients as c').join('users as u', 'u.id', 'c.user_id').where('c.id', clientId)
        .select('u.id', 'u.email', 'u.onboarding_unsubscribed_at', 'c.subscription_status').first();
      if (!owner || ['canceled', 'unpaid', 'incomplete_expired', 'past_due'].includes(owner.subscription_status)) continue;
      let delivery = deliveries.find(d => d.ordinal === ordinal);
      if (signal.audience === 'customer' && owner.onboarding_unsubscribed_at) {
        if (delivery) await query('onboarding_deliveries').where({ id: delivery.id }).update({ status: 'suppressed' });
        continue;
      }
      if (delivery && now.getTime() - new Date(delivery.first_attempt_at).getTime() >= 23 * HOUR) {
        await query('onboarding_deliveries').where({ id: delivery.id }).update({ status: 'uncertain' });
        await query('audit_logs').insert({ action: 'onboarding.email.uncertain', resource_type: 'location', resource_id: locationId,
          metadata: JSON.stringify({ actor: 'onboarding-reminder-agent-v1', deliveryId: delivery.id, step: signal.step }) });
        continue;
      }
      if (!delivery) {
        const location = await query('active_locations').where({ id: locationId, client_id: clientId }).first('name');
        if (!location) continue;
        const payload = onboardingEmail(signal, { email: signal.audience === 'operator' ? onboardingOperatorEmail() : owner.email, userId: owner.id, locationName: location.name }, locationId);
        [delivery] = await query('onboarding_deliveries').insert({ stall_id: stall.id, ordinal, status: 'sending', payload: JSON.stringify(payload),
          first_attempt_at: now, last_attempt_at: now }).returning('*');
      } else {
        // A changed recipient cannot reuse an old immutable request body safely.
        if (signal.audience === 'customer' && delivery.payload.to !== owner.email) {
          await query('onboarding_deliveries').where({ id: delivery.id }).update({ status: 'suppressed' }); continue;
        }
        await query('onboarding_deliveries').where({ id: delivery.id }).update({ status: 'sending', last_attempt_at: now });
      }
      try {
        const providerId = await send(delivery.payload, delivery.id);
        await query('onboarding_deliveries').where({ id: delivery.id }).update({ status: 'sent', provider_id: providerId, sent_at: now });
      } catch {
        // Persist no provider exception text: it can contain the recipient or credentials.
        await query('onboarding_deliveries').where({ id: delivery.id }).update({ status: 'retryable' });
      }
    }
  } finally {
    try { await raw('SELECT pg_advisory_unlock(hashtext(?))', [`onboarding-reminders:${locationId}`]); }
    catch { reusable = false; await db.client.destroyConnection(connection); }
    if (reusable) await db.client.releaseConnection(connection);
  }
}
