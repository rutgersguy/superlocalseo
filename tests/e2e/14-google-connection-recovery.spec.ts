import { test, expect } from '@playwright/test';
import { loginViaUI } from './helpers/auth';
import { IS_PRODUCTION_TARGET } from './config';

test.describe('Google connection recovery UI', () => {
  test.skip(IS_PRODUCTION_TARGET, 'Provider responses are simulated on the isolated stack');
  test('shows failures, popup fallback, business selection and a healthy zero count', async ({ page }) => {
    let phase = 'not_started'; let fail = true; let imports = 0;
    await page.addInitScript(() => { window.open = () => null; });
    await page.route('**/api/integrations/emr/google/connect-link*', async route => {
      if (route.request().method() === 'POST') {
        if (fail) { fail = false; await route.fulfill({ status: 503, json: { success: false, error: { message: 'Connection is temporarily unavailable. Please retry.' } } }); return; }
        phase = 'awaiting_authorization';
        await route.fulfill({ json: { success: true, data: { connectUrl: 'https://app.superlocalseo.com/connect/test' } } }); return;
      }
      await route.fulfill({ json: { success: true, data: { phase, profileSelected: phase === 'profile_selected', selectedAt: '2026-09-09T00:00:00Z', reviewCount: phase === 'profile_selected' ? 0 : null, lastSyncAt: phase === 'profile_selected' ? '2026-09-09T01:00:00Z' : null, connectUrl: null } } });
    });
    await page.route('**/api/integrations/emr/google/sync', async route => { imports++; await route.fulfill({ status: 202, json: { success: true, data: { queued: true } } }); });
    await loginViaUI(page, 'pro@fixture.test', 'TestPass123!');
    await page.goto('/dashboard/settings?tab=integrations');
    const direct = page.getByRole('region', { name: 'Direct Google profile access' });
    await expect(direct).toContainText('Coming soon');
    await expect(direct.getByRole('button')).toHaveCount(0);
    const card = page.getByRole('region', { name: 'Google review connection' });
    await card.getByRole('button', { name: 'Connect Google', exact: true }).click();
    await expect(card.getByRole('alert')).toContainText('temporarily unavailable');
    await card.getByRole('button', { name: 'Connect Google', exact: true }).click();
    await expect(card.getByRole('link', { name: 'Continue Google connection' })).toBeVisible();
    phase = 'select_business';
    await card.getByRole('button', { name: 'Check status' }).click();
    await expect(card.getByText('Select your business', { exact: true })).toBeVisible();
    phase = 'profile_selected';
    await card.getByRole('button', { name: 'Check status' }).click();
    await expect(card.getByText('Business profile selected', { exact: true })).toBeVisible();
    await expect(card.getByText('0 Google reviews imported through this connection.')).toBeVisible();
    await expect(card.getByRole('button', { name: 'Reconnect Google' })).toBeVisible();
    await card.getByRole('button', { name: 'Refresh reviews' }).click();
    await expect(card.getByText('Import requested. Check status shortly to see the result.')).toBeVisible();
    expect(imports).toBe(1);
    await page.screenshot({ path: 'test-results/google-connection-settings.png', fullPage: true });
  });
  test('onboarding uses the same recoverable connection flow', async ({ page }) => {
    await loginViaUI(page, 'pro@fixture.test', 'TestPass123!');
    await page.route('**/api/clients', async route => {
      const response = await route.fetch(); const body = await response.json(); body.data.onboardingStep = 4;
      await route.fulfill({ response, json: body });
    });
    await page.route('**/api/integrations/emr/google/connect-link*', route => route.fulfill({ json: { success: true, data: { phase: 'expired', profileSelected: false, reviewCount: null, lastSyncAt: null, connectUrl: null } } }));
    await page.goto('/onboarding');
    const card = page.getByRole('region', { name: 'Google review connection' });
    await expect(card.getByText('Connection link expired', { exact: true })).toBeVisible();
    await expect(card.getByRole('button', { name: 'Connect Google' })).toBeEnabled();
  });
  test('requires an explicit branch and sends its local ID when connecting', async ({ page }) => {
    const first = '00000000-0000-4000-8000-000000000111';
    const second = '00000000-0000-4000-8000-000000000222';
    await page.addInitScript(() => { window.open = () => null; });
    await page.route('**/api/locations', route => route.fulfill({ json: { success: true, data: [{ id: first, name: 'First branch' }, { id: second, name: 'Second branch' }] } }));
    let selected: string | undefined;
    await page.route('**/api/integrations/emr/google/connect-link*', async route => {
      if (route.request().method() === 'POST') {
        selected = route.request().postDataJSON().locationId;
        await route.fulfill({ json: { success: true, data: { connectUrl: 'https://app.superlocalseo.com/connect/branch-test' } } });
      } else await route.fulfill({ json: { success: true, data: { phase: 'not_started', profileSelected: false, reviewCount: null, lastSyncAt: null, connectUrl: null } } });
    });
    await loginViaUI(page, 'pro@fixture.test', 'TestPass123!');
    await page.goto('/dashboard/settings?tab=integrations');
    const card = page.getByRole('region', { name: 'Google review connection' });
    await expect(card.getByLabel('Business location')).toBeVisible();
    await expect(card.getByRole('button', { name: 'Connect Google', exact: true })).toBeDisabled();
    await card.getByLabel('Business location').selectOption(second);
    await card.getByRole('button', { name: 'Connect Google', exact: true }).click();
    await expect(card.getByRole('link', { name: 'Continue Google connection' })).toBeVisible();
    expect(selected).toBe(second);
  });

  test('recovers an unused direct source only after explicit confirmation and refreshes status', async ({ page }) => {
    let conflict = true; let disconnects = 0; let imports = 0; let connections = 0;
    await page.route('**/api/integrations/emr/google/connect-link*', async route => {
      if (route.request().method() === 'POST') connections++;
      await route.fulfill({ json: { success: true, data: { phase: conflict ? 'source_conflict' : 'not_started', profileSelected: false, reviewCount: null, lastSyncAt: null, connectUrl: null, canDisconnectDirectGoogle: conflict } } });
    });
    await page.route('**/api/integrations/emr/google/sync', async route => { imports++; await route.fulfill({ status: 202, json: { success: true } }); });
    await page.route('**/api/integrations/google', async route => { expect(route.request().method()).toBe('DELETE'); disconnects++; conflict = false; await route.fulfill({ status: 204 }); });
    await loginViaUI(page, 'pro@fixture.test', 'TestPass123!');
    await page.goto('/dashboard/settings?tab=integrations');
    const card = page.getByRole('region', { name: 'Google review connection' });
    await expect(card.getByText('Choose one Google review connection', { exact: true })).toBeVisible();
    await expect(card.getByRole('button', { name: 'Connect Google', exact: true })).toBeDisabled();
    await expect(card.getByText('0 Google reviews imported through this connection.')).toHaveCount(0);
    await page.screenshot({ path: 'test-results/google-source-conflict.png', fullPage: true });
    page.once('dialog', dialog => dialog.dismiss());
    await card.getByRole('button', { name: 'Disconnect unused direct Google access', exact: true }).click();
    expect(disconnects).toBe(0);
    page.once('dialog', dialog => dialog.accept());
    await card.getByRole('button', { name: 'Disconnect unused direct Google access', exact: true }).click();
    await expect(card.getByText('Not connected yet', { exact: true })).toBeVisible();
    await expect(card.getByRole('button', { name: 'Connect Google', exact: true })).toBeEnabled();
    expect(disconnects).toBe(1); expect(imports).toBe(0); expect(connections).toBe(0);
    await page.screenshot({ path: 'test-results/google-source-recovered.png', fullPage: true });
  });

});
