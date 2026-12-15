import { createHmac, timingSafeEqual } from 'crypto';
import { config } from '../config';
import type { OnboardingSignal } from './onboarding_signals';

const escape = (s: string) => s.replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]!));
export interface OnboardingEmail { from: string; to: string; reply_to: string; subject: string; html: string; text: string; headers?: Record<string, string> }
export const onboardingSupportEmail = () => process.env.ONBOARDING_SUPPORT_EMAIL || config.resend.fromEmail;
export const onboardingOperatorEmail = () => process.env.ONBOARDING_OPERATOR_EMAIL || config.resend.fromEmail;
export function unsubscribeToken(userId: string) {
  return createHmac('sha256', config.jwt.secret).update(`onboarding-unsubscribe-v1:${userId}`).digest('hex');
}
export function validUnsubscribeToken(userId: string, token: string) {
  const expected = unsubscribeToken(userId);
  return /^[a-f0-9]{64}$/.test(token) && timingSafeEqual(Buffer.from(token), Buffer.from(expected));
}

export function onboardingEmail(signal: OnboardingSignal, recipient: { email: string; userId: string; locationName?: string }, locationId: string): OnboardingEmail {
  const integration = `${config.publicUrl}/dashboard/settings?tab=integrations&locationId=${encodeURIComponent(locationId)}`;
  const campaigns = `${config.publicUrl}/dashboard/campaigns?locationId=${encodeURIComponent(locationId)}`;
  const citations = `${config.publicUrl}/dashboard/citations?locationId=${encodeURIComponent(locationId)}`;
  const operator = `${config.publicUrl}/admin`;
  const help = `mailto:${onboardingSupportEmail()}?subject=${encodeURIComponent(`Review setup details${recipient.locationName ? ' for ' + recipient.locationName : ''}`)}`;
  const messages: Record<string, { body: string; label: string; url: string; subject?: string }> = {
    not_started: { body: 'Connect your Google Business Profile to continue your review setup. Signing in and selecting your business usually takes a few minutes.', label: 'Connect Google', url: integration },
    awaiting_authorization: { body: 'Finish authorizing your Google connection to continue setup. This usually takes a few minutes. If you need access from another owner, they may need more time.', label: 'Continue Google setup', url: integration },
    select_business: { body: 'Choose the Google Business Profile for this location to continue setup. Selecting it usually takes a minute or two.', label: 'Choose your business', url: integration },
    expired: { body: 'Your Google connection link has expired. Open Settings to get a fresh link when you are ready; connecting usually takes a few minutes.', label: 'Get a fresh link', url: integration },
    revoked: { body: 'Open Settings to start a new Google connection when you are ready. Connecting usually takes a few minutes.', label: 'Connect Google', url: integration },
    google_verification: { body: 'Google still needs to verify your Business Profile. Google chooses the available method and may ask for a postcard or video. The time needed varies by method.', label: 'See Google’s instructions', url: 'https://support.google.com/business/answer/7107242' },
    request_reviews: { body: 'Your Google connection is recorded. Request your review campaign setup so our team can configure it for your business. Sending the request takes about a minute; we will let you know when setup is ready.', label: 'Request review setup', url: campaigns + '&setup=true' },
    sender: { body: 'We need the sender name and email address you want to use for review requests. Reply with those details and our team will continue setup. Gathering them usually takes a few minutes.', label: 'Share sender details', url: help },
    reply_to: { body: 'We need the email address where customer replies should go. Reply with that address and our team will continue setup. This usually takes a minute.', label: 'Share reply-to details', url: help },
    listing_details: { body: 'Please check and confirm your business name, address, phone, website and industry so we can prepare your included listings. Reviewing these details usually takes a few minutes.', label: 'Confirm business details', url: citations },
    review_ready: { subject: 'Your review requests are ready to send', body: 'Your review campaign configuration has been checked for this location. You can now choose who to invite from the app. No invitations have been sent by this setup notification.', label: 'Open review requests', url: campaigns },
    listings_submitted: { subject: 'Your listings have been submitted', body: 'Your initial listing order has been submitted. Each directory has its own review and publication timing, so submission does not mean every listing is live yet.', label: 'View listing progress', url: citations },
    google_operator: { body: `A Google onboarding check for location ${locationId} has needed operator attention for at least 48 hours. Review its evidence and source mapping.`, label: 'Review onboarding', url: operator },
    review_operator: { body: `Review campaign setup for location ${locationId} has waited on our team for at least 48 hours. Check the setup queue and configure or verify the campaign in the provider dashboard.`, label: 'Review setup queue', url: operator },
    listing_operator: { body: `Listing setup for location ${locationId} has needed operator attention for at least 48 hours. Review the saved evidence before taking further action.`, label: 'Review listing setup', url: operator },
  };
  const copy = messages[signal.action];
  if (!copy) throw new Error('Unsupported onboarding action');
  const unsubscribe = `${config.publicUrl}/api/onboarding/unsubscribe?user=${encodeURIComponent(recipient.userId)}&token=${unsubscribeToken(recipient.userId)}`;
  const customer = signal.audience === 'customer';
  const location = customer && recipient.locationName ? `For ${recipient.locationName}: ` : '';
  return { from: `${config.resend.fromName} <${config.resend.fromEmail}>`, to: recipient.email, reply_to: onboardingSupportEmail(),
    subject: copy.subject ?? (customer ? 'Quick step to finish your SuperLocalSEO setup' : '[SuperLocalSEO] Onboarding step needs attention'),
    html: `<div style="margin:0;padding:24px 12px;background:#f8fafc;font-family:Arial,sans-serif;color:#0f172a;line-height:1.6"><div style="max-width:560px;margin:0 auto;padding:24px;background:#ffffff;border:1px solid #e2e8f0;border-radius:12px"><p style="margin:0 0 24px;font-size:18px;font-weight:bold">SuperLocalSEO</p><p>Hi there,</p><p>${escape(location + copy.body)}</p><p style="margin:24px 0"><a href="${escape(copy.url)}" style="display:inline-block;padding:12px 20px;background:#0f172a;color:#ffffff;text-decoration:none;border-radius:8px;font-weight:bold">${escape(copy.label)}</a></p>${customer ? `<p>If you have hit a snag, just reply and we will help.</p><p>Thanks,<br>The SuperLocalSEO team</p><p style="margin-top:24px;font-size:12px;color:#64748b"><a href="${escape(unsubscribe)}" style="color:#64748b">Stop setup reminder and status emails</a></p>` : ''}</div></div>`,
    text: `Hi there,\n\n${location}${copy.body}\n\n${copy.label}: ${copy.url}${customer ? `\n\nIf you have hit a snag, just reply and we will help.\nStop setup reminder and status emails: ${unsubscribe}` : ''}`,
    ...(customer ? { headers: { 'List-Unsubscribe': `<${unsubscribe}>`, 'List-Unsubscribe-Post': 'List-Unsubscribe=One-Click' } } : {}),
  };
}

export async function sendOnboardingEmail(payload: OnboardingEmail, deliveryId: string): Promise<string> {
  const response = await fetch('https://api.resend.com/emails', { method: 'POST', signal: AbortSignal.timeout(10000),
    headers: { Authorization: `Bearer ${config.resend.apiKey}`, 'Content-Type': 'application/json', 'Idempotency-Key': `onboarding/${deliveryId}` },
    body: JSON.stringify(payload) });
  if (!response.ok) throw new Error('Onboarding email acceptance was not confirmed');
  const body = await response.json() as { id?: unknown };
  if (typeof body.id !== 'string' || !body.id || body.id.length > 255) throw new Error('Onboarding email acceptance was not confirmed');
  return body.id;
}
