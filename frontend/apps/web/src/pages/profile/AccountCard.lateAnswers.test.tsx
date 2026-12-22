import type { Profile } from '@parkio/types';
import { act, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { delay, http, HttpResponse } from 'msw';
import { Route, Routes } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { WebAppRuntime } from '@/app/runtime';
import * as toast from '@/lib/toast';
import { API_BASE, apiErrorBody, server } from '@/test/server';
import { createTestAppRuntime, renderWithProviders, signInAs } from '@/test/utils';
import { AccountCard } from './AccountCard';

const nextUser = {
  id: '0f4af9c8-92db-49b1-bb3e-e1e09f727c91',
  email: 'other@parkio.dev',
  status: 'ACTIVE',
  roles: ['USER'],
};
const profile: Profile = {
  id: '0b8f6c3a-0000-0000-0000-000000000020',
  authUserId: '6f9619ff-8b86-4d01-b42d-00cf4fc964ff',
  email: 'tester@parkio.dev',
  displayName: 'Test Driver',
  phoneNumber: null,
  city: 'Istanbul',
  status: 'ACTIVE',
  createdAt: '2026-01-01T09:00:00Z',
};

const failed = () => HttpResponse.json(apiErrorBody('SERVICE_UNAVAILABLE', 'down'), { status: 503 });
const refused = () => HttpResponse.json(apiErrorBody('UNAUTHORIZED', 'No session.'), { status: 401 });
const done = () => new HttpResponse(null, { status: 204 });

const actions = {
  'change the password': {
    path: '/auth/change-password',
    press: async (user: ReturnType<typeof userEvent.setup>) => {
      await user.type(await screen.findByLabelText('Current password'), 'OldStrong123');
      await user.type(screen.getByLabelText('New password'), 'FreshStrong123');
      await user.type(screen.getByLabelText('Confirm new password'), 'FreshStrong123');
      await user.click(screen.getByRole('button', { name: 'Change password' }));
    },
  },
  'sign out of all devices': {
    path: '/auth/logout-all',
    press: async (user: ReturnType<typeof userEvent.setup>) =>
      user.click(await screen.findByRole('button', { name: 'Sign out of all devices' })),
  },
};
type ActionName = keyof typeof actions;
const names = Object.keys(actions) as ActionName[];

describe('an account action answered late', () => {
  let runtime: WebAppRuntime;
  /** Sign-outs of this browser that the server was asked for. */
  let revokes: number;
  let toldOtherTabs: ReturnType<typeof vi.spyOn>;

  beforeEach(() => {
    runtime = createTestAppRuntime();
    signInAs(runtime, ['USER']);
    revokes = 0;
    toldOtherTabs = vi.spyOn(BroadcastChannel.prototype, 'postMessage').mockImplementation(() => undefined);
    vi.spyOn(toast, 'showSuccess').mockImplementation(() => undefined);
    vi.spyOn(toast, 'showError').mockImplementation(() => undefined);
    vi.spyOn(toast, 'showWarning').mockImplementation(() => undefined);
    vi.spyOn(window, 'confirm').mockReturnValue(true);
    server.use(
      http.get(`${API_BASE}/users/me`, () => HttpResponse.json(profile)),
      http.post(`${API_BASE}/auth/logout`, () => {
        revokes += 1;
        return HttpResponse.json({ revoked: true });
      }),
    );
  });
  afterEach(() => {
    vi.restoreAllMocks();
  });

  /** Presses the button; the answer waits for the returned function. */
  async function send(name: ActionName, answer: () => Response) {
    let release!: () => void;
    const released = new Promise<void>((resolve) => {
      release = resolve;
    });
    const sent = vi.fn();
    server.use(
      http.post(`${API_BASE}${actions[name].path}`, async () => {
        sent();
        await released;
        return answer();
      }),
    );
    renderWithProviders(
      <Routes>
        <Route path="/profile" element={<AccountCard />} />
        <Route path="/map" element={<div>Map page</div>} />
        <Route path="/login" element={<div>Login page</div>} />
      </Routes>,
      { runtime, initialEntries: ['/profile'] },
    );
    await actions[name].press(userEvent.setup());
    await waitFor(() => expect(sent).toHaveBeenCalledTimes(1));
    return async () => {
      release();
      await new Promise((resolve) => setTimeout(resolve, 200));
    };
  }

  const cases = names.flatMap((name) =>
    [
      { answered: 'done', answer: done },
      { answered: 'failed', answer: failed },
    ].flatMap((answer) => [
      { name, ...answer, state: 'left', path: '/map' },
      { name, ...answer, state: 'still open', path: '/profile' },
    ]),
  );

  it.each(cases)(
    'leaves the next account signed in, where it is, and says nothing: $name, $answered, card $state',
    async ({ name, answer, path }) => {
      const answerNow = await send(name, answer);
      await act(async () => {
        await runtime.authSession.logout();
        await runtime.authSession.signIn(async () => ({ accessToken: 'other-access-token', user: nextUser }) as never);
        await runtime.router.navigate(path);
      });
      // The next account's own data is not answered.
      server.use(http.get(`${API_BASE}/users/me`, () => delay('infinite')));
      expect(revokes).toBe(1);
      toldOtherTabs.mockClear();

      await answerNow();

      expect.soft(runtime.authStore.getState().user?.id).toBe(nextUser.id);
      expect.soft(runtime.authStore.getState().accessToken).toBe('other-access-token');
      expect.soft(runtime.router.state.location.pathname).toBe(path);
      expect.soft(toldOtherTabs).not.toHaveBeenCalled();
      // The first account's own sign-out, and none for the next one.
      expect.soft(revokes).toBe(1);
      expect.soft(localStorage.getItem('parkio.signOutPending')).toBeNull();
      expect.soft(toast.showSuccess).not.toHaveBeenCalled();
      expect.soft(toast.showError).not.toHaveBeenCalled();
      expect.soft(toast.showWarning).not.toHaveBeenCalled();
      if (path === '/profile') {
        // A card that stays can be used again, and says nothing of it either.
        expect.soft(screen.queryAllByRole('button').filter((button) => button.hasAttribute('disabled'))).toEqual([]);
        expect.soft(screen.queryByText(/password changed|password change failed/i)).toBeNull();
      }
    },
  );

  // Nobody else has signed in: what the user is told, and where the page goes, stay as they were.
  it.each(names)('ends the session of the account that is still signed in, here and in the other tabs: %s', async (name) => {
    const answerNow = await send(name, done);
    toldOtherTabs.mockClear();
    await answerNow();
    expect(runtime.authStore.getState().user).toBeNull();
    expect(runtime.authStore.getState().accessToken).toBeNull();
    expect(toldOtherTabs).toHaveBeenCalledTimes(1);
    expect(runtime.router.state.location.pathname).toBe('/login');
  });

  it.each<{ name: ActionName; answered: string; answer: () => Response; says: 'showSuccess' | 'showError' | 'showWarning'; message: string; path: string }>([
    { name: 'change the password', answered: 'done', answer: done, says: 'showSuccess', message: 'Password changed. Please sign in again.', path: '/login' },
    { name: 'change the password', answered: 'failed', answer: failed, says: 'showError', message: '', path: '/map' },
    { name: 'sign out of all devices', answered: 'done', answer: done, says: 'showSuccess', message: 'Signed out of all devices.', path: '/login' },
    {
      name: 'sign out of all devices',
      answered: 'failed',
      answer: failed,
      says: 'showWarning',
      message: 'Could not sign out your other devices, but this browser was signed out. Sign in and try again.',
      path: '/login',
    },
  ])('still tells it when the account has signed out and nobody else is in: $name, $answered', async ({ name, answer, says, message, path }) => {
    const answerNow = await send(name, answer);
    await act(async () => {
      await runtime.authSession.logout();
      await runtime.router.navigate('/map');
    });

    await answerNow();

    expect(toast[says]).toHaveBeenCalledExactlyOnceWith(message || expect.any(String));
    expect(runtime.router.state.location.pathname).toBe(path);
    expect(runtime.authStore.getState().user).toBeNull();
  });

  it.each<{ name: ActionName; says: 'showError' | 'showWarning'; path: string }>([
    { name: 'change the password', says: 'showError', path: '/profile' },
    { name: 'sign out of all devices', says: 'showWarning', path: '/login' },
  ])('still tells it when the server ends the session during the request: $name', async ({ name, says, path }) => {
    server.use(http.post(`${API_BASE}/auth/refresh-token`, refused));
    const answerNow = await send(name, refused);

    await answerNow();

    expect(toast[says]).toHaveBeenCalledTimes(1);
    expect(runtime.router.state.location.pathname).toBe(path);
    expect(runtime.authStore.getState().user).toBeNull();
  });
});
