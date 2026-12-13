import { test, expect } from '@playwright/test';
import { loginViaUI } from './helpers/auth';
import { dbQuery, dbScalar } from './helpers/db';
import { IS_PRODUCTION_TARGET } from './config';

test('removed reviews retain history, expose reconciliation and filter separately from restored reviews', async ({ page }) => {
  test.skip(IS_PRODUCTION_TARGET, 'Isolated source-state simulation; no provider writes');
  const client = dbScalar("SELECT c.id FROM clients c JOIN users u ON u.id=c.user_id WHERE u.email='pro@fixture.test'");
  const prefix = `lifecycle-browser-${Date.now()}`;
  try {
    const removed = dbScalar(`INSERT INTO reviews(client_id,source,platform,external_review_id,author_name,rating,body,review_date,source_status,source_removed_at,source_last_seen_at) VALUES('${client}','emr','Google','${prefix}-removed','Removed fixture',2,'Retained removed review fixture',now(),'removed',now(),now()-interval '1 day') RETURNING id`);
    dbQuery(`INSERT INTO reviews(client_id,source,platform,external_review_id,author_name,rating,body,review_date,source_status,source_restored_at) VALUES('${client}','emr','Google','${prefix}-restored','Restored fixture',5,'Restored review fixture',now(),'live',now()),('${client}','emr','Google','${prefix}-unknown','Unknown fixture',4,'Unknown review fixture',now(),null,null)`);
    dbQuery(`INSERT INTO review_responses(review_id,client_id,draft_body,final_body,status) VALUES('${removed}','${client}','Saved reply awaiting confirmation','Saved reply awaiting confirmation','uncertain')`);
    let reconciliations = 0;
    let publishes = 0;
    await page.route(`**/api/reviews/${removed}/reconcile`, route => {
      reconciliations += 1;
      return route.fulfill({ json: { success: true, data: { published: false } } });
    });
    page.on('request', request => { if (request.method() === 'POST' && /\/api\/reviews\/[^/]+\/publish$/.test(request.url())) publishes += 1; });
    await loginViaUI(page, 'pro@fixture.test', 'TestPass123!');
    await page.goto('/dashboard/reviews');
    await page.getByLabel('Review source presence').selectOption('removed');
    const card = page.locator('div.bg-white.rounded-xl.shadow-card.p-5').filter({ has: page.getByText('Retained removed review fixture', { exact: true }) });
    await expect(card.getByText('Reported removed', { exact: true })).toBeVisible();
    await expect(card.getByText(/excluded from current totals/)).toBeVisible();
    await expect(card.getByRole('button', { name: 'Post to Google' })).toHaveCount(0);
    await card.getByRole('button', { name: 'Reply history', exact: true }).click();
    await expect(card.getByText('Saved reply awaiting confirmation', { exact: true })).toBeVisible();
    await card.getByRole('button', { name: 'Check publication status', exact: true }).click();
    await expect(card.getByText('No reply is visible yet. No resend was attempted.', { exact: true })).toBeVisible();
    expect(reconciliations).toBe(1);
    expect(publishes).toBe(0);
    await page.setViewportSize({ width: 390, height: 844 });
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    await page.screenshot({ path: 'test-results/removed-review-history-mobile.png', fullPage: true });
    await page.getByLabel('Review source presence').selectOption('restored');
    await expect(page.getByText('Restored review fixture', { exact: true })).toBeVisible();
    await expect(page.getByText('Retained removed review fixture', { exact: true })).toHaveCount(0);
    await page.getByLabel('Review source presence').selectOption('unknown');
    await expect(page.getByText('Unknown review fixture', { exact: true })).toBeVisible();
    await expect(page.getByText('Restored review fixture', { exact: true })).toHaveCount(0);
  } finally { dbQuery(`DELETE FROM reviews WHERE client_id='${client}' AND external_review_id LIKE '${prefix}-%'`); }
});

test('dated vendor feedback updates appear in the inbox while local follow-up survives', async ({ page, request }) => {
  test.skip(IS_PRODUCTION_TARGET, 'Isolated authenticated webhook simulation; no emails or provider writes');
  const email = `lifecycle-${Date.now()}@fixture.test`;
  const created = new Date(Date.now() - 86_400_000).toISOString();
  const updated = new Date(Date.now() - 60_000).toISOString();
  const signup = await request.post('/api/auth/register', { data: { email, password: 'TestPass123!', businessName: 'Isolated feedback lifecycle' } });
  expect(signup.status()).toBe(201);
  const client = dbScalar(`SELECT c.id FROM clients c JOIN users u ON u.id=c.user_id WHERE u.email='${email}'`);
  const feedbackId = `lifecycle-feedback-${Date.now()}`;
  const snapshot = { webhook_event: 'private-feedback-created', id: feedbackId, organization_id: 892906, location_id: 8929061, author: 'Taylor Fixture', email: 'hidden@example.invalid', phone: null, rating: 2, message: 'Original lifecycle feedback', created_at: created, updated_at: created };
  const send = (data: object) => request.post('/webhooks/emr', { headers: { 'x-webhook-token': 'isolated-lifecycle-webhook' }, data });
  try {
    dbQuery(`UPDATE users SET email_verified=true WHERE email='${email}'; UPDATE clients SET onboarding_step=4,emr_organization_id=892906,emr_location_id=8929061 WHERE id='${client}'; INSERT INTO locations(client_id,name) VALUES('${client}','Feedback lifecycle branch')`);
    expect((await send(snapshot)).status()).toBe(200);
    await loginViaUI(page, email, 'TestPass123!');
    await page.goto('/dashboard/reviews');
    await page.getByRole('button', { name: /^Private Feedback(?: \d+)?$/ }).click();
    const originalCard = page.locator('div.bg-white.rounded-xl.p-4').filter({ has: page.getByText('Original lifecycle feedback', { exact: true }) });
    await originalCard.getByText('Manage follow-up', { exact: true }).click();
    await originalCard.getByLabel('Follow-up status').selectOption('in_progress');
    await originalCard.getByLabel('Assigned teammate').selectOption({ label: email });
    await originalCard.getByLabel('Internal notes').fill('Keep the local follow-up plan.');
    await originalCard.getByRole('button', { name: 'Save follow-up' }).click();
    await expect(originalCard.getByText(/Follow-up: In progress/)).toBeVisible();
    expect((await send({ ...snapshot, webhook_event: 'private-feedback-updated', message: 'Updated lifecycle feedback', rating: 4, updated_at: updated })).status()).toBe(200);
    expect((await send(snapshot)).status()).toBe(200);
    await page.reload();
    await page.getByRole('button', { name: /^Private Feedback(?: \d+)?$/ }).click();
    const updatedCard = page.locator('div.bg-white.rounded-xl.p-4').filter({ has: page.getByText('Updated lifecycle feedback', { exact: true }) });
    await expect(updatedCard.getByText(/Follow-up: In progress/)).toBeVisible();
    await updatedCard.getByText('Manage follow-up', { exact: true }).click();
    await expect(updatedCard.getByLabel('Internal notes')).toHaveValue('Keep the local follow-up plan.');
    await expect(updatedCard.getByLabel('Assigned teammate')).toHaveValue(dbScalar(`SELECT id FROM users WHERE email='${email}'`));
    await expect(page.getByText('Original lifecycle feedback', { exact: true })).toHaveCount(0);
    await expect(updatedCard.getByText('hidden@example.invalid', { exact: true })).toHaveCount(0);
    expect(dbScalar(`SELECT count(*) FROM private_feedback WHERE emr_feedback_id='${feedbackId}'`)).toBe('1');
    expect(dbScalar(`SELECT rating FROM private_feedback WHERE emr_feedback_id='${feedbackId}'`)).toBe('4');
    await page.setViewportSize({ width: 390, height: 844 });
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    await page.screenshot({ path: 'test-results/vendor-feedback-update-mobile.png', fullPage: true });
  } finally { dbQuery(`DELETE FROM users WHERE email='${email}'`); }
});
