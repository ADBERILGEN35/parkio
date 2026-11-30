import type { Profile } from '@parkio/types';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';
import { Route, Routes } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AppRuntimeProvider } from '@/app/AppRuntimeProvider';
import { createWebAppRuntime, type WebAppRuntime } from '@/app/runtime';
import { AuthBootstrap } from '@/auth/AuthBootstrap';
import i18n from '@/i18n';
import * as toast from '@/lib/toast';
import { createMemoryAppRouter } from '@/routing/create-app-router';
import { API_BASE, apiErrorBody, server } from '@/test/server';
import { createTestAppRuntime, renderWithProviders, signInAs } from '@/test/utils';
import { AccountCard } from './AccountCard';

let runtime: WebAppRuntime;

const profile: Profile = {
  id: '0b8f6c3a-0000-0000-0000-000000000020',
  authUserId: '0b8f6c3a-0000-0000-0000-000000000021',
  email: 'tester@parkio.dev',
  displayName: 'Test Driver',
  phoneNumber: null,
  city: 'Istanbul',
  status: 'ACTIVE',
  createdAt: '2026-01-01T09:00:00Z',
};

beforeEach(() => {
  runtime = createTestAppRuntime();
  signInAs(runtime, ['USER']);
  vi.spyOn(toast, 'showWarning').mockImplementation(() => undefined);
  vi.spyOn(window, 'confirm').mockReturnValue(true);
  server.use(http.get(`${API_BASE}/users/me`, () => HttpResponse.json(profile)));
});

afterEach(() => {
  vi.restoreAllMocks();
});

/**
 * #672 (AUTH-07): when "log out of all devices" fails, this browser still holds a valid HttpOnly
 * refresh cookie. It is signed out the way "Sign out" does it, so the cookie is revoked, or, if
 * that fails too, the session is not restored on the next visit.
 */
describe('AccountCard log out of all devices, when it fails', () => {
  async function logOutOfAllDevices() {
    renderWithProviders(
      <Routes>
        <Route path="/profile" element={<AccountCard />} />
        <Route path="/login" element={<div>Login page</div>} />
      </Routes>,
      { runtime, initialEntries: ['/profile'] },
    );
    const user = userEvent.setup();
    await user.click(
      await screen.findByRole('button', { name: i18n.t('settings:account.logoutAll') }),
    );
    expect(await screen.findByText('Login page')).toBeInTheDocument();
  }

  it('revokes this browser’s refresh cookie with a plain sign-out', async () => {
    let singleLogouts = 0;
    server.use(
      http.post(`${API_BASE}/auth/logout-all`, () =>
        HttpResponse.json(apiErrorBody('SERVICE_UNAVAILABLE', 'down'), { status: 503 }),
      ),
      http.post(`${API_BASE}/auth/logout`, () => {
        singleLogouts += 1;
        return new HttpResponse(null, { status: 204 });
      }),
    );

    await logOutOfAllDevices();

    expect(singleLogouts).toBe(1);
    expect(toast.showWarning).toHaveBeenCalledWith(i18n.t('settings:account.logoutAllOffline'));
    expect(runtime.authStore.getState().lifecycle).toBe('anonymous');
  });

  // The next load of a protected entry restores through the refresh cookie unless the sign-out
  // is still pending. '/', '/map' and '/profile' are protected entries of the real route manifest.
  it.each(['/', '/map', '/profile'])(
    'keeps the next load of %s from restoring the session when the plain sign-out fails too',
    async (pathname) => {
      server.use(
        http.post(`${API_BASE}/auth/logout-all`, () => HttpResponse.error()),
        http.post(`${API_BASE}/auth/logout`, () => HttpResponse.error()),
      );
      await logOutOfAllDevices();
      runtime.dispose();

      // The next visit: the cookie would still restore the session if the app asked for it.
      let refreshes = 0;
      server.use(
        http.post(`${API_BASE}/auth/refresh-token`, () => {
          refreshes += 1;
          return HttpResponse.json({
            accessToken: 'restored',
            user: { id: 'u1', email: 'tester@parkio.dev', status: 'ACTIVE', roles: ['USER'] },
          });
        }),
      );
      const nextVisit = createWebAppRuntime({
        baseURL: API_BASE,
        createRouter: () => createMemoryAppRouter({ initialEntries: [pathname] }),
      });
      render(
        <AppRuntimeProvider runtime={nextVisit}>
          <AuthBootstrap />
        </AppRuntimeProvider>,
      );

      await waitFor(() => expect(nextVisit.authStore.getState().bootstrapPending).toBe(false));
      expect(nextVisit.authStore.getState().lifecycle).toBe('anonymous');
      expect(refreshes).toBe(0);
      nextVisit.dispose();
    },
  );
});
