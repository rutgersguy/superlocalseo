import { test, expect } from '@playwright/test';
import { loginViaUI } from './helpers/auth';
import { IS_PRODUCTION_TARGET } from './config';

test('switching branches keeps connection links, import requests and readiness scoped', async ({ page }) => {
  test.skip(IS_PRODUCTION_TARGET, 'Isolated branch fixtures with simulated provider responses');
  const first = '00000000-0000-4000-8000-000000000281';
  const second = '00000000-0000-4000-8000-000000000282';
  const checked: string[] = [], connected: string[] = [], imported: string[] = [];
  await page.addInitScript(() => { window.open = () => null; });
  await page.route('**/api/locations', route => route.fulfill({ json: { success: true,
    data: [{ id: first, name: 'First branch' }, { id: second, name: 'Second branch' }] } }));
  await page.route('**/api/integrations/emr/google/connect-link*', async route => {
    if (route.request().method() === 'POST') {
      const id = route.request().postDataJSON().locationId;
      connected.push(id);
      await route.fulfill({ json: { success: true, data: { connectUrl: `https://app.superlocalseo.com/connect/${id}` } } });
      return;
    }
    const id = new URL(route.request().url()).searchParams.get('locationId')!;
    checked.push(id);
    await route.fulfill({ json: { success: true, data: { localLocationId: id, mappingMode: 'explicit',
      phase: id === first ? 'profile_selected' : 'not_started', profileSelected: id === first,
      reviewCount: id === first ? 8 : null, lastSyncAt: id === first ? '2026-12-12T10:00:00Z' : null,
      selectedAt: id === first ? '2026-12-12T09:00:00Z' : null, connectUrl: null } } });
  });
  await page.route('**/api/integrations/emr/google/sync', async route => {
    imported.push(route.request().postDataJSON().locationId);
    await route.fulfill({ status: 202, json: { success: true, data: { queued: true } } });
  });
  await loginViaUI(page, 'pro@fixture.test', 'TestPass123!');
  await page.goto('/dashboard/settings?tab=integrations');
  const card = page.getByRole('region', { name: 'Google review connection' });
  await expect(card.getByRole('button', { name: 'Connect Google', exact: true })).toBeDisabled();
  expect(checked).toEqual([]);
  await card.getByLabel('Business location').selectOption(first);
  await expect(card).toContainText('8 Google reviews imported through this connection.');
  await card.getByRole('button', { name: 'Refresh reviews', exact: true }).click();
  await expect(card).toContainText('Import requested. Check status shortly to see the result.');
  await card.getByRole('button', { name: 'Reconnect Google', exact: true }).click();
  await expect(card.getByRole('link', { name: 'Continue Google connection' })).toHaveAttribute('href', `https://app.superlocalseo.com/connect/${first}`);

  await card.getByLabel('Business location').selectOption(second);
  await expect(card.getByText('Not connected yet', { exact: true })).toBeVisible();
  await expect(card).not.toContainText('8 Google reviews');
  await expect(card.getByRole('link', { name: 'Continue Google connection' })).toHaveCount(0);
  await expect(card).toContainText('No successful import recorded for the current connection yet.');
  await expect(card.getByRole('button', { name: 'Refresh reviews', exact: true })).toHaveCount(0);
  await card.getByRole('button', { name: 'Connect Google', exact: true }).click();
  await expect(card.getByRole('link', { name: 'Continue Google connection' })).toHaveAttribute('href', `https://app.superlocalseo.com/connect/${second}`);
  expect(connected).toEqual([first, second]);
  expect(imported).toEqual([first]);
  expect(checked.every(id => id === first || id === second)).toBe(true);
  await page.screenshot({ path: 'test-results/multi-location-readiness.png', fullPage: true });
  await page.setViewportSize({ width: 390, height: 844 });
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
});

test('a failed location lookup blocks connection until retry confirms the owned locations', async ({ page }) => {
  test.skip(IS_PRODUCTION_TARGET, 'Isolated lookup failure and empty-location responses');
  let locationsAvailable = false, checks = 0;
  await page.route('**/api/locations', route => route.fulfill(locationsAvailable
    ? { json: { success: true, data: [] } }
    : { status: 503, json: { success: false, error: { message: 'Location lookup unavailable' } } }));
  await page.route('**/api/integrations/emr/google/connect-link*', async route => {
    checks++;
    await route.fulfill({ json: { success: true, data: { phase: 'needs_setup', profileSelected: false, reviewCount: null, lastSyncAt: null, connectUrl: null } } });
  });
  await loginViaUI(page, 'pro@fixture.test', 'TestPass123!');
  await page.goto('/dashboard/settings?tab=integrations');
  const card = page.getByRole('region', { name: 'Google review connection' });
  await expect(card).toContainText('Unable to load business locations');
  await expect(card.getByRole('button', { name: 'Connect Google', exact: true })).toBeDisabled();
  expect(checks).toBe(0);
  locationsAvailable = true;
  await card.getByRole('button', { name: 'Check status', exact: true }).click();
  await expect(card.getByText('Ready to connect', { exact: true })).toBeVisible();
  await expect(card.getByRole('button', { name: 'Connect Google', exact: true })).toBeEnabled();
  expect(checks).toBe(1);
});
