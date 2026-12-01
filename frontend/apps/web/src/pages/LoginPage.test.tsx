import { QueryClientProvider } from '@tanstack/react-query';
import { http, HttpResponse } from 'msw';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { I18nextProvider } from 'react-i18next';
import { Route, RouterProvider, Routes } from 'react-router-dom';
import { useLocation } from 'react-router-dom';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { AppRuntimeProvider } from '@/app/AppRuntimeProvider';
import { clearPendingProfile, setPendingProfile } from '@/auth/pendingProfile';
import { AUTH_RETURN_QUERY_PARAM } from '@/auth/redirect';
import i18n from '@/i18n';
import { useLocaleStore } from '@/i18n/localeStore';
import { DisposeTestRuntime } from '@/test/DisposeTestRuntime';
import { API_BASE, apiErrorBody, server } from '@/test/server';
import { createTestAppRuntimeWithAppRouter, renderWithProviders } from '@/test/utils';
import { AccountPreparingPage } from './AccountPreparingPage';
import { LoginPage } from './LoginPage';

// The real app router lazy-loads MapPage for /map, which pulls in maplibre (jsdom cannot render it).
vi.mock('@/pages/MapPage', () => ({
  MapPage: () => <div>Map page stub</div>,
}));

const authResponse = {
  accessToken: 'access-1',
  tokenType: 'Bearer',
  accessTokenExpiresAt: '2026-06-11T11:00:00Z',
  refreshTokenExpiresAt: '2026-07-11T10:00:00Z',
  user: {
    id: '6f9619ff-8b86-4d01-b42d-00cf4fc964ff',
    email: 'tester@parkio.dev',
    status: 'ACTIVE',
    roles: ['USER'],
  },
};

function ProfileRouteProbe() {
  const location = useLocation();
  return <div>{`Profile page stub ${location.pathname}${location.search}`}</div>;
}

function loginEntryWithReturn(value: string) {
  const params = new URLSearchParams();
  params.set(AUTH_RETURN_QUERY_PARAM, value);
  return `/login?${params.toString()}`;
}

function renderLogin() {
  return renderWithProviders(
    <Routes>
      <Route path="/login" element={<LoginPage />} />
      <Route path="/preparing" element={<AccountPreparingPage />} />
      <Route path="/map" element={<div>Map page stub</div>} />
        <Route path="/profile" element={<ProfileRouteProbe />} />
        <Route path="/spots/:spotId" element={<ProfileRouteProbe />} />
        <Route path="/facilities/:facilityId" element={<ProfileRouteProbe />} />
    </Routes>,
    { initialEntries: ['/login'] },
  );
}

async function fillAndSubmit(email: string, password: string) {
  const user = userEvent.setup();
  await user.type(screen.getByLabelText('Email'), email);
  await user.type(screen.getByLabelText('Password'), password);
  await user.click(screen.getByRole('button', { name: 'Sign in' }));
}

describe('LoginPage', () => {
  beforeEach(() => clearPendingProfile());

  it('renders in the language of a login link over a stored preference (CL-F21)', async () => {
    useLocaleStore.getState().setLocale('tr');
    renderWithProviders(
      <Routes>
        <Route path="/login" element={<LoginPage />} />
      </Routes>,
      { initialEntries: ['/login?lang=en'] },
    );

    expect(await screen.findByRole('heading', { name: 'Welcome back' })).toBeInTheDocument();
    expect(useLocaleStore.getState().locale).toBe('en');
    expect(document.documentElement.lang).toBe('en');
  });

  it('stores the session and redirects to /map on success', async () => {
    server.use(http.post(`${API_BASE}/auth/login`, () => HttpResponse.json(authResponse)));

    const { runtime } = renderLogin();
    await fillAndSubmit('tester@parkio.dev', 'password-1');

    expect(await screen.findByText('Map page stub')).toBeInTheDocument();
    const state = runtime.authStore.getState();
    expect(state.isAuthenticated).toBe(true);
    expect(state.user?.email).toBe('tester@parkio.dev');
    expect(state.accessToken).toBe('access-1');
    expect(localStorage.getItem('parkio.accessToken')).toBeNull();
    expect(localStorage.getItem('parkio.refreshToken')).toBeNull();
  });

  // #750: the sign-in takes its turn with this browser's session refreshes and sign-out revokes, so
  // a stalled one makes it wait. The form says so instead of hanging silently.
  it('says when the sign-in waits for another session request in this browser', async () => {
    server.use(http.post(`${API_BASE}/auth/login`, () => HttpResponse.json(authResponse)));
    let release: () => void = () => undefined;
    const otherRequestDone = new Promise<void>((resolve) => {
      release = resolve;
    });
    let busy = true;
    const request = vi.fn(
      async (
        _name: string,
        optionsOrCallback: LockOptions | ((lock: Lock | null) => unknown),
        maybeCallback?: (lock: Lock | null) => unknown,
      ) => {
        const options = typeof optionsOrCallback === 'function' ? {} : optionsOrCallback;
        const callback = (typeof optionsOrCallback === 'function' ? optionsOrCallback : maybeCallback)!;
        if (options.ifAvailable && busy) {
          return callback(null);
        }
        await otherRequestDone;
        busy = false;
        return callback({ name: 'parkio.auth.restore', mode: 'exclusive' } as Lock);
      },
    );
    Object.defineProperty(navigator, 'locks', { value: { request }, configurable: true });

    try {
      const { runtime } = renderLogin();
      expect(screen.getByRole('status')).toBeEmptyDOMElement();
      await fillAndSubmit('tester@parkio.dev', 'password-1');

      await waitFor(() =>
        expect(screen.getByRole('status')).toHaveTextContent(
          'Waiting for another session request in this browser to finish. Your sign-in will complete right after.',
        ),
      );
      expect(runtime.authStore.getState().isAuthenticated).toBe(false);
      release();

      expect(await screen.findByText('Map page stub')).toBeInTheDocument();
      expect(runtime.authStore.getState().accessToken).toBe('access-1');
    } finally {
      release();
      delete (navigator as { locks?: LockManager }).locks;
    }
  });

  it('returns to a recognized internal route and preserves safe query state after login', async () => {
    server.use(http.post(`${API_BASE}/auth/login`, () => HttpResponse.json(authResponse)));
    renderWithProviders(
      <Routes>
        <Route path="/login" element={<LoginPage />} />
        <Route path="/profile" element={<ProfileRouteProbe />} />
        <Route path="/map" element={<div>Map page stub</div>} />
      </Routes>,
      {
        initialEntries: [loginEntryWithReturn('/profile?tab=security')],
      },
    );

    await fillAndSubmit('tester@parkio.dev', 'password-1');

    expect(
      await screen.findByText('Profile page stub /profile?tab=security'),
    ).toBeInTheDocument();
  });

  it('strips fragments from the login return target before restoring navigation', async () => {
    server.use(http.post(`${API_BASE}/auth/login`, () => HttpResponse.json(authResponse)));
    renderWithProviders(
      <Routes>
        <Route path="/login" element={<LoginPage />} />
        <Route path="/profile" element={<ProfileRouteProbe />} />
      </Routes>,
      {
        initialEntries: [loginEntryWithReturn('/profile?tab=security#danger')],
      },
    );

    await fillAndSubmit('tester@parkio.dev', 'password-1');

    expect(
      await screen.findByText('Profile page stub /profile?tab=security'),
    ).toBeInTheDocument();
  });

  it('falls back to /map for an external post-login redirect', async () => {
    server.use(http.post(`${API_BASE}/auth/login`, () => HttpResponse.json(authResponse)));
    renderWithProviders(
      <Routes>
        <Route path="/login" element={<LoginPage />} />
        <Route path="/map" element={<div>Map page stub</div>} />
      </Routes>,
      {
        initialEntries: [loginEntryWithReturn('//evil.example/steal')],
      },
    );

    await fillAndSubmit('tester@parkio.dev', 'password-1');

    expect(await screen.findByText('Map page stub')).toBeInTheDocument();
  });

  it('falls back to /map for an unknown post-login redirect target', async () => {
    server.use(http.post(`${API_BASE}/auth/login`, () => HttpResponse.json(authResponse)));
    renderWithProviders(
      <Routes>
        <Route path="/login" element={<LoginPage />} />
        <Route path="/map" element={<div>Map page stub</div>} />
      </Routes>,
      {
        initialEntries: [loginEntryWithReturn('/unknown')],
      },
    );

    await fillAndSubmit('tester@parkio.dev', 'password-1');

    expect(await screen.findByText('Map page stub')).toBeInTheDocument();
  });

  it('uses legacy route state only as a fallback when no login return query exists', async () => {
    server.use(http.post(`${API_BASE}/auth/login`, () => HttpResponse.json(authResponse)));
    renderWithProviders(
      <Routes>
        <Route path="/login" element={<LoginPage />} />
        <Route path="/profile" element={<ProfileRouteProbe />} />
      </Routes>,
      {
        initialEntries: [
          {
            pathname: '/login',
            state: {
              from: {
                pathname: '/profile',
                search: '?tab=legacy',
              },
            },
          },
        ],
      },
    );

    await fillAndSubmit('tester@parkio.dev', 'password-1');

    expect(
      await screen.findByText('Profile page stub /profile?tab=legacy'),
    ).toBeInTheDocument();
  });

  it('does not render a no-op remember-me control', () => {
    renderLogin();

    expect(screen.queryByRole('checkbox', { name: /remember me/i })).not.toBeInTheDocument();
    expect(screen.getByText('Your session stays signed in securely in this browser.')).toBeInTheDocument();
  });

  it('uses neutral auth-layout copy without unsupported social proof', () => {
    renderLogin();

    expect(screen.getByText('Built to make everyday parking decisions clearer.')).toBeInTheDocument();
    expect(screen.queryByText(/Trusted by drivers across the city/i)).not.toBeInTheDocument();
    expect(screen.queryByLabelText(/five star/i)).not.toBeInTheDocument();
  });

  it('removes the registration CTA when registration is closed', async () => {
    server.use(
      http.get(`${API_BASE}/auth/registration-mode`, () => HttpResponse.json({ mode: 'CLOSED' })),
    );
    renderLogin();

    await waitFor(() => expect(screen.queryByRole('link', { name: 'Register' })).not.toBeInTheDocument());
  });

  it('always exposes an Explore-without-account escape hatch', async () => {
    renderWithProviders(
      <Routes>
        <Route path="/login" element={<LoginPage />} />
        <Route path="/explore" element={<div>Public explore page stub</div>} />
      </Routes>,
      { initialEntries: ['/login'] },
    );

    const exploreLink = await screen.findByRole('link', {
      name: 'Explore without an account',
    });
    expect(exploreLink).toHaveAttribute('href', '/explore');
  });

  it('shows a friendly error with traceId on invalid credentials', async () => {
    server.use(
      http.post(`${API_BASE}/auth/login`, () =>
        HttpResponse.json(apiErrorBody('INVALID_CREDENTIALS', 'Bad credentials', 'trace-login-1'), {
          status: 401,
        }),
      ),
    );

    const { runtime } = renderLogin();
    await fillAndSubmit('tester@parkio.dev', 'wrong-password');

    expect(await screen.findByText('Invalid email or password.')).toBeInTheDocument();
    expect(screen.getByText('Trace: trace-login-1')).toBeInTheDocument();
    expect(runtime.authStore.getState().isAuthenticated).toBe(false);
  });

  it('shows a friendly message when the account is not verified', async () => {
    server.use(
      http.post(`${API_BASE}/auth/login`, () =>
        HttpResponse.json(
          apiErrorBody('ACCOUNT_NOT_VERIFIED', 'Please verify your email before signing in.', 'trace-verify-1'),
          { status: 403 },
        ),
      ),
    );

    const { runtime } = renderLogin();
    await fillAndSubmit('tester@parkio.dev', 'password-1');

    expect(await screen.findByText('Please verify your email before signing in.')).toBeInTheDocument();
    expect(screen.getByText('Trace: trace-verify-1')).toBeInTheDocument();
    expect(runtime.authStore.getState().isAuthenticated).toBe(false);
  });

  // #670: auth-service refuses a suspended account's login with 403 USER_NOT_ACTIVE. The user lands
  // on the app's suspended page, as at token refresh and mid-session, never on the raw English message.
  it('shows the suspended page when the account is not active (USER_NOT_ACTIVE)', async () => {
    server.use(
      http.post(`${API_BASE}/auth/login`, () =>
        HttpResponse.json(apiErrorBody('USER_NOT_ACTIVE', 'Account is not active.', 'trace-inactive-1'), {
          status: 403,
        }),
      ),
    );
    const runtime = createTestAppRuntimeWithAppRouter(undefined, ['/login']);
    render(
      <I18nextProvider i18n={i18n}>
        <AppRuntimeProvider runtime={runtime}>
          <DisposeTestRuntime runtime={runtime} />
          <QueryClientProvider client={runtime.queryClient}>
            <RouterProvider router={runtime.router} />
          </QueryClientProvider>
        </AppRuntimeProvider>
      </I18nextProvider>,
    );

    // The app router focuses the page heading after each route render (RouteAccessibility); typing
    // before that would lose keystrokes to the heading.
    await waitFor(() => expect(screen.getByRole('heading', { name: 'Welcome back' })).toHaveFocus());
    await fillAndSubmit('tester@parkio.dev', 'password-1');

    expect(
      await screen.findByRole('heading', { name: 'Your account is not active' }),
    ).toBeInTheDocument();
    expect(screen.queryByText('Account is not active.')).not.toBeInTheDocument();
    expect(runtime.authStore.getState().restriction).toBe('ACCOUNT_NOT_ACTIVE');
    expect(runtime.authStore.getState().isAuthenticated).toBe(false);
  });

  it('resumes and completes profile provisioning for the route policy boundary', async () => {
    setPendingProfile(
      { displayName: 'New Driver', phoneNumber: '5551234567' },
      authResponse.user.id,
    );
    server.use(
      http.post(`${API_BASE}/auth/login`, () => HttpResponse.json(authResponse)),
      http.get(`${API_BASE}/auth/me`, () => HttpResponse.json(authResponse.user)),
      http.patch(`${API_BASE}/users/me`, () => HttpResponse.json({})),
    );

    const { runtime } = renderLogin();
    await fillAndSubmit('tester@parkio.dev', 'password-1');

    await waitFor(() =>
      expect(runtime.authStore.getState().lifecycle).toBe('authenticated'),
    );
    expect(runtime.authStore.getState().isAuthenticated).toBe(true);
  });
});
