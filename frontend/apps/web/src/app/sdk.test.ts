import { http, HttpResponse } from 'msw';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { API_BASE, server } from '@/test/server';
import { createTestAppRuntime, signInAs } from '@/test/utils';
import { offerReloadWhenGone } from './onDemandFile';
import type { WebAppRuntime } from './runtime';
import { ON_DEMAND_METHODS } from './sdk';

vi.mock('./onDemandFile', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./onDemandFile')>();
  return { offerReloadWhenGone: vi.fn(actual.offerReloadWhenGone) };
});

const runtimes: WebAppRuntime[] = [];

function signedInRuntime() {
  const runtime = createTestAppRuntime();
  runtimes.push(runtime);
  signInAs(runtime, ['USER']);
  return runtime;
}

afterEach(() => {
  runtimes.splice(0).forEach((runtime) => runtime.dispose());
  vi.mocked(offerReloadWhenGone).mockClear();
});

describe('Web SDK', () => {
  it('gives the clients that load on first use every listed method, and sends their calls with the session', async () => {
    const seen: { path: string; authorization: string | null }[] = [];
    server.use(
      http.get(`${API_BASE}/moderation/reports/me`, ({ request }) => {
        seen.push({ path: new URL(request.url).pathname, authorization: request.headers.get('authorization') });
        return HttpResponse.json([]);
      }),
      http.get(`${API_BASE}/analytics/overview`, ({ request }) => {
        seen.push({ path: new URL(request.url).pathname, authorization: request.headers.get('authorization') });
        return HttpResponse.json({ totalUsers: 1 });
      }),
      http.get(`${API_BASE}/admin/dashboard`, ({ request }) => {
        seen.push({ path: new URL(request.url).pathname, authorization: request.headers.get('authorization') });
        return HttpResponse.json({ totalUsers: 1 });
      }),
    );
    const runtime = signedInRuntime();
    const { moderationApi, adminApi, analyticsApi, appealApi } = runtime.sdk;

    expect({
      moderationApi: Object.keys(moderationApi),
      adminApi: Object.keys(adminApi),
      analyticsApi: Object.keys(analyticsApi),
      appealApi: Object.keys(appealApi),
    }).toEqual(ON_DEMAND_METHODS);
    // React Query calls a query function unbound.
    const { getAnalyticsOverview } = analyticsApi;
    await expect(moderationApi.getMyReports()).resolves.toEqual([]);
    await expect(getAnalyticsOverview()).resolves.toEqual({ totalUsers: 1 });
    await expect(moderationApi.getMyReports()).resolves.toEqual([]);
    await expect(adminApi.getDashboard()).resolves.toEqual({ totalUsers: 1 });

    expect(seen).toEqual([
      { path: '/api/v1/moderation/reports/me', authorization: 'Bearer test-access-token' },
      { path: '/api/v1/analytics/overview', authorization: 'Bearer test-access-token' },
      { path: '/api/v1/moderation/reports/me', authorization: 'Bearer test-access-token' },
      { path: '/api/v1/admin/dashboard', authorization: 'Bearer test-access-token' },
    ]);
    // One load per client, each told to the user when its file is gone after a release.
    expect(offerReloadWhenGone).toHaveBeenCalledTimes(3);
  });

  it('checks a reset link through the app gateway without the signed-in session', async () => {
    const seen: { path: string; authorization: string | null; body: unknown }[] = [];
    server.use(
      http.post(`${API_BASE}/auth/reset-password/check`, async ({ request }) => {
        seen.push({
          path: new URL(request.url).pathname,
          authorization: request.headers.get('authorization'),
          body: await request.json(),
        });
        return new HttpResponse(null, { status: 204 });
      }),
    );
    const runtime = signedInRuntime();

    await expect(
      runtime.sdk.passwordResetApi.checkResetToken({ token: 'reset-token-1' }),
    ).resolves.toBeUndefined();

    expect(seen).toEqual([
      { path: '/api/v1/auth/reset-password/check', authorization: null, body: { token: 'reset-token-1' } },
    ]);
  });

  it('opens an appeal session with its own token, never the signed-in one', async () => {
    const seen: { path: string; authorization: string | null }[] = [];
    server.use(
      http.post(`${API_BASE}/auth/appeal-session`, ({ request }) => {
        seen.push({ path: new URL(request.url).pathname, authorization: request.headers.get('authorization') });
        return HttpResponse.json({
          accessToken: 'appeal-token-1',
          tokenType: 'Bearer',
          accessTokenExpiresAt: null,
          refreshTokenExpiresAt: null,
          user: { id: '7c9e6679-7425-40de-944b-e07fc1f90ae7', email: 'appeal@example.test', status: 'SUSPENDED', roles: ['USER'] },
        });
      }),
      http.get(`${API_BASE}/moderation/cases/me`, ({ request }) => {
        seen.push({ path: new URL(request.url).pathname, authorization: request.headers.get('authorization') });
        return HttpResponse.json([]);
      }),
    );
    const runtime = signedInRuntime();

    const session = await runtime.sdk.appealApi.startAppealSession({
      email: 'appeal@example.test',
      password: 'wrong-password',
    });
    await runtime.sdk.appealApi.getCasesAboutMe(session.accessToken ?? '');

    expect(seen).toEqual([
      { path: '/api/v1/auth/appeal-session', authorization: null },
      { path: '/api/v1/moderation/cases/me', authorization: 'Bearer appeal-token-1' },
    ]);
    expect(runtime.authStore.getState().accessToken).toBe('test-access-token');
    // The appeal client's load goes through the reload offer as well.
    expect(offerReloadWhenGone).toHaveBeenCalledTimes(1);
  });
});
