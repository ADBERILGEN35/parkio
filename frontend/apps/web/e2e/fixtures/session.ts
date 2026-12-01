import type { Page } from '@playwright/test';

const USER_ID = '6f9619ff-8b86-4d01-b42d-00cf4fc964ff';
const user = { id: USER_ID, email: 'tester@parkio.dev', status: 'ACTIVE', roles: ['USER'] };

/**
 * Restores a signed-in session for a mocked spec (#736). Cold start refreshes the session with
 * `POST /auth/refresh-token`. The e2e dev server answers that with a 404, so without this mock the
 * app settles signed out and a protected page such as /map redirects to /login.
 *
 * It answers the session and account reads only. Every other request falls back to the routes
 * the spec registered, in whichever order they were registered.
 */
export async function mockSignedInSession(page: Page): Promise<void> {
  await page.route('**/api/v1/**', async (route) => {
    const request = route.request();
    const method = request.method();
    const path = new URL(request.url()).pathname.replace(/^\/api\/v1/, '');
    const json = (data: unknown) =>
      route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(data) });

    if (method === 'POST' && path === '/auth/refresh-token') {
      return json({
        accessToken: 'access-user',
        tokenType: 'Bearer',
        accessTokenExpiresAt: '2999-01-01T00:00:00Z',
        refreshTokenExpiresAt: '2999-01-01T00:00:00Z',
        user,
      });
    }
    if (method === 'GET' && path === '/auth/me') return json(user);
    if (method === 'GET' && path === '/users/me') {
      return json({
        id: USER_ID,
        authUserId: USER_ID,
        email: user.email,
        displayName: 'Test Driver',
        phoneNumber: null,
        city: 'Izmir',
        status: 'ACTIVE',
        createdAt: '2026-01-01T09:00:00Z',
      });
    }
    if (method === 'GET' && path === '/users/me/stats') {
      return json({ trustScore: 72, trustBand: 'HIGH_TRUST', totalPoints: 10, currentLevel: 1 });
    }
    if (method === 'GET' && path === '/users/me/preferences') {
      return json({ preferredRadiusMeters: 1500, notificationsEnabled: true, preferredLocale: null });
    }
    return route.fallback();
  });
}
