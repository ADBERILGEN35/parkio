import type { AuthResponse } from '@parkio/types';
import { QueryClientProvider } from '@tanstack/react-query';
import { http, HttpResponse } from 'msw';
import { act, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { I18nextProvider } from 'react-i18next';
import { Route, RouterProvider, Routes } from 'react-router-dom';
import { useLocation } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AppRuntimeProvider } from '@/app/AppRuntimeProvider';
import { clearPendingProfile, setPendingProfile } from '@/auth/pendingProfile';
import { AUTH_RETURN_QUERY_PARAM } from '@/auth/redirect';
import i18n from '@/i18n';
import { useLocaleStore } from '@/i18n/localeStore';
import { DisposeTestRuntime } from '@/test/DisposeTestRuntime';
import { API_BASE, apiErrorBody, server } from '@/test/server';
import {
  createTestAppRuntime,
  createTestAppRuntimeWithAppRouter,
  renderWithProviders,
} from '@/test/utils';
import { AccountPreparingPage } from './AccountPreparingPage';
import { CheckEmailPage } from './CheckEmailPage';
import { LoginPage } from './LoginPage';

// The real app router lazy-loads MapPage for /map, which pulls in maplibre (jsdom cannot render it).
vi.mock('@/pages/MapPage', () => ({
  MapPage: () => <div>Map page stub</div>,
}));

const trackProductEvent = vi.hoisted(() => vi.fn());
vi.mock('@/services/productAnalytics', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/services/productAnalytics')>()),
  trackProductEvent,
}));

const authResponse: AuthResponse = {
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
      <Route path="/explore" element={<div>Explore page stub</div>} />
        <Route path="/profile" element={<ProfileRouteProbe />} />
        <Route path="/spots/:spotId" element={<ProfileRouteProbe />} />
        <Route path="/facilities/:facilityId" element={<ProfileRouteProbe />} />
    </Routes>,
    { initialEntries: ['/login'] },
  );
}

/**
 * Another request of this browser holds the session lock until `release()`, as a stalled refresh
 * would. A sign-in that asks for the lock hears that it is busy and waits; it leaves the queue when
 * its signal aborts first, as in the browser.
 */
function holdSessionLock() {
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
      const { signal } = options;
      await new Promise<void>((resolve, reject) => {
        if (signal?.aborted) {
          reject(signal.reason);
          return;
        }
        signal?.addEventListener('abort', () => reject(signal.reason), { once: true });
        void otherRequestDone.then(resolve);
      });
      busy = false;
      return callback({ name: 'parkio.auth.restore', mode: 'exclusive' } as Lock);
    },
  );
  Object.defineProperty(navigator, 'locks', { value: { request }, configurable: true });
  return { release, request };
}

/** A login the server answers only when the test says so. */
function holdLogin() {
  let answer: () => void = () => undefined;
  const answered = new Promise<void>((resolve) => {
    answer = resolve;
  });
  const handled = { count: 0 };
  server.use(
    http.post(`${API_BASE}/auth/login`, async () => {
      handled.count += 1;
      await answered;
      return HttpResponse.json(authResponse);
    }),
  );
  return { answer, handled };
}

const WAITING_TEXT =
  'Waiting for another session request in this browser to finish. Your sign-in will complete right after.';

async function fillAndSubmit(email: string, password: string) {
  const user = userEvent.setup();
  await user.type(screen.getByLabelText('Email'), email);
  await user.type(screen.getByLabelText('Password'), password);
  await user.click(screen.getByRole('button', { name: 'Sign in' }));
}

describe('LoginPage', () => {
  beforeEach(() => {
    clearPendingProfile();
    trackProductEvent.mockClear();
  });
  afterEach(() => {
    delete (navigator as { locks?: LockManager }).locks;
  });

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
    const lock = holdSessionLock();

    try {
      const { runtime } = renderLogin();
      expect(screen.getByRole('status')).toBeEmptyDOMElement();
      await fillAndSubmit('tester@parkio.dev', 'password-1');

      await waitFor(() => expect(screen.getByRole('status')).toHaveTextContent(WAITING_TEXT));
      expect(runtime.authStore.getState().isAuthenticated).toBe(false);
      lock.release();

      expect(await screen.findByText('Map page stub')).toBeInTheDocument();
      expect(runtime.authStore.getState().accessToken).toBe('access-1');
    } finally {
      lock.release();
    }
  });

  // #768: the wait is over when the sign-in's turn comes; the login itself is under way then.
  it('clears the waiting text when the sign-in gets its turn', async () => {
    const login = holdLogin();
    const lock = holdSessionLock();

    try {
      renderLogin();
      await fillAndSubmit('tester@parkio.dev', 'password-1');
      await waitFor(() => expect(screen.getByRole('status')).toHaveTextContent(WAITING_TEXT));

      lock.release();
      await waitFor(() => expect(login.handled.count).toBe(1));
      await waitFor(() => expect(screen.getByRole('status')).toBeEmptyDOMElement());
      expect(screen.queryByText('Map page stub')).not.toBeInTheDocument();

      login.answer();
      expect(await screen.findByText('Map page stub')).toBeInTheDocument();
    } finally {
      lock.release();
      login.answer();
    }
  });

  // #768: leaving the login page cancels a sign-in that still waits for its turn.
  it('sends no login when the visitor leaves while the sign-in waits for its turn', async () => {
    let loginsSent = 0;
    server.use(
      http.post(`${API_BASE}/auth/login`, () => {
        loginsSent += 1;
        return HttpResponse.json(authResponse);
      }),
    );
    const lock = holdSessionLock();

    try {
      const { runtime } = renderLogin();
      await fillAndSubmit('tester@parkio.dev', 'password-1');
      await waitFor(() => expect(screen.getByRole('status')).toHaveTextContent(WAITING_TEXT));

      await userEvent.setup().click(screen.getByRole('link', { name: 'Explore without an account' }));
      expect(await screen.findByText('Explore page stub')).toBeInTheDocument();
      lock.release();

      // The sign-in's request for the lock was withdrawn when the page went.
      await expect(lock.request.mock.results.at(-1)?.value).rejects.toMatchObject({ name: 'AbortError' });
      expect(loginsSent).toBe(0);
      expect(runtime.authStore.getState().isAuthenticated).toBe(false);
      expect(screen.getByText('Explore page stub')).toBeInTheDocument();
      // The attempt ends as cancelled, not as a failed login (#778).
      await waitFor(() => expect(trackProductEvent).toHaveBeenCalledWith('auth_login_cancelled'));
      expect(trackProductEvent.mock.calls.map(([name]) => name)).not.toContain('auth_login_failed');
    } finally {
      lock.release();
    }
  });

  // #768: a login that has gone out may already have set the new cookie, so it finishes and its
  // session is adopted. But the page is gone, so it moves the visitor nowhere.
  it('finishes a sign-in whose login went out, without moving a visitor who left the page', async () => {
    const login = holdLogin();

    try {
      const { runtime } = renderLogin();
      await fillAndSubmit('tester@parkio.dev', 'password-1');
      await waitFor(() => expect(login.handled.count).toBe(1));

      await userEvent.setup().click(screen.getByRole('link', { name: 'Explore without an account' }));
      expect(await screen.findByText('Explore page stub')).toBeInTheDocument();
      login.answer();

      await waitFor(() => expect(runtime.authStore.getState().accessToken).toBe('access-1'));
      // Whatever the page would do next runs in microtasks after the sign-in; let it, then render.
      await act(async () => {
        await new Promise((resolve) => setTimeout(resolve, 0));
      });
      expect(screen.getByText('Explore page stub')).toBeInTheDocument();
      expect(screen.queryByText('Map page stub')).not.toBeInTheDocument();
    } finally {
      login.answer();
    }
  });

  // #778: the session such a late sign-in adopts is the visitor's now. Its pending profile starts
  // provisioning, which their next protected page shows, and the success is recorded.
  it('begins provisioning and records the success for a sign-in that finishes after the visitor left', async () => {
    setPendingProfile({ displayName: 'Tester' }, authResponse.user.id);
    const login = holdLogin();

    try {
      const { runtime } = renderLogin();
      await fillAndSubmit('tester@parkio.dev', 'password-1');
      await waitFor(() => expect(login.handled.count).toBe(1));
      await userEvent.setup().click(screen.getByRole('link', { name: 'Explore without an account' }));
      expect(await screen.findByText('Explore page stub')).toBeInTheDocument();

      login.answer();

      await waitFor(() => expect(runtime.authStore.getState().provisioning).toBe(true));
      expect(trackProductEvent).toHaveBeenCalledWith('auth_login_api_succeeded');
      expect(screen.getByText('Explore page stub')).toBeInTheDocument();
    } finally {
      login.answer();
    }
  });

  // #778: a tab that signed out because another account signed in on this browser says so.
  it.each([
    ['says so after another account signed in on this browser', true],
    ['says nothing after an ordinary sign-out', false],
  ])('%s', (_label, forAnotherAccount) => {
    const runtime = createTestAppRuntime(undefined, ['/login']);
    runtime.authStore.getState().setSession('access-1', authResponse.user);
    runtime.authStore.getState().clearSession({ forAnotherAccount });

    renderWithProviders(
      <Routes>
        <Route path="/login" element={<LoginPage />} />
      </Routes>,
      { runtime, initialEntries: ['/login'] },
    );

    const notice = screen.queryByText(
      'Another account signed in on this browser, so this tab was signed out. Sign in again to continue.',
    );
    if (forAnotherAccount) {
      expect(notice).toHaveAttribute('role', 'status');
    } else {
      expect(notice).not.toBeInTheDocument();
    }
  });

  it.each([
    ['explains a session that was ended elsewhere', true],
    ['says nothing about it after an ordinary sign-out', false],
  ])('%s', (_label, endedElsewhere) => {
    const runtime = createTestAppRuntime(undefined, ['/login']);
    runtime.authStore.getState().setSession('access-1', authResponse.user);
    runtime.authStore.getState().clearSession({ endedElsewhere });

    renderWithProviders(
      <Routes>
        <Route path="/login" element={<LoginPage />} />
      </Routes>,
      { runtime, initialEntries: ['/login'] },
    );

    const notice = screen.queryByText(/^Your session has ended/);
    if (endedElsewhere) {
      expect(notice).toHaveAttribute('role', 'status');
    } else {
      expect(notice).not.toBeInTheDocument();
    }
  });

  it('explains a session ended elsewhere once, not on every later visit to the sign-in page', () => {
    const runtime = createTestAppRuntime(undefined, ['/login']);
    runtime.authStore.getState().setSession('access-1', authResponse.user);
    runtime.authStore.getState().clearSession({ endedElsewhere: true });
    const signInPage = (
      <Routes>
        <Route path="/login" element={<LoginPage />} />
      </Routes>
    );

    const firstVisit = renderWithProviders(signInPage, { runtime, initialEntries: ['/login'] });
    expect(screen.getByText(/^Your session has ended/)).toBeInTheDocument();
    firstVisit.unmount();

    renderWithProviders(signInPage, { runtime, initialEntries: ['/login'] });
    expect(screen.queryByText(/^Your session has ended/)).not.toBeInTheDocument();
  });

  // E2E-WA-12: the visitor can check what they typed.
  it('shows the password typed on request, and keeps the field a sign-in password', async () => {
    renderLogin();
    const user = userEvent.setup();
    const field = await screen.findByLabelText('Password');
    await user.type(field, 'typed-secret-1');

    await user.click(screen.getByRole('button', { name: 'Show (Password)' }));

    expect(field).toHaveAttribute('type', 'text');
    expect(field).toHaveValue('typed-secret-1');
    expect(field).toHaveAttribute('autocomplete', 'current-password');
    await user.click(screen.getByRole('button', { name: 'Hide (Password)' }));
    expect(field).toHaveAttribute('type', 'password');
  });

  // D-P15 (WAUTH-09): the server refused to renew the session, and the tab signed out.
  it('says once that the session could not be renewed', () => {
    const runtime = createTestAppRuntime(undefined, ['/login']);
    runtime.authStore.getState().setSession('access-1', authResponse.user);
    runtime.authStore.getState().clearSession({ renewalRefused: true });
    const signInPage = (
      <Routes>
        <Route path="/login" element={<LoginPage />} />
      </Routes>
    );

    const firstVisit = renderWithProviders(signInPage, { runtime, initialEntries: ['/login'] });
    expect(screen.getByText('Your session could not be renewed. Please sign in again.')).toHaveAttribute(
      'role',
      'status',
    );
    expect(screen.queryByText(/^Your session has ended/)).not.toBeInTheDocument();
    firstVisit.unmount();

    renderWithProviders(signInPage, { runtime, initialEntries: ['/login'] });
    expect(screen.queryByText('Your session could not be renewed. Please sign in again.')).not.toBeInTheDocument();
  });

  // D-D6: a visitor who is signed in is sent on, in place of the sign-in page.
  it('sends a visitor who is signed in on to the return target, without the form', async () => {
    const { router } = renderWithProviders(
      <Routes>
        <Route path="/login" element={<LoginPage />} />
        <Route path="/profile" element={<ProfileRouteProbe />} />
        <Route path="/explore" element={<div>Explore page stub</div>} />
      </Routes>,
      {
        authRoles: ['USER'],
        initialEntries: ['/explore', loginEntryWithReturn('/profile?tab=security')],
      },
    );

    expect(await screen.findByText('Profile page stub /profile?tab=security')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Sign in' })).not.toBeInTheDocument();
    await act(() => router.navigate(-1));
    expect(await screen.findByText('Explore page stub')).toBeInTheDocument();
  });

  // D-D6: a direct load restores the session first; until it answers there is nothing to sign in to.
  it('shows neither the form nor the app while the page load restores the session', async () => {
    const runtime = createTestAppRuntime(undefined, ['/login'], { bootstrapPending: true });
    renderWithProviders(
      <Routes>
        <Route path="/login" element={<LoginPage />} />
        <Route path="/map" element={<div>Map page stub</div>} />
      </Routes>,
      { runtime, initialEntries: ['/login'] },
    );

    expect(screen.getByRole('status', { name: 'Loading…' })).toBeInTheDocument();
    expect(screen.queryByLabelText('Email')).not.toBeInTheDocument();

    act(() => runtime.authStore.getState().setSession('access-1', authResponse.user));
    expect(await screen.findByText('Map page stub')).toBeInTheDocument();
  });

  it('shows the form once the page load finds no session', () => {
    const runtime = createTestAppRuntime(undefined, ['/login'], { bootstrapPending: true });
    renderWithProviders(
      <Routes>
        <Route path="/login" element={<LoginPage />} />
      </Routes>,
      { runtime, initialEntries: ['/login'] },
    );

    act(() => runtime.authStore.getState().endBootstrap());
    expect(screen.getByLabelText('Email')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Sign in' })).toBeInTheDocument();
  });

  // D-D6: the visitor asked to sign in. A session the page load's restore finds while that sign-in
  // waits for its turn does not send them on before it: their own sign-in goes ahead.
  it('lets the visitor finish their own sign-in when the restore finds a session meanwhile', async () => {
    const restoredUser = { ...authResponse.user, id: '7c9e6679-7425-40de-944b-e07fc1f90ae7', email: 'other@parkio.dev' };
    server.use(http.post(`${API_BASE}/auth/login`, () => HttpResponse.json(authResponse)));
    const lock = holdSessionLock();

    try {
      const { runtime } = renderLogin();
      await fillAndSubmit('tester@parkio.dev', 'password-1');
      await waitFor(() => expect(screen.getByRole('status')).toHaveTextContent(WAITING_TEXT));

      await act(async () => {
        runtime.authStore.getState().setSession('restored-1', restoredUser);
        await new Promise((resolve) => setTimeout(resolve, 0));
      });
      expect(screen.queryByText('Map page stub')).not.toBeInTheDocument();

      lock.release();
      expect(await screen.findByText('Map page stub')).toBeInTheDocument();
      expect(runtime.authStore.getState().user?.id).toBe(authResponse.user.id);
    } finally {
      lock.release();
    }
  });

  // D-D6: Back after signing in does not return to the form.
  it.each([
    ['the return target', false, 'Profile page stub /profile'],
    ['account preparation', true, 'Preparing page stub'],
  ])('takes the sign-in page out of history when it goes on to %s', async (_label, pending, landing) => {
    if (pending) setPendingProfile({ displayName: 'Tester' }, authResponse.user.id);
    server.use(http.post(`${API_BASE}/auth/login`, () => HttpResponse.json(authResponse)));
    const { router } = renderWithProviders(
      <Routes>
        <Route path="/login" element={<LoginPage />} />
        <Route path="/profile" element={<ProfileRouteProbe />} />
        <Route path="/preparing" element={<div>Preparing page stub</div>} />
        <Route path="/explore" element={<div>Explore page stub</div>} />
      </Routes>,
      { initialEntries: ['/explore', loginEntryWithReturn('/profile')] },
    );

    await fillAndSubmit('tester@parkio.dev', 'password-1');
    expect(await screen.findByText(landing)).toBeInTheDocument();

    await act(() => router.navigate(-1));
    expect(await screen.findByText('Explore page stub')).toBeInTheDocument();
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

  // WEBX-06: an address typed in capitals signs in like the lower-case one (the server compares the
  // trimmed address in lower case), and a page address in capitals or with escaped letters is the
  // page the router shows: the same landing and the same return path.
  it.each([
    ['tester@parkio.dev', '/profile?tab=security'],
    ['Tester@Parkio.DEV', '/profile?tab=security'],
    ['Tester@Parkio.DEV', '/Profile?tab=security'],
    ['tester@parkio.dev', '/%70rofile?tab=security'],
  ])('signs %s in and returns to %s', async (email, returnPath) => {
    let sentEmail: unknown;
    server.use(
      http.post(`${API_BASE}/auth/login`, async ({ request }) => {
        sentEmail = ((await request.json()) as { email?: unknown }).email;
        return HttpResponse.json(authResponse);
      }),
    );
    const { runtime } = renderWithProviders(
      <Routes>
        <Route path="/login" element={<LoginPage />} />
        <Route path="/profile" element={<ProfileRouteProbe />} />
        <Route path="/map" element={<div>Map page stub</div>} />
      </Routes>,
      { initialEntries: [loginEntryWithReturn(returnPath)] },
    );

    await fillAndSubmit(email, 'password-1');

    expect(await screen.findByText(`Profile page stub ${returnPath}`)).toBeInTheDocument();
    expect(sentEmail).toBe(email);
    expect(runtime.authStore.getState().user?.email).toBe('tester@parkio.dev');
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

    await waitFor(() => expect(screen.queryByRole('link', { name: 'Create account' })).not.toBeInTheDocument());
  });

  it('leads a visitor without an account to the waitlist while registration is closed (PG-4)', async () => {
    server.use(
      http.get(`${API_BASE}/auth/registration-mode`, () => HttpResponse.json({ mode: 'CLOSED' })),
    );
    renderLogin();

    const waitlist = await screen.findByRole('link', { name: 'Join the waitlist' });
    expect(waitlist).toHaveAttribute('href', 'https://parkio.dev/#waitlist');
    expect(waitlist).toHaveAttribute('target', '_blank');
    expect(waitlist).toHaveAttribute('rel', expect.stringContaining('noopener'));
    expect(waitlist.closest('p')).toHaveTextContent('No account? Join the waitlist');
  });

  it('keeps the registration link when the registration mode check fails', async () => {
    let calls = 0;
    server.use(
      http.get(`${API_BASE}/auth/registration-mode`, () => {
        calls += 1;
        return HttpResponse.error();
      }),
    );
    renderLogin();

    await waitFor(() => expect(calls).toBeGreaterThan(0));
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(screen.getByRole('link', { name: 'Create account' })).toHaveAttribute('href', '/register');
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

  it('announces a wrong password once, without a diagnostic id', async () => {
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
    expect(screen.getAllByRole('alert')).toHaveLength(1);
    expect(screen.queryByText(/trace-login-1/)).not.toBeInTheDocument();
    expect(runtime.authStore.getState().isAuthenticated).toBe(false);
  });

  it('offers a new verification link when the account is not verified', async () => {
    server.use(
      http.post(`${API_BASE}/auth/login`, () =>
        HttpResponse.json(
          apiErrorBody('ACCOUNT_NOT_VERIFIED', 'Please verify your email before signing in.', 'trace-verify-1'),
          { status: 403 },
        ),
      ),
    );

    const { runtime } = renderWithProviders(
      <Routes>
        <Route path="/login" element={<LoginPage />} />
        <Route path="/check-email" element={<CheckEmailPage />} />
      </Routes>,
      { initialEntries: ['/login'] },
    );
    await fillAndSubmit('tester@parkio.dev', 'password-1');

    expect(await screen.findByText('Please verify your email before signing in.')).toBeInTheDocument();
    expect(screen.queryByText(/trace-verify-1/)).not.toBeInTheDocument();
    expect(runtime.authStore.getState().isAuthenticated).toBe(false);

    await userEvent.setup().click(screen.getByRole('link', { name: 'Send the verification link again' }));

    expect(await screen.findByRole('heading', { name: 'Check your email' })).toBeInTheDocument();
    expect(screen.getByLabelText('Email')).toHaveValue('tester@parkio.dev');
  });

  it('checks the e-mail address with its own message instead of the browser bubble', async () => {
    let logins = 0;
    server.use(
      http.post(`${API_BASE}/auth/login`, () => {
        logins += 1;
        return HttpResponse.json(authResponse);
      }),
    );

    renderLogin();
    await fillAndSubmit('a b@c.com', 'password-1');

    expect(await screen.findByText('Enter a valid email')).toBeInTheDocument();
    expect(logins).toBe(0);
    // jsdom has no native validation bubble; a browser shows one unless the form opts out.
    expect(screen.getByRole('button', { name: 'Sign in' }).closest('form')).toHaveAttribute('novalidate');
  });

  it('says that the connection failed, and reports it as a network failure', async () => {
    server.use(http.post(`${API_BASE}/auth/login`, () => HttpResponse.error()));

    renderLogin();
    await fillAndSubmit('tester@parkio.dev', 'password-1');

    expect(
      await screen.findByText('We could not reach the server. Check your internet connection and try again.'),
    ).toBeInTheDocument();
    expect(trackProductEvent).toHaveBeenCalledWith('auth_login_failed', { authFailureReason: 'network' });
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
            <RouterProvider router={runtime.router} useTransitions={false} />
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
    setPendingProfile({ displayName: 'New Driver' }, authResponse.user.id);
    server.use(
      http.post(`${API_BASE}/auth/login`, () => HttpResponse.json(authResponse)),
      http.get(`${API_BASE}/auth/me`, () => HttpResponse.json(authResponse.user)),
      http.get(`${API_BASE}/users/me`, () =>
        HttpResponse.json({
          id: 'profile-1',
          authUserId: authResponse.user.id,
          email: authResponse.user.email,
          displayName: 'tester',
          phoneNumber: null,
          city: null,
          status: 'ACTIVE',
          createdAt: '2026-12-01T10:00:00Z',
        })),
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
