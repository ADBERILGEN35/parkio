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
  delete (navigator as { locks?: LockManager }).locks;
});

/** The browser's Web Locks: one holder at a time, in request order. */
function installLocks() {
  let queue: Promise<unknown> = Promise.resolve();
  const request = (name: string, callback: (lock: Lock | null) => unknown) => {
    const turn = queue.then(() => callback({ name, mode: 'exclusive' } as Lock));
    queue = turn.catch(() => undefined);
    return turn;
  };
  Object.defineProperty(navigator, 'locks', { value: { request }, configurable: true });
}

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

    // The page leaves before the revoke, which goes on in the background (#752).
    await waitFor(() => expect(singleLogouts).toBe(1));
    expect(toast.showWarning).toHaveBeenCalledWith(i18n.t('settings:account.logoutAllOffline'));
    expect(runtime.authStore.getState().lifecycle).toBe('anonymous');
  });

  // #752: the plain sign-out's revoke takes its turn with every tab's refreshes, so it can wait for
  // one in flight. The page leaves right after the local sign-out all the same, as "Sign out" does,
  // and the revoke goes on.
  it('leaves the account page at once while a refresh holds the lock, and the revoke still goes out', async () => {
    installLocks();
    let answerRefresh: () => void = () => undefined;
    const refreshAnswered = new Promise<void>((resolve) => {
      answerRefresh = resolve;
    });
    let singleLogouts = 0;
    server.use(
      http.post(`${API_BASE}/auth/refresh-token`, async () => {
        await refreshAnswered;
        return HttpResponse.json({
          accessToken: 'refreshed',
          user: { id: 'u1', email: 'tester@parkio.dev', status: 'ACTIVE', roles: ['USER'] },
        });
      }),
      http.post(`${API_BASE}/auth/logout-all`, () =>
        HttpResponse.json(apiErrorBody('SERVICE_UNAVAILABLE', 'down'), { status: 503 }),
      ),
      http.post(`${API_BASE}/auth/logout`, () => {
        singleLogouts += 1;
        return new HttpResponse(null, { status: 204 });
      }),
    );
    const refreshing = runtime.authSession.refreshThroughSdk();

    await logOutOfAllDevices();

    expect(runtime.authStore.getState().lifecycle).toBe('anonymous');
    expect(singleLogouts).toBe(0);
    answerRefresh();
    await expect(refreshing).resolves.toBeNull();
    // The refresh revoked the cookie it rotated, for the pending sign-out (#735), which is now done.
    await waitFor(() => expect(localStorage.getItem('parkio.signOutPending')).toBeNull());
    expect(singleLogouts).toBe(1);
    expect(toast.showWarning).toHaveBeenCalledTimes(1);
    expect(toast.showWarning).toHaveBeenCalledWith(i18n.t('settings:account.logoutAllOffline'));
  });

  // #752: one warning says that this browser was signed out; the plain sign-out adds none of its own.
  it('shows one warning when the plain sign-out cannot reach the server either', async () => {
    const revoke = vi.spyOn(runtime.sdk.authApi, 'logout');
    server.use(
      http.post(`${API_BASE}/auth/logout-all`, () => HttpResponse.error()),
      http.post(`${API_BASE}/auth/logout`, () => HttpResponse.error()),
    );

    await logOutOfAllDevices();
    // Once the revoke has failed, the sign-out finishes in microtasks: a task later it is done, and a
    // warning of its own would have been shown.
    await waitFor(() => expect(revoke).toHaveBeenCalledTimes(1));
    await expect(revoke.mock.results[0]?.value).rejects.toThrow();
    await new Promise((resolve) => setTimeout(resolve, 0));

    expect(toast.showWarning).toHaveBeenCalledTimes(1);
    expect(toast.showWarning).toHaveBeenCalledWith(i18n.t('settings:account.logoutAllOffline'));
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
