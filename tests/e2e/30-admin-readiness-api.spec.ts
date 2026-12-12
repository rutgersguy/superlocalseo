import { test, expect } from '@playwright/test';
import { loginViaUI } from './helpers/auth';
import { dbQuery, dbScalar } from './helpers/db';
import { IS_PRODUCTION_TARGET } from './config';

test('admin restores an existing integration through the real API and safely retries a lost response', async ({ page }) => {
  test.skip(IS_PRODUCTION_TARGET, 'Isolated database and dummy provider key only; no provider requests');
  const userId = dbScalar(`INSERT INTO users(email,password_hash,email_verified) VALUES('readiness-api-${Date.now()}@fixture.test','unused-fixture-password',true) RETURNING id`);
  const clientId = dbScalar(`INSERT INTO clients(user_id,business_name,onboarding_step,subscription_status,emr_organization_id,emr_location_id,emr_provisioning_status) VALUES('${userId}','Readiness API fixture',4,'active',998830,998831,'failed') RETURNING id`);
  const locationId = dbScalar(`INSERT INTO locations(client_id,name,google_place_id) VALUES('${clientId}','Readiness API branch','ChIJ-readiness-api-fixture') RETURNING id`);
  try {
    await loginViaUI(page, 'admin@fixture.test', 'TestPass123!');
    await page.goto('/admin?tab=readiness');
    await page.getByLabel('Search locations').fill(clientId);
    await page.getByRole('button', { name: 'Search', exact: true }).click();
    const card = page.getByRole('article', { name: 'Readiness API fixture — Readiness API branch' });
    await expect(card).toBeVisible();
    await expect(card).toContainText('Historical account route');
    await expect(card).toContainText('Unknown — not checked live');
    await card.getByText('Recovery actions', { exact: true }).click();
    await card.getByRole('combobox', { name: 'Recovery action', exact: true }).selectOption('provisioning_retry');
    await card.getByLabel('Operator note (internal)', { exact: true }).fill('Isolated acceptance: restore the existing scoped provider integration.');

    let loseFirstResponse = true;
    const payloads: unknown[] = [];
    const outcomes: Array<{ eventId: string; status: string }> = [];
    await page.route(`**/api/admin/readiness/${locationId}/recover`, async route => {
      payloads.push(route.request().postDataJSON());
      const response = await route.fetch();
      const body = await response.json();
      expect(response.status()).toBe(200);
      expect(body.success).toBe(true);
      outcomes.push(body.data);
      if (loseFirstResponse) { loseFirstResponse = false; await route.abort('failed'); }
      else await route.fulfill({ response });
    });
    await card.getByRole('button', { name: 'Run recovery', exact: true }).click();
    await expect(card.getByRole('button', { name: 'Retry same recovery request', exact: true })).toBeVisible();
    expect(dbScalar(`SELECT count(*) FROM admin_readiness_recovery_events WHERE client_id='${clientId}'`)).toBe('1');
    const savedCredential = dbScalar(`SELECT api_key_encrypted FROM integrations WHERE client_id='${clientId}' AND provider='embedmyreviews'`);
    expect(savedCredential.length).toBeGreaterThan(20);
    await card.getByRole('button', { name: 'Retry same recovery request', exact: true }).click();
    await expect(card.getByRole('status')).toContainText('Provider integration restored');
    expect(payloads).toHaveLength(2);
    expect(payloads[0]).toEqual(payloads[1]);
    expect(outcomes[0].eventId).toBe(outcomes[1].eventId);
    expect(outcomes[1].status).toBe('succeeded');
    expect(dbScalar(`SELECT api_key_encrypted FROM integrations WHERE client_id='${clientId}' AND provider='embedmyreviews'`)).toBe(savedCredential);
    expect(dbScalar(`SELECT count(*) FROM admin_readiness_recovery_events WHERE client_id='${clientId}'`)).toBe('1');
    expect(dbScalar(`SELECT emr_organization_id || '/' || emr_location_id FROM clients WHERE id='${clientId}'`)).toBe('998830/998831');
    await expect(card).toContainText('Last recovery: Restore provider integration · succeeded');
    await page.screenshot({ path: 'test-results/admin-readiness-real-api.png', fullPage: true });
  } finally {
    dbQuery(`DELETE FROM admin_readiness_recovery_events WHERE client_id='${clientId}'; DELETE FROM users WHERE id='${userId}'`);
  }
});
