import type { AuthResponse, AuthRoleName, User } from '@parkio/types';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { lazy, Suspense, type ComponentType } from 'react';
import { axe } from 'jest-axe';
import { http, HttpResponse } from 'msw';
import { describe, expect, it } from 'vitest';
import { I18nextProvider } from 'react-i18next';
import {
  Navigate,
  Outlet,
  RouterProvider,
  createMemoryRouter,
  type RouteObject,
} from 'react-router-dom';
import { App } from '@/App';
import { AppRuntimeProvider } from '@/app/AppRuntimeProvider';
import {
  createWebAppRuntime,
  type WebAppRuntime,
} from '@/app/runtime';
import i18n from '@/i18n';
import { DisposeTestRuntime } from '@/test/DisposeTestRuntime';
import { apiErrorBody, server } from '@/test/server';
import { createMemoryAppRouter } from './create-app-router';
import {
  AUTH_LIFECYCLE_DESTINATIONS,
  ROUTE_IDS,
  getRoutePath,
} from './route-manifest';
import { RoutePolicyBoundary } from './RoutePolicyBoundary';
import { AUTH_RETURN_QUERY_PARAM } from '@/auth/redirect';

const TEST_ROUTES: readonly RouteObject[] = [
  {
    id: ROUTE_IDS.ROOT,
    path: '/',
    element: <Outlet />,
    children: [
      {
        id: ROUTE_IDS.LOGIN,
        path: getRoutePath(ROUTE_IDS.LOGIN),
        element: <div>Login route</div>,
      },
      {
        id: ROUTE_IDS.PUBLIC_EXPLORE,
        path: getRoutePath(ROUTE_IDS.PUBLIC_EXPLORE),
        element: <div>Public explore route</div>,
      },
      {
        id: ROUTE_IDS.CHECK_EMAIL,
        path: getRoutePath(ROUTE_IDS.CHECK_EMAIL),
        element: <div>Check email route</div>,
      },
      {
        id: ROUTE_IDS.PRIVACY,
        path: getRoutePath(ROUTE_IDS.PRIVACY),
        element: <div>Privacy route</div>,
      },
      {
        id: ROUTE_IDS.PROTECTED_BOUNDARY,
        element: <RoutePolicyBoundary />,
        children: [
          {
            // As in the manifest: the app root sends a signed-in user on to the authenticated default.
            id: ROUTE_IDS.AUTHENTICATED_ENTRY,
            path: '/',
            element: (
              <Navigate
                to={getRoutePath(AUTH_LIFECYCLE_DESTINATIONS.authenticatedDefault)}
                replace
              />
            ),
          },
          {
            id: ROUTE_IDS.MAP,
            path: getRoutePath(ROUTE_IDS.MAP),
            element: <div>Map route</div>,
          },
          {
            id: ROUTE_IDS.PROFILE,
            path: getRoutePath(ROUTE_IDS.PROFILE),
            element: <h1>Profile route</h1>,
          },
          {
            id: ROUTE_IDS.PREPARING,
            path: getRoutePath(ROUTE_IDS.PREPARING),
            element: <div>Preparing route</div>,
          },
          {
            id: ROUTE_IDS.ADMIN_MODERATION,
            path: getRoutePath(ROUTE_IDS.ADMIN_MODERATION),
            element: <div>Moderation route</div>,
          },
          {
            id: ROUTE_IDS.ADMIN_ANALYTICS,
            path: getRoutePath(ROUTE_IDS.ADMIN_ANALYTICS),
            element: <div>Analytics route</div>,
          },
        ],
      },
    ],
  },
];

function userWithRoles(roles: AuthRoleName[]): User {
  return {
    id: '6f9619ff-8b86-4d01-b42d-00cf4fc964ff',
    email: 'route-policy@parkio.dev',
    status: 'ACTIVE',
    roles,
  };
}

function createPolicyRuntime(pathname: string): WebAppRuntime {
  return createWebAppRuntime({
    baseURL: 'http://api.test/api/v1',
    createRouter: () =>
      createMemoryRouter([...TEST_ROUTES], {
        initialEntries: [pathname],
      }),
  });
}

function renderRuntimeRouter(runtime: WebAppRuntime) {
  return render(
    <I18nextProvider i18n={i18n}>
      <AppRuntimeProvider runtime={runtime}>
        <DisposeTestRuntime runtime={runtime} />
        <RouterProvider router={runtime.router} useTransitions={false} />
      </AppRuntimeProvider>
    </I18nextProvider>,
  );
}

function settleAnonymous(runtime: WebAppRuntime) {
  runtime.authStore.getState().endBootstrap();
}

function authenticate(runtime: WebAppRuntime, roles: AuthRoleName[] = ['USER']) {
  runtime.authStore
    .getState()
    .setSession('route-policy-token', userWithRoles(roles));
}

describe('RoutePolicyBoundary lifecycle policy', () => {
  it('waits without redirecting while protected bootstrap is pending', () => {
    const runtime = createPolicyRuntime(getRoutePath(ROUTE_IDS.PROFILE));

    renderRuntimeRouter(runtime);

    expect(
      screen.getByRole('status', { name: 'Loading…' }),
    ).toBeInTheDocument();
    expect(runtime.router.state.location.pathname).toBe(
      getRoutePath(ROUTE_IDS.PROFILE),
    );
  });

  it('replaces anonymous protected access with login and preserves safe query state', async () => {
    const runtime = createPolicyRuntime(
      `${getRoutePath(ROUTE_IDS.ADMIN_ANALYTICS)}?tab=security#fragment`,
    );
    settleAnonymous(runtime);

    renderRuntimeRouter(runtime);

    await waitFor(() =>
      expect(runtime.router.state.location.pathname).toBe(
        getRoutePath(AUTH_LIFECYCLE_DESTINATIONS.anonymous),
      ),
    );
    expect(runtime.router.state.historyAction).toBe('REPLACE');
    const loginParams = new URLSearchParams(runtime.router.state.location.search);
    expect(loginParams.get(AUTH_RETURN_QUERY_PARAM)).toBe(
      `${getRoutePath(ROUTE_IDS.ADMIN_ANALYTICS)}?tab=security`,
    );
    expect(
      screen.queryByText('This area requires an admin role.'),
    ).not.toBeInTheDocument();
  });

  // WEBX-06: the router renders a page whatever the case of its letters and however they are
  // escaped, so the sign-in that it sends the visitor to returns to the address they asked for.
  it.each([
    '/Admin/Analytics?tab=security',
    '/admin/%61nalytics?tab=security',
    '/%41DMIN/%41nalytics?tab=security',
  ])('keeps %s as the return path when it sends an anonymous visitor to sign in', async (requested) => {
    const runtime = createPolicyRuntime(requested);
    settleAnonymous(runtime);

    renderRuntimeRouter(runtime);

    await waitFor(() =>
      expect(runtime.router.state.location.pathname).toBe(
        getRoutePath(AUTH_LIFECYCLE_DESTINATIONS.anonymous),
      ),
    );
    const loginParams = new URLSearchParams(runtime.router.state.location.search);
    expect(loginParams.get(AUTH_RETURN_QUERY_PARAM)).toBe(requested);
  });

  it('sends anonymous app-root visitors to public Explore instead of login', async () => {
    const runtime = createPolicyRuntime('/');
    settleAnonymous(runtime);

    renderRuntimeRouter(runtime);

    await waitFor(() =>
      expect(runtime.router.state.location.pathname).toBe(
        getRoutePath(ROUTE_IDS.PUBLIC_EXPLORE),
      ),
    );
    expect(runtime.router.state.historyAction).toBe('REPLACE');
    expect(screen.getByText('Public explore route')).toBeInTheDocument();
    expect(screen.queryByText('Login route')).not.toBeInTheDocument();
  });

  it('preserves smartReturn, municipal params, and unrelated params on anonymous map redirects', async () => {
    const runtime = createPolicyRuntime(
      '/map?smartReturn=1&communityLayer=0&municipalAvailability=available&foo=bar#gone',
    );
    settleAnonymous(runtime);

    renderRuntimeRouter(runtime);

    await waitFor(() =>
      expect(runtime.router.state.location.pathname).toBe(
        getRoutePath(AUTH_LIFECYCLE_DESTINATIONS.anonymous),
      ),
    );

    const loginParams = new URLSearchParams(runtime.router.state.location.search);
    expect(loginParams.get(AUTH_RETURN_QUERY_PARAM)).toBe(
      '/map?smartReturn=1&communityLayer=0&municipalAvailability=available&foo=bar',
    );
  });

  it('renders the account-not-active surface at the requested protected URL', () => {
    const runtime = createPolicyRuntime(
      getRoutePath(ROUTE_IDS.ADMIN_ANALYTICS),
    );
    authenticate(runtime);
    runtime.authStore
      .getState()
      .markAccountRestricted('ACCOUNT_NOT_ACTIVE');

    renderRuntimeRouter(runtime);

    expect(
      screen.getByRole('heading', {
        name: 'Your account is not active',
      }),
    ).toBeInTheDocument();
    expect(runtime.router.state.location.pathname).toBe(
      getRoutePath(ROUTE_IDS.ADMIN_ANALYTICS),
    );
    expect(
      screen.queryByText('This area requires an admin role.'),
    ).not.toBeInTheDocument();
  });

  it('replaces account-not-verified protected access with check-email', async () => {
    const runtime = createPolicyRuntime(
      getRoutePath(ROUTE_IDS.ADMIN_ANALYTICS),
    );
    authenticate(runtime);
    runtime.authStore
      .getState()
      .markAccountRestricted('ACCOUNT_NOT_VERIFIED');

    renderRuntimeRouter(runtime);

    await waitFor(() =>
      expect(runtime.router.state.location.pathname).toBe(
        getRoutePath(
          AUTH_LIFECYCLE_DESTINATIONS.accountNotVerified,
        ),
      ),
    );
    expect(runtime.router.state.historyAction).toBe('REPLACE');
    expect(screen.getByText('Check email route')).toBeInTheDocument();
  });

  it('replaces provisioning access to ordinary protected routes with preparing', async () => {
    const runtime = createPolicyRuntime(
      getRoutePath(ROUTE_IDS.ADMIN_ANALYTICS),
    );
    authenticate(runtime);
    runtime.authStore.getState().beginProvisioning();

    renderRuntimeRouter(runtime);

    await waitFor(() =>
      expect(runtime.router.state.location.pathname).toBe(
        getRoutePath(AUTH_LIFECYCLE_DESTINATIONS.provisioning),
      ),
    );
    expect(runtime.router.state.historyAction).toBe('REPLACE');
    expect(screen.getByText('Preparing route')).toBeInTheDocument();
  });

  it('renders preparing only for a provisioning identity', () => {
    const runtime = createPolicyRuntime(
      getRoutePath(ROUTE_IDS.PREPARING),
    );
    authenticate(runtime);
    runtime.authStore.getState().beginProvisioning();

    renderRuntimeRouter(runtime);

    expect(screen.getByText('Preparing route')).toBeInTheDocument();
  });

  it('replaces authenticated access to preparing with the default route', async () => {
    const runtime = createPolicyRuntime(
      getRoutePath(ROUTE_IDS.PREPARING),
    );
    authenticate(runtime);

    renderRuntimeRouter(runtime);

    await waitFor(() =>
      expect(runtime.router.state.location.pathname).toBe(
        getRoutePath(
          AUTH_LIFECYCLE_DESTINATIONS.authenticatedDefault,
        ),
      ),
    );
    expect(runtime.router.state.historyAction).toBe('REPLACE');
    expect(screen.getByText('Map route')).toBeInTheDocument();
  });

  it('renders authenticated protected routes after lifecycle policy settles', () => {
    const runtime = createPolicyRuntime(getRoutePath(ROUTE_IDS.PROFILE));
    authenticate(runtime);

    renderRuntimeRouter(runtime);

    expect(screen.getByText('Profile route')).toBeInTheDocument();
  });

  it('redirects only after WP-02 unauthorized teardown completes', async () => {
    const runtime = createPolicyRuntime(getRoutePath(ROUTE_IDS.PROFILE));
    authenticate(runtime);
    renderRuntimeRouter(runtime);

    expect(screen.getByText('Profile route')).toBeInTheDocument();

    act(() => runtime.authSession.handleSdkUnauthorized());

    await waitFor(() =>
      expect(runtime.router.state.location.pathname).toBe(
        getRoutePath(AUTH_LIFECYCLE_DESTINATIONS.anonymous),
      ),
    );
    expect(runtime.authStore.getState().lifecycle).toBe('anonymous');
    expect(runtime.router.state.historyAction).toBe('REPLACE');
  });
});

/**
 * #720: a transient failure of the cold-start restore (offline, timeout, 5xx, 429) leaves the
 * refresh cookie valid, so a protected route waits for the session with a retry instead of
 * sending the visitor to sign-in. Only a definite 401 does that.
 */
describe('RoutePolicyBoundary cold-start restore', () => {
  const REFRESH_URL = 'http://api.test/api/v1/auth/refresh-token';
  const WAITING = { name: 'Your session is waiting to open' };

  function refreshAnswers(status: number) {
    server.use(
      http.post(REFRESH_URL, () =>
        HttpResponse.json(apiErrorBody('REFRESH_FAILED', 'refresh failed'), { status }),
      ),
    );
  }

  async function restoreAtProfile() {
    const runtime = createPolicyRuntime(getRoutePath(ROUTE_IDS.PROFILE));
    renderRuntimeRouter(runtime);
    await act(() => runtime.authSession.bootstrap('protected'));
    return runtime;
  }

  it.each([503, 429])('waits with a retry instead of sign-in when the restore gets a %s', async (status) => {
    refreshAnswers(status);

    const runtime = await restoreAtProfile();

    expect(screen.getByRole('heading', WAITING)).toBeInTheDocument();
    expect(screen.queryByText('Login route')).not.toBeInTheDocument();
    expect(runtime.router.state.location.pathname).toBe(getRoutePath(ROUTE_IDS.PROFILE));
  });

  it('opens the requested route once a retry restores the session', async () => {
    refreshAnswers(503);
    await restoreAtProfile();
    const restored: AuthResponse = {
      accessToken: 'restored-token',
      tokenType: 'Bearer',
      accessTokenExpiresAt: '2026-11-30T12:00:00Z',
      refreshTokenExpiresAt: '2026-12-30T12:00:00Z',
      user: userWithRoles(['USER']),
    };
    server.use(http.post(REFRESH_URL, () => HttpResponse.json(restored)));

    fireEvent.click(screen.getByRole('button', { name: 'Try again' }));

    expect(await screen.findByText('Profile route')).toBeInTheDocument();
    expect(screen.queryByRole('heading', WAITING)).not.toBeInTheDocument();
  });

  // A 404 cannot be fixed by retrying: as before, the visitor signs in.
  function expectSignInReturningToProfile(runtime: WebAppRuntime) {
    expect(runtime.router.state.location.pathname).toBe(
      getRoutePath(AUTH_LIFECYCLE_DESTINATIONS.anonymous),
    );
    const loginParams = new URLSearchParams(runtime.router.state.location.search);
    expect(loginParams.get(AUTH_RETURN_QUERY_PARAM)).toBe(getRoutePath(ROUTE_IDS.PROFILE));
  }

  it.each([401, 404])('sends the visitor to sign-in when the restore gets a %s', async (status) => {
    refreshAnswers(status);

    const runtime = await restoreAtProfile();

    expect(await screen.findByText('Login route')).toBeInTheDocument();
    expect(screen.queryByRole('heading', WAITING)).not.toBeInTheDocument();
    expectSignInReturningToProfile(runtime);
  });

  it('keeps the requested route for after sign-in through a transient failure, then a 401', async () => {
    refreshAnswers(503);
    const runtime = await restoreAtProfile();
    expect(screen.getByRole('heading', WAITING)).toBeInTheDocument();
    refreshAnswers(401);

    fireEvent.click(screen.getByRole('button', { name: 'Try again' }));

    expect(await screen.findByText('Login route')).toBeInTheDocument();
    expectSignInReturningToProfile(runtime);
  });

  const EXPLORE_LINK = { name: 'Explore without an account' };

  function restoredSession(): AuthResponse {
    return {
      accessToken: 'restored-token',
      tokenType: 'Bearer',
      accessTokenExpiresAt: '2026-11-30T12:00:00Z',
      refreshTokenExpiresAt: '2026-12-30T12:00:00Z',
      user: userWithRoles(['USER']),
    };
  }

  async function expectMap(runtime: WebAppRuntime) {
    expect(await screen.findByText('Map route')).toBeInTheDocument();
    expect(runtime.router.state.location.pathname).toBe(getRoutePath(ROUTE_IDS.MAP));
  }

  // From the delta review of #727: `/` is the start URL of the installed app. A session that
  // comes back there must open the app, not leave a signed-in user on public Explore.
  describe('at the app root', () => {
    async function restoreAtAppRoot() {
      const runtime = createPolicyRuntime('/');
      renderRuntimeRouter(runtime);
      await act(() => runtime.authSession.bootstrap('protected'));
      return runtime;
    }

    it('waits there, and opens the map once a retry restores the session', async () => {
      refreshAnswers(503);
      const runtime = await restoreAtAppRoot();
      expect(screen.getByRole('heading', WAITING)).toBeInTheDocument();
      expect(runtime.router.state.location.pathname).toBe('/');
      server.use(http.post(REFRESH_URL, () => HttpResponse.json(restoredSession())));

      fireEvent.click(screen.getByRole('button', { name: 'Try again' }));

      await expectMap(runtime);
    });

    it('opens the map once a slow restore succeeds', async () => {
      let answer: () => void = () => undefined;
      const answered = new Promise<void>((resolve) => {
        answer = resolve;
      });
      server.use(
        http.post(REFRESH_URL, async () => {
          await answered;
          return HttpResponse.json(restoredSession());
        }),
      );
      const runtime = createPolicyRuntime('/');
      renderRuntimeRouter(runtime);
      let restoring: Promise<unknown> = Promise.resolve();
      act(() => {
        restoring = runtime.authSession.bootstrap('protected');
      });
      try {
        // What the auth session does after 5 s of a restore that has not finished.
        act(() => runtime.authStore.getState().markRestorePending());
        expect(screen.getByRole('heading', WAITING)).toBeInTheDocument();
      } finally {
        // The SDK's refresh is shared by the whole test file: never leave it pending.
        answer();
      }
      await act(() => restoring);

      await expectMap(runtime);
    });

    it('offers public Explore while the session waits', async () => {
      refreshAnswers(503);
      const runtime = await restoreAtAppRoot();

      fireEvent.click(screen.getByRole('link', EXPLORE_LINK));

      expect(await screen.findByText('Public explore route')).toBeInTheDocument();
      expect(runtime.router.state.location.pathname).toBe(getRoutePath(ROUTE_IDS.PUBLIC_EXPLORE));
    });

    // An anonymous visitor, or a session the server no longer has, gets public Explore as before.
    it('sends the visitor to public Explore after a definite 401', async () => {
      refreshAnswers(401);

      const runtime = await restoreAtAppRoot();

      expect(await screen.findByText('Public explore route')).toBeInTheDocument();
      expect(runtime.router.state.location.pathname).toBe(getRoutePath(ROUTE_IDS.PUBLIC_EXPLORE));
    });
  });

  it('offers public Explore only at the app root', async () => {
    refreshAnswers(503);
    await restoreAtProfile();

    expect(screen.getByRole('heading', WAITING)).toBeInTheDocument();
    expect(screen.queryByRole('link', EXPLORE_LINK)).not.toBeInTheDocument();
  });

  // From the delta review of #727: the waiting page held focus, so its content must get it next.
  it('moves focus to the restored page', async () => {
    refreshAnswers(503);
    await restoreAtProfile();
    server.use(http.post(REFRESH_URL, () => HttpResponse.json(restoredSession())));
    const retry = screen.getByRole('button', { name: 'Try again' });
    retry.focus();

    fireEvent.click(retry);

    const restored = await screen.findByRole('heading', { name: 'Profile route' });
    await waitFor(() => expect(restored).toHaveFocus());
  });

  // #740: the protected pages are lazy. After the restore, the first frame can find only the route's
  // Suspense fallback, and focus must still end on the page once its chunk arrives.
  it('moves focus to a lazy page whose chunk arrives after the restore', async () => {
    let deliver: (module: { default: ComponentType }) => void = () => undefined;
    const chunk = new Promise<{ default: ComponentType }>((resolve) => {
      deliver = resolve;
    });
    const LazyProfile = lazy(() => chunk);
    const runtime = createWebAppRuntime({
      baseURL: 'http://api.test/api/v1',
      createRouter: () =>
        createMemoryRouter(
          [
            {
              id: ROUTE_IDS.ROOT,
              path: '/',
              element: <Outlet />,
              children: [
                {
                  id: ROUTE_IDS.PROTECTED_BOUNDARY,
                  element: <RoutePolicyBoundary />,
                  children: [
                    {
                      id: ROUTE_IDS.PROFILE,
                      path: getRoutePath(ROUTE_IDS.PROFILE),
                      element: (
                        <Suspense fallback={<h1>Loading profile…</h1>}>
                          <LazyProfile />
                        </Suspense>
                      ),
                    },
                  ],
                },
              ],
            },
          ],
          { initialEntries: [getRoutePath(ROUTE_IDS.PROFILE)] },
        ),
    });
    renderRuntimeRouter(runtime);
    refreshAnswers(503);
    await act(() => runtime.authSession.bootstrap('protected'));
    server.use(http.post(REFRESH_URL, () => HttpResponse.json(restoredSession())));
    const retry = screen.getByRole('button', { name: 'Try again' });
    retry.focus();

    fireEvent.click(retry);
    await screen.findByRole('heading', { name: 'Loading profile…' });
    await act(() => new Promise<void>((resolve) => window.requestAnimationFrame(() => resolve())));
    await act(async () => {
      deliver({
        default: function LoadedProfile() {
          return <h1>Your profile</h1>;
        },
      });
      await chunk;
    });

    const page = await screen.findByRole('heading', { name: 'Your profile' });
    await waitFor(() => expect(page).toHaveFocus());
  });

  it('takes focus, announces a retry, and says when it fails', async () => {
    refreshAnswers(503);
    await restoreAtProfile();
    // The URL does not change, so no route change moves focus: the page takes it.
    await waitFor(() => expect(screen.getByRole('heading', WAITING)).toHaveFocus());
    const retry = screen.getByRole('button', { name: 'Try again' });
    retry.focus();

    fireEvent.click(retry);

    // The busy button keeps focus: it is aria-disabled, not disabled.
    const retrying = screen.getByRole('button', { name: 'Trying again…' });
    expect(retrying).toHaveAttribute('aria-disabled', 'true');
    expect(retrying).toHaveFocus();
    expect(screen.getByRole('status')).toHaveTextContent('Trying again…');
    await waitFor(() =>
      expect(screen.getByRole('status')).toHaveTextContent(
        'We still cannot reach the server. We will try again shortly.',
      ),
    );
    expect(screen.getByRole('button', { name: 'Try again' })).not.toHaveAttribute('aria-disabled');
  });

  it('has no axe violations', async () => {
    refreshAnswers(503);
    await restoreAtProfile();

    expect(await axe(document.body)).toHaveNoViolations();
  });

  it('lets the visitor sign out while the session waits', async () => {
    refreshAnswers(503);
    server.use(
      http.post('http://api.test/api/v1/auth/logout', () => new HttpResponse(null, { status: 204 })),
    );
    const runtime = await restoreAtProfile();

    fireEvent.click(screen.getByRole('button', { name: 'Sign out' }));

    expect(await screen.findByText('Login route')).toBeInTheDocument();
    expect(runtime.authStore.getState().lifecycle).toBe('anonymous');
  });
});

describe('RoutePolicyBoundary manifest-owned role policy', () => {
  it('denies ordinary users on privileged routes without changing session identity', () => {
    const runtime = createPolicyRuntime(
      getRoutePath(ROUTE_IDS.ADMIN_MODERATION),
    );
    authenticate(runtime);

    renderRuntimeRouter(runtime);

    expect(
      screen.getByText(
        'This area requires a moderator or admin role.',
      ),
    ).toBeInTheDocument();
    expect(runtime.authStore.getState().lifecycle).toBe('authenticated');
  });

  it('allows moderators on manifest-owned privileged routes', () => {
    const runtime = createPolicyRuntime(
      getRoutePath(ROUTE_IDS.ADMIN_MODERATION),
    );
    authenticate(runtime, ['MODERATOR']);

    renderRuntimeRouter(runtime);

    expect(screen.getByText('Moderation route')).toBeInTheDocument();
  });

  it('denies moderators on administrator routes without changing session identity', () => {
    const runtime = createPolicyRuntime(
      getRoutePath(ROUTE_IDS.ADMIN_ANALYTICS),
    );
    authenticate(runtime, ['MODERATOR']);

    renderRuntimeRouter(runtime);

    expect(
      screen.getByText('This area requires an admin role.'),
    ).toBeInTheDocument();
    expect(runtime.authStore.getState().lifecycle).toBe('authenticated');
  });

  // The denial replaces the application shell, so it has to offer the way out itself.
  it('offers a denied visitor the way back to the map', () => {
    const runtime = createPolicyRuntime(
      getRoutePath(ROUTE_IDS.ADMIN_ANALYTICS),
    );
    authenticate(runtime, ['MODERATOR']);

    renderRuntimeRouter(runtime);

    expect(screen.getByRole('link', { name: 'Go to map' })).toHaveAttribute(
      'href',
      getRoutePath(ROUTE_IDS.MAP),
    );
  });

  it('allows administrators on manifest-owned administrator routes', () => {
    const runtime = createPolicyRuntime(
      getRoutePath(ROUTE_IDS.ADMIN_ANALYTICS),
    );
    authenticate(runtime, ['ADMIN']);

    renderRuntimeRouter(runtime);

    expect(screen.getByText('Analytics route')).toBeInTheDocument();
  });
});

describe('public route availability', () => {
  it.each([
    'ACCOUNT_NOT_ACTIVE',
    'ACCOUNT_NOT_VERIFIED',
  ] as const)(
    'keeps public routes available for %s identities through App',
    (restriction) => {
      const runtime = createWebAppRuntime({
        baseURL: 'http://api.test/api/v1',
        createRouter: () =>
          createMemoryAppRouter({
            initialEntries: [getRoutePath(ROUTE_IDS.PRIVACY)],
          }),
      });
      authenticate(runtime);
      runtime.authStore
        .getState()
        .markAccountRestricted(restriction);

      render(
        <I18nextProvider i18n={i18n}>
          <App runtime={runtime} />
          <DisposeTestRuntime runtime={runtime} />
        </I18nextProvider>,
      );

      expect(
        screen.getByRole('heading', { name: 'Privacy Policy' }),
      ).toBeInTheDocument();
      expect(
        screen.queryByRole('heading', {
          name: 'Your account is not active',
        }),
      ).not.toBeInTheDocument();
    },
  );
});
