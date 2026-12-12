import { test, expect } from '@playwright/test';
import { loginViaAPI, loginViaUI, registerViaAPI, uniqueEmail } from './helpers/auth';
import { dbQuery, dbScalar } from './helpers/db';
import { API_URL, IS_PRODUCTION_TARGET } from './config';

test.describe('Campaign setup recovery', () => {
  test.skip(IS_PRODUCTION_TARGET, 'Disposable local fixtures only; no provider configuration or invitations');
  let owner: string, admin: string, clientId: string, locationId: string;
  const password = 'Password123!';
  test.beforeEach(async () => {
    owner = uniqueEmail(); admin = uniqueEmail();
    await registerViaAPI(owner, password, 'Campaign recovery browser');
    await registerViaAPI(admin, password, 'Campaign recovery operator');
    dbQuery(`UPDATE users SET role='admin' WHERE email='${admin}'`);
    clientId = dbScalar(`SELECT id FROM clients WHERE user_id=(SELECT id FROM users WHERE email='${owner}')`);
    dbQuery(`UPDATE clients SET onboarding_step=5,emr_organization_id=991301,emr_location_id=991302 WHERE id='${clientId}'`);
    locationId = dbScalar(`INSERT INTO locations(client_id,name,google_place_id) VALUES('${clientId}','Recovery browser branch','ChIJ-recovery-browser') RETURNING id`);
    dbQuery(`INSERT INTO emr_campaigns(client_id,emr_campaign_id,name,metrics_pulled_at) VALUES('${clientId}','recovery-browser','Preserved browser campaign',now())`);
  });
  test.afterEach(() => { dbQuery(`DELETE FROM users WHERE email IN ('${owner}','${admin}')`); });

  test('blocked setup resumes on the same task and re-verification retains the prior campaign and history', async ({ page, request }) => {
    await loginViaUI(page, owner, password);
    await page.goto('/dashboard/campaigns');
    await page.getByRole('button', { name: 'Campaign setup', exact: true }).click();
    await page.getByRole('button', { name: 'Request campaign setup', exact: true }).click();
    await expect(page.getByText(/Setup requested on/)).toBeVisible();
    const bearer = await loginViaAPI(owner, password);
    const retry = await request.post(`${API_URL}/campaigns/setup`, { headers: { Authorization: `Bearer ${bearer}` }, data: { locationId } });
    expect(retry.status()).toBe(200);
    const setupId = (await retry.json()).data.id;

    await loginViaUI(page, admin, password);
    await page.goto('/admin?tab=campaign-setup');
    const card = page.locator('article').filter({ hasText: 'Campaign recovery browser — Recovery browser branch' });
    await card.getByText('Update setup / record verification', { exact: true }).click();
    await card.getByLabel('New setup status', { exact: true }).selectOption('blocked');
    await card.getByLabel('Operator note (internal)', { exact: true }).fill('Provider inspection incomplete; preserve the existing campaign.');
    await card.getByRole('button', { name: 'Save setup record', exact: true }).click();
    await expect(card.getByText('Status: blocked', { exact: true })).toBeVisible();
    const repeated = await request.post(`${API_URL}/campaigns/setup`, { headers: { Authorization: `Bearer ${bearer}` }, data: { locationId } });
    expect((await repeated.json()).data).toMatchObject({ id: setupId, status: 'blocked', revision: 1 });

    async function verify(note: string) {
      await card.getByText('Update setup / record verification', { exact: true }).click();
      await card.getByLabel('New setup status', { exact: true }).selectOption('verified');
      await card.getByLabel('Verified campaign', { exact: true }).selectOption('recovery-browser');
      await card.getByLabel('Confirm Google place ID', { exact: true }).fill('ChIJ-recovery-browser');
      for (const checkbox of await card.getByRole('checkbox').all()) await checkbox.check();
      await card.getByLabel('Operator note (internal)', { exact: true }).fill(note);
      await card.getByRole('button', { name: 'Save setup record', exact: true }).click();
      await expect(card.getByText(/Status: verified/)).toBeVisible();
    }
    await verify('Isolated browser fixture: inspection completed after blocked recovery.');
    // Simulate historical template evidence; never mutate a real provider campaign.
    dbQuery(`UPDATE campaign_setup_requests SET verification=jsonb_set(verification,'{templateVersion}','"honest-email-v0"') WHERE id='${setupId}'`);
    dbQuery(`UPDATE campaign_setup_events SET verification=jsonb_set(verification,'{templateVersion}','"honest-email-v0"') WHERE request_id='${setupId}' AND revision=2`);
    await page.reload();
    await expect(card.getByText('Status: needs reverification', { exact: true })).toBeVisible();
    await card.getByText('Verification history (2)', { exact: true }).click();
    await expect(card.getByText(/Verified honest-email-v0/)).toBeVisible();
    await verify('Isolated browser fixture: existing campaign rechecked for current template.');
    await expect(card.getByText('Verification history (3)', { exact: true })).toBeVisible();
    await expect(card.getByText(/Verified honest-email-v0/)).toBeVisible();
    await expect(card.getByText(/Verified honest-email-v1/)).toBeVisible();
    expect(dbScalar(`SELECT count(*) FROM campaign_setup_requests WHERE client_id='${clientId}'`)).toBe('1');
    expect(dbScalar(`SELECT count(*) FROM emr_campaigns WHERE client_id='${clientId}'`)).toBe('1');
    expect(dbScalar(`SELECT count(*) FROM campaign_invite_batches WHERE client_id='${clientId}'`)).toBe('0');
    await page.setViewportSize({ width: 390, height: 844 });
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    await page.screenshot({ path: 'test-results/campaign-recovery-mobile.png', fullPage: true });
    await loginViaUI(page, owner, password);
    await page.goto('/dashboard/campaigns');
    await page.getByRole('button', { name: 'Campaign setup', exact: true }).click();
    await expect(page.getByText(/Email campaign setup checked/)).toBeVisible();
  });

  test('uses the server template requirement and clears old checks when it changes', async ({ page }) => {
    let requiredTemplateVersion = 'honest-email-v2';
    let submitted: any;
    const id = '00000000-0000-4000-8000-000000000027';
    await page.route('**/api/admin/campaign-setup?*', route => route.fulfill({ json: { success: true, data: { total: 1, hasMore: false,
      requests: [{ id, locationId, businessName: 'Template browser fixture', locationName: 'Recovery branch', requestedAt: new Date().toISOString(),
        status: 'needs_reverification', revision: 9, requiredTemplateVersion, templateVersion: null, verifiedAt: null, locationCount: 1,
        googlePlaceId: 'ChIJ-recovery-browser', organizationId: 991301, providerLocationId: 991302, events: [],
        campaigns: [{ providerId: 'recovery-browser', name: 'Preserved browser campaign', lastSyncAt: new Date().toISOString() }] }] } } }));
    await page.route(`**/api/admin/campaign-setup/${id}`, async route => {
      submitted = route.request().postDataJSON();
      await route.fulfill({ json: { success: true, data: { id, revision: 10 } } });
    });
    await loginViaUI(page, admin, password);
    await page.goto('/admin?tab=campaign-setup');
    const card = page.locator('article').filter({ hasText: 'Template browser fixture' });
    await card.getByText('Update setup / record verification', { exact: true }).click();
    await card.getByLabel('New setup status', { exact: true }).selectOption('verified');
    await expect(card.getByText(/Template: honest-email-v2/)).toBeVisible();
    for (const checkbox of await card.getByRole('checkbox').all()) await checkbox.check();
    requiredTemplateVersion = 'honest-email-v3';
    await page.getByRole('button', { name: 'Refresh', exact: true }).click();
    await expect(card.getByText('Required template: honest-email-v3', { exact: true })).toBeVisible();
    await card.getByText('Update setup / record verification', { exact: true }).click();
    await card.getByLabel('New setup status', { exact: true }).selectOption('verified');
    await expect(card.getByText(/Template: honest-email-v3/)).toBeVisible();
    for (const checkbox of await card.getByRole('checkbox').all()) await expect(checkbox).not.toBeChecked();
    await card.getByLabel('Verified campaign', { exact: true }).selectOption('recovery-browser');
    await card.getByLabel('Confirm Google place ID', { exact: true }).fill('ChIJ-recovery-browser');
    for (const checkbox of await card.getByRole('checkbox').all()) await checkbox.check();
    await card.getByLabel('Operator note (internal)', { exact: true }).fill('Simulated template requirement; fresh checks only.');
    await card.getByRole('button', { name: 'Save setup record', exact: true }).click();
    await expect.poll(() => submitted?.proof?.templateVersion).toBe('honest-email-v3');
  });
});
