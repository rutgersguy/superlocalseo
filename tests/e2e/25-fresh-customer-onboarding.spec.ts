import { test, expect, Page } from '@playwright/test';
import { uniqueEmail, registerViaAPI, loginViaUI } from './helpers/auth';
import { dbQuery } from './helpers/db';
import { IS_PRODUCTION_TARGET } from './config';

const password = 'TestPass123!';
async function fresh(page: Page) {
  const email = uniqueEmail();
  await registerViaAPI(email, password, 'Fresh service business');
  dbQuery(`UPDATE users SET email_verified=true WHERE email='${email}'`);
  await loginViaUI(page, email, password);
  await expect(page.getByPlaceholder('e.g. Sunrise Fitness, Metro Law Group')).toHaveValue('Fresh service business');
  return email;
}
async function locationStep(page: Page) {
  await page.getByRole('button', { name: 'Next', exact: true }).click();
  await expect(page.getByText('Step 2 of 4')).toBeVisible();
  await page.getByRole('button', { name: '+ Add location', exact: true }).click();
  await page.getByPlaceholder('e.g. Main Office').fill('Tulsa service team');
}

test.describe('Fresh customer onboarding acceptance', () => {
  test.skip(IS_PRODUCTION_TARGET, 'Isolated database only; external services disabled by the rehearsal harness');

  test('new browser signup reaches native setup, pending campaign, unavailable link, and empty reports', async ({ page }) => {
    const email = uniqueEmail();
    await page.goto('/register');
    await page.getByLabel('Business Name', { exact: true }).fill('Fresh service business');
    await page.getByLabel('Email', { exact: true }).fill(email);
    await page.getByLabel('Password', { exact: true }).fill(password);
    await page.getByRole('button', { name: 'Create account', exact: true }).click();
    await expect(page).toHaveURL(/\/registered$/);
    await loginViaUI(page, email, password);
    await expect(page.getByPlaceholder('e.g. Sunrise Fitness, Metro Law Group')).toHaveValue('Fresh service business');
    await locationStep(page);
    await page.getByRole('button', { name: 'Cancel', exact: true }).click();
    expect(dbQuery(`SELECT count(*) FROM locations WHERE client_id=(SELECT id FROM clients WHERE user_id=(SELECT id FROM users WHERE email='${email}'))`)).toBe('0');
    await page.getByRole('button', { name: '+ Add location', exact: true }).click();
    await page.getByPlaceholder('Austin').fill('Tulsa');
    await page.getByPlaceholder('TX').fill('OK');
    await page.getByPlaceholder('Search for a city…').fill('Tulsa, OK');
    await page.getByPlaceholder('Search for a city…').press('Enter');
    await page.getByRole('button', { name: 'Add location', exact: true }).click();
    await expect(page.getByText('Tulsa service team', { exact: true })).toBeVisible();
    for (const step of [3, 4]) {
      await page.getByRole('button', { name: 'Next', exact: true }).click();
      await expect(page.getByText(`Step ${step} of 4`)).toBeVisible();
    }
    await page.getByRole('button', { name: 'Finish', exact: true }).click();
    await expect(page).toHaveURL(/\/dashboard$/);
    await page.goto('/dashboard/campaigns');
    const links = page.getByRole('region', { name: 'Review links and QR codes' });
    await expect(links.getByText(/could not automatically confirm a unique Google business match/)).toBeVisible();
    await expect(links.getByRole('button', { name: 'Create review link', exact: true })).toHaveCount(0);
    await page.getByRole('button', { name: 'Campaign setup', exact: true }).click();
    await page.getByRole('button', { name: 'Request campaign setup', exact: true }).click();
    await expect(page.getByText(/Your request is saved and is awaiting configuration and verification/)).toBeVisible();
    await page.getByRole('button', { name: 'Close campaign setup' }).click();
    await page.screenshot({ path: 'test-results/fresh-customer-campaigns.png', fullPage: true });
    await page.goto('/dashboard/reports');
    await expect(page.getByText(/No reports yet/)).toBeVisible();
    await page.screenshot({ path: 'test-results/fresh-customer-reports.png', fullPage: true });
  });

  test('keeps an invalid business name on the current step with the server validation error', async ({ page }) => {
    await fresh(page);
    await page.getByPlaceholder('e.g. Sunrise Fitness, Metro Law Group').fill('X');
    await page.getByRole('button', { name: 'Next', exact: true }).click();
    await expect(page.getByText('Step 1 of 4')).toBeVisible();
    await expect(page.getByText(/Business name must be at least 2 characters/)).toBeVisible();
  });

  test('stores a service-area location without asking for a private street address', async ({ page }) => {
    const email = await fresh(page);
    await locationStep(page);
    await page.getByPlaceholder('Austin').fill('Tulsa');
    await page.getByPlaceholder('TX').fill('OK');
    await page.getByPlaceholder('Search for a city…').fill('Tulsa, OK');
    await page.getByPlaceholder('Search for a city…').press('Enter');
    await expect(page.getByRole('button', { name: 'Add location', exact: true })).toBeEnabled();
    await page.getByRole('button', { name: 'Add location', exact: true }).click();
    await expect(page.getByText('Tulsa service team', { exact: true })).toBeVisible();
    const stored = JSON.parse(dbQuery(`SELECT row_to_json(l) FROM (SELECT address, city, state, service_area, google_place_id, lat, lng FROM locations WHERE client_id=(SELECT id FROM clients WHERE user_id=(SELECT id FROM users WHERE email='${email}'))) l`));
    expect(stored).toMatchObject({ city: 'Tulsa', state: 'OK', service_area: ['Tulsa, OK'], google_place_id: null, lat: null, lng: null });
    expect(stored.address || null).toBeNull();
    await page.reload();
    await expect(page.getByText('Tulsa service team', { exact: true })).toBeVisible();
    await expect(page.getByText('Tulsa, OK', { exact: true }).first()).toBeVisible();
    await page.screenshot({ path: 'test-results/fresh-service-area.png', fullPage: true });
  });

  test('retains the only saved location after the API refuses its removal', async ({ page }) => {
    const email = await fresh(page);
    await locationStep(page);
    await page.getByPlaceholder('123 Main St').fill('123 Main St');
    await page.getByRole('button', { name: 'Add location', exact: true }).click();
    await expect(page.getByText('Tulsa service team', { exact: true })).toBeVisible();
    await page.getByRole('button', { name: 'Remove', exact: true }).click();
    await expect(page.getByText('Cannot delete the only location')).toBeVisible();
    await expect(page.getByText('Tulsa service team', { exact: true })).toBeVisible();
    expect(dbQuery(`SELECT count(*) FROM active_locations WHERE client_id=(SELECT id FROM clients WHERE user_id=(SELECT id FROM users WHERE email='${email}'))`)).toBe('1');
  });

  test('does not leave onboarding when completion was rejected', async ({ page }) => {
    await fresh(page);
    for (const step of [2, 3, 4]) {
      await page.getByRole('button', { name: 'Next', exact: true }).click();
      await expect(page.getByText(`Step ${step} of 4`)).toBeVisible();
    }
    await page.route('**/api/clients/complete-onboarding', route => route.fulfill({ status: 503, json: { success: false, error: { message: 'Setup save is temporarily unavailable. Please retry.' } } }));
    await page.getByRole('button', { name: 'Finish', exact: true }).click();
    await expect(page.getByText('Setup save is temporarily unavailable. Please retry.')).toBeVisible();
    await expect(page).toHaveURL(/\/onboarding$/);
    await expect(page.getByRole('button', { name: 'Finish', exact: true })).toBeEnabled();
  });

  test('stays on the current step when saving Finish later is rejected', async ({ page }) => {
    await fresh(page);
    await page.route('**/api/clients', async route => {
      if (route.request().method() === 'PATCH') await route.fulfill({ status: 503, json: { success: false, error: { message: 'Progress was not saved. Please retry.' } } });
      else await route.continue();
    });
    await page.getByRole('button', { name: 'Finish later', exact: true }).click();
    await expect(page.getByText('Progress was not saved. Please retry.')).toBeVisible();
    await expect(page).toHaveURL(/\/onboarding$/);
  });

  test('retains a saved keyword when deletion is rejected', async ({ page }) => {
    await fresh(page);
    await locationStep(page);
    await page.getByPlaceholder('123 Main St').fill('123 Main St');
    await page.getByRole('button', { name: 'Add location', exact: true }).click();
    await expect(page.getByText('Tulsa service team', { exact: true })).toBeVisible();
    await page.getByRole('button', { name: 'Next', exact: true }).click();
    await expect(page.getByText('Step 3 of 4')).toBeVisible();
    await page.getByPlaceholder('e.g. personal trainer in Brooklyn').fill('fixture drain repair');
    await page.getByRole('button', { name: 'Add', exact: true }).click();
    const keyword = page.locator('span').filter({ hasText: /^fixture drain repair\s*×$/ });
    await expect(keyword).toBeVisible();
    await page.route('**/api/keywords/*', route => route.request().method() === 'DELETE'
      ? route.fulfill({ status: 503, json: { success: false, error: { message: 'Keyword could not be removed. Please retry.' } } }) : route.continue());
    await keyword.getByRole('button').click();
    await expect(page.getByText('Keyword could not be removed. Please retry.')).toBeVisible();
    await expect(keyword).toBeVisible();
  });
});
