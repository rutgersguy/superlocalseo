import { test, expect } from '@playwright/test';
import { loginViaUI } from './helpers/auth';
import { IS_PRODUCTION_TARGET } from './config';

test.beforeEach(async () => { test.skip(IS_PRODUCTION_TARGET, 'Launch regression uses isolated fixtures only'); });

for (const plan of ['starter', 'pro', 'multi']) {
  test(`${plan} annual signup intent survives Settings and checkout`, async ({ page }) => {
    await page.route('**/api/auth/register', route => route.fulfill({ status: 201, contentType: 'application/json', body: JSON.stringify({ success: true, data: { userId: 'signup-fixture', clientId: 'signup-fixture' } }) }));
    await page.goto(`/register?plan=${plan}&interval=year`);
    await page.getByLabel('Business Name').fill('Launch regression');
    await page.getByLabel('Email').fill('launch@fixture.test');
    await page.getByLabel('Password', { exact: true }).fill('TestPass123!');
    await page.getByRole('button', { name: 'Create account', exact: true }).click();
    await expect(page).toHaveURL(/registered/);
    await page.route('**/api/billing/status', async route => {
      const catalog = await (await page.request.get('/api/billing/catalog')).json();
      await route.fulfill({ json: { success: true, data: { status: 'trialing', pricingVersion: catalog.data.version, trialDaysLeft: 10, locationCount: 1, locationsLimit: 1, limits: catalog.data.plans.pro, usage: [], canManageBilling: true, planKey: 'pro', interval: 'month' } } });
    });
    await loginViaUI(page, 'pro@fixture.test', 'TestPass123!');
    await page.goto('/dashboard/settings?tab=billing');
    await expect(page.getByLabel('Annual — two months free')).toBeChecked();
    await expect(page.getByRole('link', { name: `Continue with ${plan}`, exact: true })).toBeVisible();
    await page.reload();
    await expect(page.getByLabel('Annual — two months free')).toBeChecked();
    await page.getByRole('link', { name: `Continue with ${plan}`, exact: true }).click();
    await expect(page.getByLabel('Annual — two months free')).toBeChecked();
    let confirmations = 0;
    await page.route('**/api/billing/subscription-intent', route => { confirmations++; return route.fulfill({ status: 500, json: { success: false } }); });
    await page.route('**/api/billing/subscription-preview', async route => {
      expect(route.request().postDataJSON()).toMatchObject({ plan, interval: 'year' });
      await route.fulfill({ json: { success: true, data: { amountDue: 199000, renewalAmount: 199000, previewToken: 'test-preview' } } });
    });
    await page.getByRole('button', { name: 'Review total', exact: true }).click();
    await expect(page.getByRole('status')).toContainText('Due today: $1,990.00');
    expect(confirmations).toBe(0);
    await page.getByLabel('Monthly', { exact: true }).check();
    await page.reload();
    await expect(page.getByLabel('Monthly', { exact: true })).toBeChecked();
    await expect(page.getByRole('button', { name: 'Review total', exact: true })).toBeVisible();
  });
}

test('public policies and signup expose both billing intervals and policy links', async ({ page }) => {
  await page.goto('/terms');
  await expect(page.getByText(/monthly or annual/i).first()).toBeVisible();
  await page.goto('/register?plan=pro&interval=year');
  await expect(page.getByRole('link', { name: 'Terms of Service', exact: true })).toBeVisible();
  await expect(page.getByRole('link', { name: 'Privacy Policy', exact: true })).toBeVisible();
});

for (const storage of ['invalid', 'unavailable']) {
  test(`checkout handles ${storage} saved billing preferences`, async ({ page }) => {
    await page.route('**/api/billing/status', route => route.fulfill({ json: { success: true, data: { status: 'trialing', trialDaysLeft: 10 } } }));
    await loginViaUI(page, 'pro@fixture.test', 'TestPass123!');
    await page.addInitScript(mode => {
      if (mode === 'invalid') {
        localStorage.setItem('selectedPlan', 'not-a-plan'); localStorage.setItem('selectedInterval', 'invalid');
      } else {
        const get = Storage.prototype.getItem; const set = Storage.prototype.setItem;
        Storage.prototype.getItem = function(key) { if (key.startsWith('selected')) throw new Error('Storage unavailable'); return get.call(this, key); };
        Storage.prototype.setItem = function(key, value) { if (key.startsWith('selected')) throw new Error('Storage unavailable'); return set.call(this, key, value); };
      }
    }, storage);
    await page.goto('/billing?subscribe=1');
    await expect(page.getByLabel('Monthly', { exact: true })).toBeChecked();
    await page.getByLabel('Annual — two months free').check();
    await expect(page.getByLabel('Annual — two months free')).toBeChecked();
    await expect(page.getByRole('button', { name: 'Review total', exact: true })).toBeEnabled();
    await expect(page.getByRole('link', { name: 'Terms of Service', exact: true })).toBeVisible();
  });
}

for (const storage of ['blocked', 'changed-in-another-tab']) {
  test(`Settings hands its visible selection to checkout when storage is ${storage}`, async ({ page }) => {
    await page.route('**/api/billing/status', async route => {
      const catalog = await (await page.request.get('/api/billing/catalog')).json();
      await route.fulfill({ json: { success: true, data: { status: 'trialing', pricingVersion: catalog.data.version, trialDaysLeft: 10, locationCount: 1, locationsLimit: 1, limits: catalog.data.plans.pro, usage: [], canManageBilling: true, planKey: 'pro', interval: 'month' } } });
    });
    await loginViaUI(page, 'pro@fixture.test', 'TestPass123!');
    if (storage === 'blocked') await page.addInitScript(() => {
      const get = Storage.prototype.getItem; const set = Storage.prototype.setItem;
      Storage.prototype.getItem = function(key) { if (key.startsWith('selected')) throw new Error('blocked'); return get.call(this, key); };
      Storage.prototype.setItem = function(key, value) { if (key.startsWith('selected')) throw new Error('blocked'); return set.call(this, key, value); };
    });
    await page.goto('/dashboard/settings?tab=billing');
    await page.getByRole('button', { name: 'Choose Multi', exact: true }).click();
    await page.getByLabel('Annual — two months free').check();
    if (storage !== 'blocked') await page.evaluate(() => { localStorage.setItem('selectedPlan', 'starter'); localStorage.setItem('selectedInterval', 'month'); });
    await page.getByRole('link', { name: 'Continue with multi', exact: true }).click();
    await expect(page.getByLabel('Annual — two months free')).toBeChecked();
    await expect(page.getByRole('heading', { name: 'Multi · $3,990.00/year before discounts', exact: true })).toBeVisible();
    await page.getByLabel('Monthly', { exact: true }).check();
    await page.reload();
    await expect(page.getByLabel('Monthly', { exact: true })).toBeChecked();
  });
}

test('policy updates retain the previous version for existing accounts', async ({ page }) => {
  await page.goto('/terms');
  await expect(page.getByText(/existing accounts remain under/i)).toBeVisible();
  await page.getByRole('link', { name: 'Previous Terms of Service', exact: true }).click();
  await expect(page.getByText('Effective May 7, 2026')).toBeVisible();
  await page.goto('/privacy');
  await expect(page.getByRole('heading', { name: 'Privacy Policy', exact: true })).toBeVisible();
  await expect(page.getByRole('cell', { name: 'Crisp', exact: true })).toBeVisible();
  await expect(page.getByText(/reviewer name, rating and platform/i)).toBeVisible();
  await expect(page.getByText(/native private feedback.*stored in SuperLocalSEO/i)).toBeVisible();
});


test('a missing subscription on a payment-return URL offers recovery instead of waiting forever', async ({ page }) => {
  await page.route('**/api/billing/status', route => route.fulfill({ json: { success: true, data: { status: 'active', billingIssue: 'SUBSCRIPTION_MISSING', canStartSubscription: true, pricingVersion: '2026-09' } } }));
  await loginViaUI(page, 'pro@fixture.test', 'TestPass123!');
  await page.goto('/billing?redirect_status=succeeded');
  await expect(page.getByRole('alert')).toContainText('We could not find your previous subscription.');
  await expect(page.getByRole('button', { name: 'Review total', exact: true })).toBeEnabled();
});
test('team admins are directed to the account owner instead of starting personal checkout', async ({ page }) => {
  await page.route('**/api/billing/status', async route => {
    const catalog = await (await page.request.get('/api/billing/catalog')).json();
    await route.fulfill({ json: { success: true, data: { status: 'active', billingIssue: 'SUBSCRIPTION_MISSING', canStartSubscription: false, canManageBilling: true, pricingVersion: catalog.data.version, planKey: 'pro', limits: catalog.data.plans.pro, usage: [], interval: 'month' } } });
  });
  await loginViaUI(page, 'pro@fixture.test', 'TestPass123!');
  await page.goto('/billing');
  await expect(page.getByText('Ask the account owner to restart billing.', { exact: false })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Review total', exact: true })).toHaveCount(0);
  await page.goto('/dashboard/settings?tab=billing');
  await expect(page.getByText('Ask the account owner to restart billing.', { exact: false })).toBeVisible();
  await expect(page.getByRole('link', { name: /^Continue with/ })).toHaveCount(0);
});
