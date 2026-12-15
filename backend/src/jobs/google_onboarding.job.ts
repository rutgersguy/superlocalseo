import type { Job } from 'bullmq';
import { db } from '../db/connection';
import { checkGoogleOnboarding } from '../services/google_onboarding';

export async function processGoogleOnboarding(job: Job<{ clientId?: string; locationId?: string }>) {
  const locations = await db('active_locations as l').join('clients as c', 'c.id', 'l.client_id')
    .whereNotIn('c.subscription_status', ['canceled', 'unpaid', 'incomplete_expired'])
    .modify(q => { if (job.data.clientId) q.where('c.id', job.data.clientId); if (job.data.locationId) q.where('l.id', job.data.locationId); })
    .select('l.id', 'l.client_id');
  for (const l of locations) await checkGoogleOnboarding(l.client_id, l.id);
}
