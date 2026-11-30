import type { AppNotification, Profile } from '@parkio/types';
import { QueryClientProvider } from '@tanstack/react-query';
import { act, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';
import type { ReactNode } from 'react';
import { Route, Routes } from 'react-router-dom';
import { afterEach, describe, expect, it } from 'vitest';
import { AppRuntimeProvider } from '@/app/AppRuntimeProvider';
import { AppShell } from '@/components/shell/AppShell';
import i18n from '@/i18n';
import { LocaleBootstrap } from '@/i18n/LocaleBootstrap';
import { LoginPage } from '@/pages/LoginPage';
import { API_BASE, server } from '@/test/server';
import { createTestAppRuntime, createTestQueryClient, renderWithProviders } from '@/test/utils';
import { meKeys } from './keys';
import { SessionQueryCacheSync } from './SessionQueryCacheSync';

function createUser(id: string, email: string) {
  return {
    id,
    email,
    roles: ['USER'] as const,
    status: 'ACTIVE' as const,
    emailVerified: true,
  };
}

describe('SessionQueryCacheSync', () => {
  let dispose: (() => void) | undefined;

  afterEach(() => {
    dispose?.();
    dispose = undefined;
  });

  it('clears sensitive cache on logout and isolates sequential users', async () => {
    const queryClient = createTestQueryClient();
    const runtime = createTestAppRuntime(queryClient);
    dispose = () => runtime.dispose();

    const wrapper = ({ children }: { children: ReactNode }) => (
      <AppRuntimeProvider runtime={runtime}>
        <QueryClientProvider client={queryClient}>
          <SessionQueryCacheSync />
          {children}
        </QueryClientProvider>
      </AppRuntimeProvider>
    );

    render(<div>mount</div>, { wrapper });

    const profileA: Profile = {
      id: 'profile-a',
      authUserId: 'user-a',
      email: 'alice@parkio.dev',
      displayName: 'Alice',
      phoneNumber: null,
      city: null,
      status: 'ACTIVE',
      createdAt: '2026-01-01T00:00:00.000Z',
    };

    act(() => {
      runtime.authStore.getState().setSession('token-a', createUser('user-a', 'alice@parkio.dev'));
      queryClient.setQueryData(meKeys.profile(), profileA);
    });
    expect(queryClient.getQueryData(meKeys.profile())).toEqual(profileA);

    act(() => {
      runtime.authStore.getState().clearSession();
    });
    await waitFor(() => {
      expect(queryClient.getQueryData(meKeys.profile())).toBeUndefined();
    });

    const profileB: Profile = {
      ...profileA,
      id: 'profile-b',
      authUserId: 'user-b',
      email: 'bob@parkio.dev',
      displayName: 'Bob',
    };

    act(() => {
      runtime.authStore.getState().setSession('token-b', createUser('user-b', 'bob@parkio.dev'));
      queryClient.setQueryData(meKeys.profile(), profileB);
    });
    expect(queryClient.getQueryData(meKeys.profile())).toEqual(profileB);

    act(() => {
      runtime.authStore.getState().clearSession();
      runtime.authStore.getState().setSession('token-a', createUser('user-a', 'alice@parkio.dev'));
    });
    await waitFor(() => {
      expect(queryClient.getQueryData(meKeys.profile())).toBeUndefined();
    });
  });

  it('cancels in-flight authenticated work so late results cannot repopulate after logout', async () => {
    const queryClient = createTestQueryClient();
    const runtime = createTestAppRuntime(queryClient);
    dispose = () => runtime.dispose();

    const wrapper = ({ children }: { children: ReactNode }) => (
      <AppRuntimeProvider runtime={runtime}>
        <QueryClientProvider client={queryClient}>
          <SessionQueryCacheSync />
          {children}
        </QueryClientProvider>
      </AppRuntimeProvider>
    );

    render(<div>mount</div>, { wrapper });

    act(() => {
      runtime.authStore.getState().setSession('token-a', createUser('user-a', 'alice@parkio.dev'));
    });

    let resolveFetch: (value: Profile) => void = () => undefined;
    const pending = new Promise<Profile>((resolve) => {
      resolveFetch = resolve;
    });

    const fetchPromise = queryClient
      .fetchQuery({
        queryKey: meKeys.profile(),
        queryFn: () => pending,
      })
      .then(
        () => 'resolved' as const,
        (error: unknown) => error,
      );

    act(() => {
      runtime.authStore.getState().clearSession();
    });

    await waitFor(() => {
      expect(queryClient.getQueryData(meKeys.profile())).toBeUndefined();
    });

    resolveFetch({
      id: 'late',
      authUserId: 'user-a',
      email: 'alice@parkio.dev',
      displayName: 'Late',
      phoneNumber: null,
      city: null,
      status: 'ACTIVE',
      createdAt: '2026-01-01T00:00:00.000Z',
    });

    const outcome = await fetchPromise;
    expect(outcome).not.toBe('resolved');
    expect(queryClient.getQueryData(meKeys.profile())).toBeUndefined();
  });
});

function notification(id: string, status: AppNotification['status']): AppNotification {
  return {
    id,
    type: 'SYSTEM',
    channel: 'IN_APP',
    title: `Notification ${id}`,
    body: 'Body',
    metadata: {},
    status,
    createdAt: '2026-11-30T09:00:00Z',
    readAt: status === 'READ' ? '2026-11-30T09:30:00Z' : null,
  };
}

/**
 * #673: the identity change at sign-in used to cancel and remove, a microtask later, the user
 * queries the new session had just started, so the nav badge and the locale preference never
 * loaded until a reload.
 */
describe('sign-in', () => {
  it('loads the unread badge count and the locale preference without a reload', async () => {
    const runtime = createTestAppRuntime();
    const served = { notifications: 0, preferences: 0 };
    server.use(
      http.post(`${API_BASE}/auth/login`, () =>
        HttpResponse.json({
          accessToken: 'access-after-sign-in',
          tokenType: 'Bearer',
          accessTokenExpiresAt: '2026-11-30T11:00:00Z',
          refreshTokenExpiresAt: '2026-12-30T10:00:00Z',
          user: {
            id: '6f9619ff-8b86-4d01-b42d-00cf4fc964ff',
            email: 'tester@parkio.dev',
            status: 'ACTIVE',
            roles: ['USER'],
          },
        }),
      ),
      http.get(`${API_BASE}/notifications/me`, () => {
        served.notifications += 1;
        return HttpResponse.json([
          notification('n1', 'SENT'),
          notification('n2', 'SENT'),
          notification('n3', 'READ'),
        ]);
      }),
      http.get(`${API_BASE}/users/me/preferences`, () => {
        served.preferences += 1;
        return HttpResponse.json({
          preferredRadiusMeters: 1000,
          notificationsEnabled: true,
          preferredLocale: 'tr',
        });
      }),
    );
    renderWithProviders(
      <>
        <SessionQueryCacheSync />
        <LocaleBootstrap />
        <Routes>
          <Route path="/login" element={<LoginPage />} />
          <Route element={<AppShell />}>
            <Route path="/map" element={<div>Map page stub</div>} />
          </Route>
        </Routes>
      </>,
      { runtime, initialEntries: ['/login'] },
    );

    const user = userEvent.setup();
    await user.type(await screen.findByLabelText('Email'), 'tester@parkio.dev');
    await user.type(screen.getByLabelText('Password'), 'Correct-horse-1');
    await user.click(screen.getByRole('button', { name: 'Sign in' }));
    expect(await screen.findByText('Map page stub')).toBeInTheDocument();

    // Two unread of three: the desktop nav's badge.
    const header = document.querySelector('header');
    expect(header).not.toBeNull();
    expect(await within(header as HTMLElement).findByText('2')).toBeInTheDocument();
    // The server-side locale preference was read and applied.
    await waitFor(() => expect(i18n.language).toBe('tr'));
    expect(served).toEqual({ notifications: 1, preferences: 1 });
    runtime.dispose();
  });
});
