import { expect, Page, test } from '@playwright/test';
import { BASE_URL, IS_PRODUCTION_TARGET } from './config';

// Browser contract tests: every API response is a fixture and all off-origin
// traffic is blocked. Run against a local static build; no API or workers needed.
const locationId = '33333333-3333-4333-8333-333333333333';
const clientId = '44444444-4444-4444-8444-444444444444';
const row = {
  clientId, locationId, businessName: 'Readiness fixture', locationName: 'North branch',
  email: 'owner@example.test', city: 'Tulsa', googlePlaceId: 'ChIJ_fixture_north', snapshot: 'a'.repeat(64),
  mapping: { status: 'legacy', organizationId: '41', providerLocationId: '82', revision: null, verifiedAt: null, identityCurrent: false, reason: 'Historical account IDs have not been inspected for this branch.' },
  provisioning: { status: 'provisioned', credentialStatus: 'available' },
  google: { currentStatus: 'unknown', historicalSelection: 'not_checked', historicalSelectedAt: null as string | null, reason: 'Current Google authorization has not been checked.' },
  reviewSync: { status: 'stale', firstSuccessAt: null, firstSuccessStatus: 'not_recorded', lastSuccessAt: '2026-12-10T10:00:00Z', sourceCount: 12 as number | null, storedCount: 10 as number | null },
  campaign: { status: 'needs_reverification', requestId: 'setup-fixture', verifiedAt: '2026-11-10T10:00:00Z', campaignName: 'North branch campaign', templateVersion: 'previous-template', requiredTemplateVersion: 'current-template', destinationVerified: false },
  report: { scope: 'customer', id: 'report-fixture', status: 'completed', emailStatus: 'accepted', generatedAt: '2026-12-01T10:00:00Z', periodMonth: 11, periodYear: 2026 },
  unresolvedTasks: ['Inspect the provider mapping for this branch.', 'Verify the campaign review destination.'],
  actions: {
    provisioning_retry: { allowed: false, reason: 'Provider integration is already available.' },
    review_import_retry: { allowed: true, reason: 'Retry the import for this location.' },
  },
  lastRecovery: null,
};
const response = (locations: Array<Omit<typeof row, 'report'> & { report: typeof row.report | null }> = [row], page = 1, total = locations.length) => ({ success: true, data: { observedAt: '2026-12-12T12:00:00Z', page, pageSize: 25, total, hasMore: page === 1 && total > 25, locations } });

async function isolate(page: Page, role = 'admin') {
  const token = `fixture.${Buffer.from(JSON.stringify({ userId: 'fixture-user', role })).toString('base64')}.fixture`;
  await page.route('**/*', async route => {
    const url = new URL(route.request().url());
    if (url.origin !== new URL(BASE_URL).origin) return route.abort('blockedbyclient');
    if (url.pathname === '/api/auth/refresh') return route.fulfill({ json: { success: true, data: { accessToken: token } } });
    if (url.pathname === '/api/clients') return route.fulfill({ json: { success: true, data: role === 'admin' ? null : { id: clientId, businessName: 'Client fixture', onboardingStep: 4, productLine: 'pro', emailVerified: true, locations: [] } } });
    if (url.pathname.startsWith('/api/')) return route.fulfill({ status: 404, json: { success: false, error: { message: 'No fixture for this API request.' } } });
    return route.continue();
  });
}

async function showRecovery(page: Page) {
  await page.goto('/admin?tab=readiness');
  await page.getByText('Recovery actions', { exact: true }).click();
  await page.getByRole('combobox', { name: 'Recovery action', exact: true }).selectOption('review_import_retry');
}

test.describe('Admin readiness browser acceptance', () => {
  test.skip(IS_PRODUCTION_TARGET, 'Local isolated browser fixture only');

  test('lists location facts honestly, links existing tools, searches, paginates, and fits mobile', async ({ page }) => {
    await isolate(page);
    const mutations: string[] = [];
    page.on('request', request => { if (request.url().includes('/api/admin/') && request.method() !== 'GET') mutations.push(request.url()); });
    await page.route('**/api/admin/readiness?*', async route => {
      const query = new URL(route.request().url()).searchParams;
      const pageNumber = Number(query.get('page'));
      await route.fulfill({ json: query.get('search') === 'missing' ? response([]) : response([{ ...row, locationName: pageNumber === 2 ? 'South branch' : row.locationName }], pageNumber, 26) });
    });
    await page.goto('/admin?tab=readiness');
    await expect(page.getByRole('heading', { name: 'Location readiness', exact: true })).toBeVisible();
    await expect(page.getByRole('heading', { name: 'Readiness fixture — North branch' })).toBeVisible();
    await expect(page.getByText('owner@example.test · Tulsa', { exact: true })).toBeVisible();
    await expect(page.getByText('Historical account route', { exact: true })).toBeVisible();
    await expect(page.getByText('Unknown — not checked live', { exact: true })).toBeVisible();
    await expect(page.getByText('Accepted by email provider', { exact: true })).toBeVisible();
    await expect(page.getByText('Verification needed', { exact: true })).toBeVisible();
    await expect(page.getByText('current-template', { exact: true })).toBeVisible();
    await expect(page.getByRole('link', { name: 'Open provider mappings' })).toHaveAttribute('href', '/admin?tab=provider-mappings');
    await expect(page.getByRole('link', { name: 'Open campaign setup' })).toHaveAttribute('href', '/admin?tab=campaign-setup');
    await expect(page.getByRole('link', { name: 'Free report leads' })).toHaveAttribute('href', '/admin?tab=free-reports');
    await page.getByRole('button', { name: 'Next', exact: true }).click();
    await expect(page.getByRole('heading', { name: 'Readiness fixture — South branch' })).toBeVisible();
    await expect(page.getByText('Page 2 · 26 locations', { exact: true })).toBeVisible();
    await page.getByLabel('Search locations').fill('missing');
    await page.getByRole('button', { name: 'Search', exact: true }).click();
    await expect(page.getByText('No locations match this search.', { exact: true })).toBeVisible();
    await expect(page.getByText('Page 1 · 0 locations', { exact: true })).toBeVisible();
    await page.getByLabel('Search locations').fill('');
    await page.getByRole('button', { name: 'Search', exact: true }).click();
    await page.setViewportSize({ width: 390, height: 844 });
    await expect(page.getByText('Unknown — not checked live', { exact: true })).toBeVisible();
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    await page.screenshot({ path: 'test-results/admin-readiness-mobile.png', fullPage: true });
    expect(mutations).toEqual([]);
  });

  test('requires an audit note, scopes recovery, and blocks repeated pending or accepted actions', async ({ page }) => {
    await isolate(page);
    await page.route('**/api/admin/readiness?*', route => route.fulfill({ json: response() }));
    let finish: () => void = () => {};
    const pending = new Promise<void>(resolve => { finish = resolve; });
    const requests: Record<string, unknown>[] = [];
    await page.route(`**/api/admin/readiness/${locationId}/recover`, async route => {
      requests.push(route.request().postDataJSON());
      await pending;
      await route.fulfill({ status: 202, json: { success: true, data: { eventId: 'event-fixture', action: 'review_import_retry', status: 'queued', queued: true } } });
    });
    await showRecovery(page);
    await expect(page.getByRole('option', { name: 'Restore provider integration', exact: true })).toHaveAttribute('disabled', '');
    await expect(page.getByRole('button', { name: 'Run recovery', exact: true })).toBeDisabled();
    await page.getByLabel('Operator note (internal)').fill('Confirmed source and mapped branch before retry.');
    await page.getByRole('button', { name: 'Run recovery', exact: true }).click();
    await expect(page.getByRole('button', { name: 'Submitting recovery…', exact: true })).toBeDisabled();
    await expect(page.getByLabel('Operator note (internal)')).toBeDisabled();
    expect(requests).toHaveLength(1);
    expect(requests[0]).toMatchObject({ clientId, action: 'review_import_retry', snapshot: row.snapshot, note: 'Confirmed source and mapped branch before retry.' });
    expect(requests[0].requestId).toMatch(/^[0-9a-f-]{36}$/);
    finish();
    await expect(page.getByRole('status')).toContainText('Review import queued. Completion and current Google connection are not confirmed.');
    await expect(page.getByRole('button', { name: 'Run recovery', exact: true })).toBeDisabled();
    await page.getByRole('button', { name: 'Refresh readiness', exact: true }).click();
    await expect(page.getByRole('button', { name: 'Run recovery', exact: true })).toBeDisabled();
    expect(requests).toHaveLength(1);
  });

  for (const failure of ['network', 'queue acknowledgement', 'server error'] as const) {
    test(`freezes the exact recovery payload after ${failure} uncertainty and safely retries it`, async ({ page }) => {
      await isolate(page);
      let snapshot = row.snapshot;
      let readFails = false;
      await page.route('**/api/admin/readiness?*', route => {
        if (readFails) return route.fulfill({ status: 503, json: { success: false, error: { message: 'Read unavailable' } } });
        const search = new URL(route.request().url()).searchParams.get('search');
        return route.fulfill({ json: response(search === 'missing' ? [] : [{ ...row, snapshot }]) });
      });
      const requests: Record<string, unknown>[] = [];
      await page.route(`**/api/admin/readiness/${locationId}/recover`, async route => {
        requests.push(route.request().postDataJSON());
        if (requests.length === 1) {
          if (failure === 'network') return route.abort('failed');
          if (failure === 'server error') return route.fulfill({ status: 500, json: { success: false, error: { code: 'SERVER_ERROR', message: 'Internal service error' } } });
          return route.fulfill({ status: 503, json: { success: false, error: { code: 'RECOVERY_QUEUE_UNAVAILABLE', message: 'Queue acknowledgement unavailable. Retry the same recovery request.' } } });
        }
        return route.fulfill({ status: 202, json: { success: true, data: { eventId: 'event-fixture', action: 'review_import_retry', status: 'queued', queued: true } } });
      });
      await showRecovery(page);
      await page.getByLabel('Operator note (internal)').fill('Checked the location before retry.');
      await page.getByRole('button', { name: 'Run recovery', exact: true }).click();
      await expect(page.getByRole('alert')).toBeVisible();
      await expect(page.getByRole('button', { name: 'Retry same recovery request', exact: true })).toBeEnabled();
      await expect(page.getByLabel('Operator note (internal)')).toBeDisabled();
      await expect(page.getByRole('combobox', { name: 'Recovery action', exact: true })).toBeDisabled();
      snapshot = 'b'.repeat(64);
      readFails = true;
      await page.getByRole('button', { name: 'Refresh readiness', exact: true }).click();
      await expect(page.getByRole('alert').filter({ hasText: 'Could not load readiness.' })).toBeVisible();
      await expect(page.getByRole('button', { name: 'Retry same recovery request', exact: true })).toBeDisabled();
      readFails = false;
      await page.getByRole('button', { name: 'Refresh readiness', exact: true }).click();
      await expect(page.getByRole('button', { name: 'Retry same recovery request', exact: true })).toBeEnabled();
      await page.getByLabel('Search locations').fill('missing');
      await page.getByRole('button', { name: 'Search', exact: true }).click();
      await expect(page.getByText('No locations match this search.', { exact: true })).toBeVisible();
      await page.getByLabel('Search locations').fill('');
      await page.getByRole('button', { name: 'Search', exact: true }).click();
      await page.getByText('Recovery actions', { exact: true }).click();
      await expect(page.getByLabel('Operator note (internal)')).toHaveValue('Checked the location before retry.');
      await expect(page.getByLabel('Operator note (internal)')).toBeDisabled();
      await page.getByRole('button', { name: 'Retry same recovery request', exact: true }).click();
      await expect(page.getByRole('status')).toContainText('Review import queued');
      expect(requests).toHaveLength(2);
      expect(requests[1]).toEqual(requests[0]);
    });
  }

  test('honors failure envelopes, allows a fresh intent after rejection, and makes refresh errors visible', async ({ page }) => {
    await isolate(page);
    await page.route('**/api/admin/readiness?*', route => route.fulfill({ json: response() }));
    const requests: Record<string, unknown>[] = [];
    await page.route(`**/api/admin/readiness/${locationId}/recover`, async route => {
      requests.push(route.request().postDataJSON());
      await route.fulfill({ status: 409, json: { success: false, error: { code: 'RECOVERY_BLOCKED', message: 'Readiness changed. Refresh this location before retrying.' } } });
    });
    await showRecovery(page);
    await page.getByLabel('Operator note (internal)').fill('Checked the location before retry.');
    await page.getByRole('button', { name: 'Run recovery', exact: true }).click();
    await expect(page.getByRole('alert')).toContainText('Readiness changed. Refresh this location before retrying.');
    await expect(page.getByRole('status')).toHaveCount(0);
    await expect(page.getByLabel('Operator note (internal)')).toBeEnabled();
    await page.getByRole('button', { name: 'Run recovery', exact: true }).click();
    await expect(page.getByRole('button', { name: 'Run recovery', exact: true })).toBeEnabled();
    expect(requests).toHaveLength(2);
    expect(requests[1].requestId).not.toBe(requests[0].requestId);
    await page.route('**/api/admin/readiness?*', route => route.fulfill({ status: 503, json: { success: false, error: { message: 'Private service details must not be rendered.' } } }));
    await page.getByRole('button', { name: 'Refresh readiness', exact: true }).click();
    await expect(page.getByRole('alert').filter({ hasText: 'Could not load readiness.' })).toBeVisible();
    await expect(page.getByText('Private service details must not be rendered.')).toHaveCount(0);
    await expect(page.getByText('Showing last loaded facts. Recovery is disabled until readiness refresh succeeds.', { exact: true })).toBeVisible();
    await expect(page.getByRole('button', { name: 'Run recovery', exact: true })).toBeDisabled();
  });

  test('shows source conflicts and unknown counts without inventing a report or a current connection', async ({ page }) => {
    await isolate(page);
    await page.route('**/api/admin/readiness?*', route => route.fulfill({ json: response([{ ...row,
      report: null,
      google: { ...row.google, currentStatus: 'source_conflict', historicalSelection: 'selected', historicalSelectedAt: '2026-11-10T10:00:00Z' },
      reviewSync: { ...row.reviewSync, status: 'source_conflict', sourceCount: null },
      actions: { ...row.actions, review_import_retry: { allowed: false, reason: 'Resolve the Google source conflict before importing.' } },
    }]) }));
    await page.goto('/admin?tab=readiness');
    await expect(page.getByText('Source conflict — check required', { exact: true })).toBeVisible();
    await expect(page.getByText('No customer report recorded.', { exact: true })).toBeVisible();
    await expect(page.getByText('Unknown', { exact: true })).toBeVisible();
    await page.getByText('Recovery actions', { exact: true }).click();
    await expect(page.getByRole('option', { name: 'Retry review import', exact: true })).toHaveAttribute('disabled', '');
    await expect(page.getByRole('button', { name: 'Run recovery', exact: true })).toBeDisabled();
  });

  test('redirects a non-admin before fetching readiness', async ({ page }) => {
    await isolate(page, 'client');
    const requests: string[] = [];
    page.on('request', request => { if (request.url().includes('/api/admin/readiness')) requests.push(request.url()); });
    await page.goto('/admin?tab=readiness');
    await expect(page).toHaveURL(/\/dashboard$/);
    await expect(page.getByRole('heading', { name: 'Location readiness', exact: true })).toHaveCount(0);
    expect(requests).toEqual([]);
  });
});
