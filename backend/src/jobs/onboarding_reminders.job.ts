import type { Job } from 'bullmq';
import { db } from '../db/connection';
import { remindLocation, previewOnboardingReminders } from '../services/onboarding_reminders';

export async function processOnboardingReminders(job: Job) {
  if (process.env.ONBOARDING_EMAILS_ENABLED !== 'true' || job.data?.dryRun) return previewOnboardingReminders();
  // Enabling delivery alone never opts every historical customer into a batch.
  const allowlist = (process.env.ONBOARDING_EMAIL_CLIENT_IDS ?? '').split(',').map(s => s.trim()).filter(Boolean);
  if (!allowlist.length && process.env.ONBOARDING_EMAIL_ALL_CLIENTS !== 'true') return previewOnboardingReminders();
  const locations = await db('active_locations').select('id', 'client_id');
  for (const location of locations) if (process.env.ONBOARDING_EMAIL_ALL_CLIENTS === 'true' || allowlist.includes(location.client_id))
    await remindLocation(location.client_id, location.id);
}
