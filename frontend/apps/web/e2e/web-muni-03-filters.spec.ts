import { expect, test, type Page } from '@playwright/test';
import { mockSignedInSession } from './fixtures/session';

/**
 * WEB-MUNI-03 — municipal filter smoke.
 *
 * Default Playwright builds leave `VITE_WEB_MUNICIPAL_DISCOVERY_ENABLED` off.
 * Full filter interaction coverage lives in Vitest (`municipalDiscoveryEnabled`).
 * This smoke asserts the community map path stays usable and municipal filter
 * UI does not leak when the flag is off.
 */
async function installMapMocks(page: Page) {
  await page.addInitScript(() => {
    localStorage.setItem('parkio.locale', 'en');
  });

  await page.route('**/api/v1/parking/spots/nearby**', async (route) => {
    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify([]),
    });
  });

  await page.route('**/api/v1/parking/facilities/nearby**', async (route) => {
    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify([]),
    });
  });

  await page.route('**/api/v1/parking/sessions/active', async (route) => {
    await route.fulfill({ status: 204 });
  });

  await page.route('**/api/v1/notifications/me', async (route) => {
    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify([]),
    });
  });

  await page.route('**/api/v1/notifications/me/unread-count', async (route) => {
    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({ count: 0 }),
    });
  });
}

test.describe('WEB-MUNI-03 municipal filters flag default', () => {
  test('map remains usable without municipal filter UI when flag is off', async ({ page }) => {
    await installMapMocks(page);
    await mockSignedInSession(page);
    await page.goto('/map?lat=38.4237&lng=27.1428');

    // The map, not the sign-in page (#736): its results panel, its URL and its place search.
    await expect(page.getByRole('complementary', { name: 'Search results', exact: true })).toBeVisible({
      timeout: 15_000,
    });
    await expect(page).toHaveURL((url) => url.pathname === '/map');
    await expect(
      page.getByRole('search', { name: 'Search by place', exact: true }).getByRole('combobox'),
    ).toBeEditable();

    await expect(page.getByTestId('municipal-facility-results')).toHaveCount(0);
    await expect(page.getByTestId('municipal-facility-filters')).toHaveCount(0);
  });
});
