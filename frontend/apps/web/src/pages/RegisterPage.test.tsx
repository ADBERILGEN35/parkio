import { http, HttpResponse } from 'msw';
import { act, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { Route, Routes } from 'react-router-dom';
import { TimeoutError } from '@parkio/api-client';
import type { User } from '@parkio/types';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { getPendingProfile } from '@/auth/pendingProfile';
import * as toast from '@/lib/toast';
import { API_BASE, apiErrorBody, server } from '@/test/server';
import type { WebAppRuntime } from '@/app/runtime';
import { createTestAppRuntime, renderWithProviders, withLocale } from '@/test/utils';
import { readStoredLocale } from '@/i18n/locale-storage';
import { useLocaleStore } from '@/i18n/localeStore';
import { AccountPreparingPage } from './AccountPreparingPage';
import { CheckEmailPage } from './CheckEmailPage';
import { RegisterPage } from './RegisterPage';
import { VerifyEmailPage } from './VerifyEmailPage';

const newcomer: User = {
  id: '6f9619ff-8b86-4d01-b42d-00cf4fc964ff',
  email: 'newcomer@parkio.dev',
  status: 'PENDING_VERIFICATION',
  roles: ['USER'],
};

const otherDriver: User = {
  id: '0b8f6c3a-0000-4000-8000-0000000000e2',
  email: 'second-driver@parkio.dev',
  status: 'ACTIVE',
  roles: ['USER'],
};

const authResponse = {
  accessToken: null,
  tokenType: 'Bearer',
  accessTokenExpiresAt: null,
  refreshTokenExpiresAt: null,
  user: newcomer,
};

function renderRegister(runtime?: WebAppRuntime) {
  return renderWithProviders(
    <Routes>
      <Route path="/register" element={<RegisterPage />} />
      <Route path="/check-email" element={<CheckEmailPage />} />
      <Route path="/verify-email" element={<VerifyEmailPage />} />
      <Route path="/preparing" element={<AccountPreparingPage />} />
      <Route path="/map" element={<div>Map page stub</div>} />
    </Routes>,
    { initialEntries: ['/register'], runtime },
  );
}

interface FormOverrides {
  displayName?: string;
  email?: string;
  password?: string;
  confirmPassword?: string;
  acceptTerms?: boolean;
}

const MAY_HAVE_GONE_THROUGH =
  'The server did not answer in time. It may have gone through: check your email, or try again in a moment.';

async function fillAndSubmit(overrides: FormOverrides = {}, runtime?: WebAppRuntime) {
  const result = renderRegister(runtime);
  const user = userEvent.setup();
  const values = {
    displayName: 'New Driver',
    email: 'newcomer@parkio.dev',
    password: 'SaferPass123',
    confirmPassword: 'SaferPass123',
    acceptTerms: true,
    ...overrides,
  };

  // The form appears once the server says registration is open.
  await screen.findByLabelText('Display name');
  if (values.displayName) await user.type(screen.getByLabelText('Display name'), values.displayName);
  if (values.email) await user.type(screen.getByLabelText('Email'), values.email);
  if (values.password) await user.type(screen.getByLabelText('Password'), values.password);
  if (values.confirmPassword) {
    await user.type(screen.getByLabelText('Confirm password'), values.confirmPassword);
  }
  if (values.acceptTerms) {
    await user.click(screen.getByRole('checkbox', { name: /I agree/ }));
  }
  await user.click(screen.getByRole('button', { name: 'Create account' }));
  return { ...result, user };
}

describe('RegisterPage', () => {
  afterEach(() => {
    sessionStorage.clear();
  });

  it('renders no signup form or submit control when registration is closed', async () => {
    server.use(
      http.get(`${API_BASE}/auth/registration-mode`, () => HttpResponse.json({ mode: 'CLOSED' })),
    );
    renderRegister();

    expect(await screen.findByText(/New account registrations are currently closed/)).toBeInTheDocument();
    expect(screen.queryByText(/beta/i)).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Create account' })).not.toBeInTheDocument();
    expect(screen.queryByLabelText('Email')).not.toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Explore live Parkio' })).toHaveAttribute('href', '/explore');
    expect(screen.getByRole('link', { name: 'Sign in' })).toHaveAttribute('href', '/login');
  });

  it('leads to the waitlist while registration is closed (PG-4)', async () => {
    server.use(
      http.get(`${API_BASE}/auth/registration-mode`, () => HttpResponse.json({ mode: 'CLOSED' })),
    );
    renderRegister();

    const waitlist = await screen.findByRole('link', { name: 'Join the waitlist' });
    expect(waitlist).toHaveAttribute('href', 'https://parkio.dev/#waitlist');
    expect(waitlist).toHaveAttribute('target', '_blank');
    expect(waitlist).toHaveAttribute('rel', expect.stringContaining('noopener'));
  });

  it('offers a retry, not "closed", when the registration mode check fails', async () => {
    let calls = 0;
    server.use(
      http.get(`${API_BASE}/auth/registration-mode`, () => {
        calls += 1;
        return calls === 1
          ? HttpResponse.json({ code: 'UNAVAILABLE' }, { status: 503 })
          : HttpResponse.json({ mode: 'OPEN' });
      }),
    );
    renderRegister();

    expect(
      await screen.findByRole('heading', { name: 'Registration status unavailable' }),
    ).toBeInTheDocument();
    expect(screen.queryByText(/currently closed/)).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Create account' })).not.toBeInTheDocument();
    expect(screen.queryByLabelText('Email')).not.toBeInTheDocument();

    await userEvent.setup().click(screen.getByRole('button', { name: 'Try again' }));

    expect(await screen.findByRole('button', { name: 'Create account' })).toBeInTheDocument();
    expect(calls).toBe(2);
  });

  it('shows a neutral check, not "closed", while the registration mode is unknown', async () => {
    let answer: (() => void) | undefined;
    server.use(
      http.get(`${API_BASE}/auth/registration-mode`, async () => {
        await new Promise<void>((resolve) => {
          answer = resolve;
        });
        return HttpResponse.json({ mode: 'OPEN' });
      }),
    );
    renderRegister();

    expect(await screen.findByRole('status')).toHaveTextContent(
      'Checking whether registration is open…',
    );
    expect(screen.queryByText(/currently closed/)).not.toBeInTheDocument();
    await waitFor(() => expect(answer).toBeDefined());
    answer?.();
    expect(await screen.findByRole('button', { name: 'Create account' })).toBeInTheDocument();
  });

  // D-D6 (E2E-WA-13): a visitor who is signed in is sent on, in place of the registration page.
  it('sends a visitor who is signed in on to the map, without the form', async () => {
    const { router } = renderWithProviders(
      <Routes>
        <Route path="/register" element={<RegisterPage />} />
        <Route path="/map" element={<div>Map page stub</div>} />
        <Route path="/explore" element={<div>Explore page stub</div>} />
      </Routes>,
      { authRoles: ['USER'], initialEntries: ['/explore', '/register?invite=invite-token-1'] },
    );

    expect(await screen.findByText('Map page stub')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Create account' })).not.toBeInTheDocument();
    // The invite is not taken up for a visitor who cannot use it here.
    expect(sessionStorage.getItem('parkio.registerInvite')).toBeNull();
    await act(() => router.navigate(-1));
    expect(await screen.findByText('Explore page stub')).toBeInTheDocument();
  });

  it('shows neither the form nor the app while the page load restores the session', async () => {
    const runtime = createTestAppRuntime(undefined, ['/register'], { bootstrapPending: true });
    renderWithProviders(
      <Routes>
        <Route path="/register" element={<RegisterPage />} />
      </Routes>,
      { runtime, initialEntries: ['/register'] },
    );

    expect(screen.getByRole('status', { name: 'Loading…' })).toBeInTheDocument();
    expect(screen.queryByLabelText('Display name')).not.toBeInTheDocument();

    act(() => runtime.authStore.getState().endBootstrap());
    expect(await screen.findByLabelText('Display name')).toBeInTheDocument();
  });

  // E2E-WA-12: each password field has its own control.
  it('shows each password typed on request', async () => {
    renderRegister();
    const user = userEvent.setup();
    const password = await screen.findByLabelText('Password');
    const confirmation = screen.getByLabelText('Confirm password');

    await user.click(screen.getByRole('button', { name: 'Show (Confirm password)' }));

    expect(confirmation).toHaveAttribute('type', 'text');
    expect(password).toHaveAttribute('type', 'password');
    expect(password).toHaveAttribute('autocomplete', 'new-password');
    expect(confirmation).toHaveAttribute('autocomplete', 'new-password');
  });

  // E2E-WA-12: in a list of buttons, each show control says which field it shows.
  it.each([
    ['English', 'en', 'Show', ['Password', 'Confirm password']],
    ['Turkish', 'tr', 'Göster', ['Şifre', 'Şifreyi onayla']],
  ] as const)('names each show control after its field, in %s', async (_language, locale, show, fields) => {
    await withLocale(locale);
    renderRegister();
    const password = await screen.findByLabelText(fields[0]);
    const confirmation = screen.getByLabelText(fields[1]);

    const showPassword = screen.getByRole('button', { name: `${show} (${fields[0]})` });
    const showConfirmation = screen.getByRole('button', { name: `${show} (${fields[1]})` });

    expect(showPassword).not.toBe(showConfirmation);
    expect(showPassword).toHaveAttribute('aria-controls', password.id);
    expect(showConfirmation).toHaveAttribute('aria-controls', confirmation.id);
  });

  it('requires a display name', async () => {
    let registerCalls = 0;
    server.use(
      http.post(`${API_BASE}/auth/register`, () => {
        registerCalls += 1;
        return HttpResponse.json(authResponse);
      }),
    );

    const { runtime } = await fillAndSubmit({ displayName: '' });

    expect(await screen.findByText('Enter your name (at least 2 characters)')).toBeInTheDocument();
    expect(registerCalls).toBe(0);
    expect(runtime.authStore.getState().isAuthenticated).toBe(false);
  });

  it('blocks submit when the passwords do not match', async () => {
    let registerCalls = 0;
    server.use(
      http.post(`${API_BASE}/auth/register`, () => {
        registerCalls += 1;
        return HttpResponse.json(authResponse);
      }),
    );

    await fillAndSubmit({ confirmPassword: 'Different123' });

    expect(await screen.findByText('Passwords do not match')).toBeInTheDocument();
    expect(registerCalls).toBe(0);
  });

  it('shows live password requirements', async () => {
    renderRegister();
    const user = userEvent.setup();

    expect(await screen.findByText('Needed: At least 12 characters')).toBeInTheDocument();
    expect(screen.getByText('Needed: One lowercase letter')).toBeInTheDocument();
    expect(screen.getByText('Needed: One uppercase letter')).toBeInTheDocument();
    expect(screen.getByText('Needed: One number')).toBeInTheDocument();
    expect(screen.getByText('Needed: Not a common password')).toBeInTheDocument();

    await user.type(screen.getByLabelText('Password'), 'SaferPass123');

    expect(screen.getByText('Met: At least 12 characters')).toBeInTheDocument();
    expect(screen.getByText('Met: One lowercase letter')).toBeInTheDocument();
    expect(screen.getByText('Met: One uppercase letter')).toBeInTheDocument();
    expect(screen.getByText('Met: One number')).toBeInTheDocument();
    expect(screen.getByText('Met: Not a common password')).toBeInTheDocument();
  });

  it('blocks weak passwords before calling register', async () => {
    let registerCalls = 0;
    server.use(
      http.post(`${API_BASE}/auth/register`, () => {
        registerCalls += 1;
        return HttpResponse.json(authResponse);
      }),
    );

    await fillAndSubmit({ password: 'password123', confirmPassword: 'password123' });

    expect(await screen.findByText(/Password must be at least 12 characters/)).toBeInTheDocument();
    expect(registerCalls).toBe(0);
  });

  it('requires accepting the terms', async () => {
    let registerCalls = 0;
    server.use(
      http.post(`${API_BASE}/auth/register`, () => {
        registerCalls += 1;
        return HttpResponse.json(authResponse);
      }),
    );

    await fillAndSubmit({ acceptTerms: false });

    expect(await screen.findByRole('alert')).toHaveTextContent('You must accept the terms to continue');
    const terms = screen.getByRole('checkbox');
    expect(terms).toHaveAccessibleDescription('You must accept the terms to continue');
    expect(terms).toHaveAttribute('aria-invalid', 'true');
    expect(registerCalls).toBe(0);
  });

  it('says that the Terms and the Privacy Policy it links to are in English (#811)', async () => {
    await withLocale('tr');
    renderRegister();

    const terms = await screen.findByRole('link', { name: 'Kullanım Koşulları' });
    const privacy = screen.getByRole('link', { name: 'Gizlilik Politikası' });
    expect(terms).toHaveAttribute('href', 'https://parkio.dev/terms/');
    expect(privacy).toHaveAttribute('href', 'https://parkio.dev/privacy/');
    expect(terms).toHaveAttribute('hreflang', 'en');
    expect(privacy).toHaveAttribute('hreflang', 'en');
    expect(
      screen.getByText('Kullanım Koşulları ve Gizlilik Politikası şu anda yalnızca İngilizce olarak sunuluyor.'),
    ).toBeInTheDocument();
  });

  // D-D5 / C9: the name goes with the registration, so the profile starts with it on any device.
  it('sends the name typed, trimmed, with the registration', async () => {
    let body: Record<string, unknown> | null = null;
    server.use(
      http.post(`${API_BASE}/auth/register`, async ({ request }) => {
        body = (await request.json()) as Record<string, unknown>;
        return HttpResponse.json(authResponse);
      }),
    );

    const { runtime } = await fillAndSubmit({ displayName: '  New Driver  ' });

    await waitFor(() => expect(body).not.toBeNull());
    expect(Object.keys(body!).sort()).toEqual(['displayName', 'email', 'locale', 'password']);
    expect(body!.displayName).toBe('New Driver');
    expect(body!.email).toBe('newcomer@parkio.dev');
    expect(body!.locale).toBe('en');
    expect(await screen.findByText('Check your email')).toBeInTheDocument();
    expect(runtime.authStore.getState().isAuthenticated).toBe(false);
  });

  // D-D5: nothing used the number, and mobile never asked for it.
  it('asks for no phone number', async () => {
    renderRegister();

    await screen.findByLabelText('Display name');
    expect(screen.queryByLabelText(/Phone number/)).not.toBeInTheDocument();
    expect(document.querySelector('input[type="tel"]')).toBeNull();
  });

  it('also keeps the name for the account it created, for a server that ignores it', async () => {
    server.use(
      http.post(`${API_BASE}/auth/register`, () => HttpResponse.json(authResponse)),
    );

    const { runtime } = await fillAndSubmit({ displayName: 'New Driver' });

    expect(await screen.findByText('Check your email')).toBeInTheDocument();
    expect(getPendingProfile()).toEqual({ ownerUserId: newcomer.id, displayName: 'New Driver' });
    expect(JSON.parse(localStorage.getItem('parkio.pendingProfile')!)).toEqual({
      ownerUserId: newcomer.id,
      displayName: 'New Driver',
      savedAt: expect.any(Number),
    });
    expect(runtime.authStore.getState().provisioning).toBe(false);
  });

  it('does not authenticate immediately after account creation', async () => {
    server.use(
      http.post(`${API_BASE}/auth/register`, () => HttpResponse.json(authResponse)),
    );

    const { runtime } = await fillAndSubmit({ displayName: 'New Driver' });

    expect(await screen.findByText('One more step before you sign in.')).toBeInTheDocument();
    expect(runtime.authStore.getState().isAuthenticated).toBe(false);
  });

  // D-D1: the server takes every registration alike, so nothing the page says depends on the address.
  it('says the same neutral thing after any registration the server takes', async () => {
    const success = vi.spyOn(toast, 'showSuccess').mockImplementation(() => undefined);
    try {
      server.use(
        http.post(`${API_BASE}/auth/register`, () => HttpResponse.json(authResponse, { status: 201 })),
      );

      await fillAndSubmit();

      expect(await screen.findByText('Check your email')).toBeInTheDocument();
      expect(
        screen.getByText('We sent an email to the address you entered. Follow the instructions in it to continue.'),
      ).toBeInTheDocument();
      expect(success).toHaveBeenCalledExactlyOnceWith('Check your email to finish registering.');
      expect(screen.queryByText(/Account created|We sent a verification link/)).not.toBeInTheDocument();
    } finally {
      success.mockRestore();
    }
  });

  it.each([
    ['tells the person who sent it', false, ['Check your email to finish registering.']],
    ['tells nothing to somebody who has signed in since', true, []],
  ])('moves nobody once the form was left, and %s', async (_case, signedInSince, told) => {
    const success = vi.spyOn(toast, 'showSuccess').mockImplementation(() => undefined);
    let answer!: () => void;
    const held = new Promise<void>((resolve) => (answer = resolve));
    server.use(
      http.post(`${API_BASE}/auth/register`, async () => {
        await held;
        return HttpResponse.json(authResponse);
      }),
    );
    const { runtime } = await fillAndSubmit();

    await act(async () => {
      if (signedInSince) runtime.authStore.getState().setSession('other-access-token', otherDriver);
      await runtime.router.navigate('/map');
    });
    answer();

    // The new account's name is kept whoever is there; a move would have begun by then.
    await waitFor(() => expect(getPendingProfile()?.ownerUserId).toBe(newcomer.id));
    await act(() => new Promise((resolve) => setTimeout(resolve, 50)));
    expect(runtime.router.state.location.pathname).toBe('/map');
    expect(screen.getByText('Map page stub')).toBeInTheDocument();
    expect(success.mock.calls.map(([message]) => message)).toEqual(told);
  });

  it.each([
    ['one the form would show at its password', () => HttpResponse.json(apiErrorBody('WEAK_PASSWORD', 'No.'), { status: 400 }), false, 'Registration failed. Please try again.'],
    ['one of the server', () => HttpResponse.json(apiErrorBody('INTERNAL_ERROR', 'No.'), { status: 500 }), false, 'Registration failed. Please try again.'],
    ['a proxy that lost the server', () => new HttpResponse(null, { status: 502 }), false, MAY_HAVE_GONE_THROUGH],
    ['a proxy that gave up waiting', () => new HttpResponse(null, { status: 504 }), false, MAY_HAVE_GONE_THROUGH],
    // The gateway names its own code for it.
    ['the gateway that gave up waiting', () => HttpResponse.json(apiErrorBody('SERVICE_UNAVAILABLE', 'No.'), { status: 504 }), false, MAY_HAVE_GONE_THROUGH],
    // It says the same when it did not reach auth-service and when the connection ended before the answer.
    ['the gateway that lost the service', () => HttpResponse.json(apiErrorBody('SERVICE_UNAVAILABLE', 'No.'), { status: 503 }), false, MAY_HAVE_GONE_THROUGH],
    // One with a code of its own is a refusal.
    ['auth-service with a 503', () => HttpResponse.json(apiErrorBody('EMAIL_DELIVERY_UNAVAILABLE', 'No.'), { status: 503 }), false, 'Registration failed. Please try again.'],
    ['a lost connection', () => HttpResponse.error(), false, MAY_HAVE_GONE_THROUGH],
    ['an answer that names no account', () => HttpResponse.json({}), false, /^We could not confirm that your registration went through\. Check your inbox/],
    ['one that nobody waits for any more', () => new HttpResponse(null, { status: 502 }), true, undefined],
  ])('tells a failure once the form was left: %s', async (_case, refuse, signedInSince, told) => {
    const failure = vi.spyOn(toast, 'showError').mockImplementation(() => undefined);
    let answer!: () => void;
    const held = new Promise<void>((resolve) => (answer = resolve));
    server.use(
      http.post(`${API_BASE}/auth/register`, async () => {
        await held;
        return refuse();
      }),
    );
    const { runtime } = await fillAndSubmit();

    await act(async () => {
      if (signedInSince) runtime.authStore.getState().setSession('other-access-token', otherDriver);
      await runtime.router.navigate('/map');
    });
    answer();

    await act(() => new Promise((resolve) => setTimeout(resolve, 100)));
    expect(failure.mock.calls).toEqual(told ? [[expect.stringMatching(told)]] : []);
  });

  it('says that the sign-up may have gone through when its answer never came and the form was left', async () => {
    const failure = vi.spyOn(toast, 'showError').mockImplementation(() => undefined);
    const runtime = createTestAppRuntime();
    let giveUp!: () => void;
    vi.spyOn(runtime.sdk.authApi, 'register').mockReturnValue(
      new Promise((_resolve, reject) => (giveUp = () => reject(new TimeoutError()))),
    );
    await fillAndSubmit({}, runtime);

    await act(() => runtime.router.navigate('/map'));
    await act(async () => giveUp());

    await waitFor(() =>
      expect(failure).toHaveBeenCalledExactlyOnceWith(expect.stringMatching(/It may have gone through: check your email/)),
    );
  });

  // The store keeps the account of a visitor who was suspended, though this page counts them as signed out.
  it('goes on to "check your e-mail" in a tab whose own account was suspended', async () => {
    const success = vi.spyOn(toast, 'showSuccess').mockImplementation(() => undefined);
    server.use(http.post(`${API_BASE}/auth/register`, () => HttpResponse.json(authResponse)));
    const runtime = createTestAppRuntime();
    runtime.authStore.getState().setSession('other-access-token', otherDriver);
    runtime.authStore.getState().markAccountRestricted('ACCOUNT_NOT_ACTIVE');

    await fillAndSubmit({}, runtime);

    expect(await screen.findByText('Check your email')).toBeInTheDocument();
    expect(success).toHaveBeenCalledExactlyOnceWith('Check your email to finish registering.');
  });

  // #674: the shared catalogue's message for the code, never the backend's English text. An
  // auth-service older than D-D1 still answers a registered address this way.
  it('shows the catalogue message for the error code with traceId on failure', async () => {
    server.use(
      http.post(`${API_BASE}/auth/register`, () =>
        HttpResponse.json(
          apiErrorBody('EMAIL_ALREADY_EXISTS', 'Email already registered', 'trace-reg-1'),
          { status: 409 },
        ),
      ),
    );

    const { runtime } = await fillAndSubmit({ email: 'taken@parkio.dev' });

    expect(await screen.findByText('This email address is already registered.')).toBeInTheDocument();
    expect(screen.queryByText('Email already registered')).not.toBeInTheDocument();
    expect(screen.getByText('Trace: trace-reg-1')).toBeInTheDocument();
    expect(runtime.authStore.getState().isAuthenticated).toBe(false);
  });

  it('puts a server refusal of a weak password under the password field, without a diagnostic id', async () => {
    server.use(
      http.post(`${API_BASE}/auth/register`, () =>
        HttpResponse.json(apiErrorBody('WEAK_PASSWORD', 'Weak password', 'trace-reg-2'), {
          status: 400,
        }),
      ),
    );

    await fillAndSubmit();

    expect(
      await screen.findByText('This password was not accepted. Choose a longer or less predictable one.'),
    ).toBeInTheDocument();
    expect(screen.getByLabelText(/^Password/)).toHaveAttribute('aria-invalid', 'true');
    expect(screen.queryByText('Trace: trace-reg-2')).not.toBeInTheDocument();
  });

  // Other signed-in people can read this name, so the form does not ask for the full one.
  it.each([
    ['en', 'Display name', 'e.g. Mert K.'],
    ['tr', 'Görünen ad', 'Örn. Mert K.'],
  ] as const)('asks for the name that others see, with an example (%s, PG-16)', async (locale, label, example) => {
    await withLocale(locale);
    renderRegister();

    const name = await screen.findByLabelText(label);
    expect(name).toHaveAttribute('placeholder', example);
    expect(name).toHaveAttribute('autocomplete', 'nickname');
  });

  it('fills the form in again when the visitor goes back from "check your e-mail"', async () => {
    server.use(http.post(`${API_BASE}/auth/register`, () => HttpResponse.json(authResponse)));

    const { runtime } = await fillAndSubmit();
    expect(await screen.findByText('Check your email')).toBeInTheDocument();

    await act(() => runtime.router.navigate(-1));

    expect(await screen.findByLabelText('Display name')).toHaveValue('New Driver');
    expect(screen.getByLabelText('Email')).toHaveValue('newcomer@parkio.dev');
    // The password is never kept.
    expect(screen.getByLabelText('Password')).toHaveValue('');
  });

  it('offers the way back to the filled form for a mistyped address (PG-6)', async () => {
    server.use(http.post(`${API_BASE}/auth/register`, () => HttpResponse.json(authResponse)));
    await fillAndSubmit();
    expect(await screen.findByText('Check your email')).toBeInTheDocument();

    await userEvent.setup().click(screen.getByRole('link', { name: 'Change it' }));

    expect(await screen.findByLabelText('Display name')).toHaveValue('New Driver');
    expect(screen.getByLabelText('Email')).toHaveValue('newcomer@parkio.dev');
  });

  it.each([
    ['a sign-in', (runtime: WebAppRuntime) => runtime.authStore.getState().setSession('access-1', newcomer)],
    [
      'a sign-out',
      (runtime: WebAppRuntime) => {
        runtime.authStore.getState().setSession('access-1', newcomer);
        runtime.authStore.getState().clearSession();
      },
    ],
    [
      'a session ended elsewhere',
      (runtime: WebAppRuntime) => {
        runtime.authStore.getState().setSession('access-1', newcomer);
        runtime.authStore.getState().clearSession({ endedElsewhere: true });
      },
    ],
  ])('forgets what was sent once %s happens, before the visitor goes back', async (_change, change) => {
    server.use(http.post(`${API_BASE}/auth/register`, () => HttpResponse.json(authResponse)));
    const { runtime } = await fillAndSubmit();
    expect(await screen.findByText('Check your email')).toBeInTheDocument();

    act(() => change(runtime));
    await act(() => runtime.router.navigate(-1));

    expect(await screen.findByLabelText('Display name')).toHaveValue('');
    expect(screen.getByLabelText('Email')).toHaveValue('');
  });

  it('forgets what was sent once the address is verified', async () => {
    server.use(
      http.post(`${API_BASE}/auth/register`, () => HttpResponse.json(authResponse)),
      http.post(`${API_BASE}/auth/verify-email`, () => HttpResponse.json(newcomer)),
    );
    const { runtime } = await fillAndSubmit();
    expect(await screen.findByText('Check your email')).toBeInTheDocument();

    await act(() => runtime.router.navigate('/verify-email?token=verify-test-value'));
    expect(await screen.findByText('Email verified')).toBeInTheDocument();
    await act(() => runtime.router.navigate(-2));

    expect(await screen.findByLabelText('Display name')).toHaveValue('');
    expect(screen.getByLabelText('Email')).toHaveValue('');
  });

  it('starts with an empty form when the visitor opens registration anew after one', async () => {
    server.use(http.post(`${API_BASE}/auth/register`, () => HttpResponse.json(authResponse)));
    const { runtime } = await fillAndSubmit();
    expect(await screen.findByText('Check your email')).toBeInTheDocument();

    await act(() => runtime.router.navigate('/register'));

    expect(await screen.findByLabelText('Display name')).toHaveValue('');
    expect(screen.getByLabelText('Email')).toHaveValue('');
  });

  it.each([
    ['a proxy that lost the server', () => new HttpResponse(null, { status: 502 }), MAY_HAVE_GONE_THROUGH],
    ['the gateway that lost the service', () => HttpResponse.json(apiErrorBody('SERVICE_UNAVAILABLE', 'No.'), { status: 503 }), MAY_HAVE_GONE_THROUGH],
    ['the gateway that gave up waiting', () => HttpResponse.json(apiErrorBody('SERVICE_UNAVAILABLE', 'No.'), { status: 504 }), MAY_HAVE_GONE_THROUGH],
    ['the server itself', () => new HttpResponse(null, { status: 500 }), 'Service is temporarily unavailable. Please try again.'],
    ['auth-service with a 503 that says why', () => HttpResponse.json(apiErrorBody('EMAIL_DELIVERY_UNAVAILABLE', 'No.'), { status: 503 }), 'Email cannot be sent right now. Please try again later.'],
  ])('says in the form what may have become of the sign-up: an answer of %s', async (_case, refuse, told) => {
    server.use(http.post(`${API_BASE}/auth/register`, refuse));

    await fillAndSubmit();

    expect(await screen.findByText(told)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Create account' })).not.toHaveAttribute('aria-disabled');
  });

  it('says that the connection failed when the registration gets no answer', async () => {
    server.use(http.post(`${API_BASE}/auth/register`, () => HttpResponse.error()));

    await fillAndSubmit();

    expect(
      await screen.findByText('We could not reach the server. Check your internet connection and try again.'),
    ).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Create account' })).not.toHaveAttribute('aria-disabled');
  });

  it('does not blame the connection when the registration answer comes too late', async () => {
    const runtime = createTestAppRuntime();
    vi.spyOn(runtime.sdk.authApi, 'register').mockRejectedValue(new TimeoutError());
    renderWithProviders(
      <Routes>
        <Route path="/register" element={<RegisterPage />} />
      </Routes>,
      { initialEntries: ['/register'], runtime },
    );
    const user = userEvent.setup();
    await user.type(await screen.findByLabelText('Display name'), 'New Driver');
    await user.type(screen.getByLabelText('Email'), 'newcomer@parkio.dev');
    await user.type(screen.getByLabelText('Password'), 'SaferPass123');
    await user.type(screen.getByLabelText('Confirm password'), 'SaferPass123');
    await user.click(screen.getByRole('checkbox', { name: /I agree/ }));
    await user.click(screen.getByRole('button', { name: 'Create account' }));

    expect(
      await screen.findByText(
        'The server did not answer in time. It may have gone through: check your email, or try again in a moment.',
      ),
    ).toBeInTheDocument();
    expect(screen.queryByText(/Check your internet connection/)).not.toBeInTheDocument();
  });

  it('does not report success for an unreadable success answer', async () => {
    server.use(
      http.post(`${API_BASE}/auth/register`, () =>
        new HttpResponse('{"user":', { status: 200, headers: { 'Content-Type': 'application/json' } })),
    );

    await fillAndSubmit();

    const message = await screen.findByText(/We could not confirm that your registration went through/);
    // The address may already have an account, and then no verification email is sent.
    expect(message).not.toHaveTextContent(/verif/i);
    expect(screen.queryByText('Check your email')).not.toBeInTheDocument();
    expect(getPendingProfile()).toBeNull();
  });

  // C22: the control-character check sees the name as typed, so trimming never turns it into a valid one.
  it.each([
    ['inside it', 'New\tDriver'],
    ['at its end', 'New Driver\t'],
  ])('refuses a name with a control character %s, before calling the API', async (_where, name) => {
    let registerCalls = 0;
    server.use(
      http.post(`${API_BASE}/auth/register`, () => {
        registerCalls += 1;
        return HttpResponse.json(authResponse);
      }),
    );
    renderRegister();
    const user = userEvent.setup();
    await user.click(await screen.findByLabelText('Display name'));
    // A tab cannot be typed into a field (it moves the focus), but it can be pasted.
    await user.paste(name);
    expect(screen.getByLabelText('Display name')).toHaveValue(name);
    await user.type(screen.getByLabelText('Email'), 'newcomer@parkio.dev');
    await user.type(screen.getByLabelText('Password'), 'SaferPass123');
    await user.type(screen.getByLabelText('Confirm password'), 'SaferPass123');
    await user.click(screen.getByRole('checkbox', { name: /I agree/ }));
    await user.click(screen.getByRole('button', { name: 'Create account' }));

    expect(await screen.findByText('Display name: check this value.')).toBeInTheDocument();
    // The field's label now also holds the error.
    expect(screen.getByLabelText(/^Display name/)).toHaveAttribute('aria-invalid', 'true');
    expect(screen.getByLabelText(/^Display name/)).toHaveFocus();
    expect(registerCalls).toBe(0);
  });

  it('puts a server refusal of the name under the name field, in its own words', async () => {
    server.use(
      http.post(`${API_BASE}/auth/register`, () =>
        HttpResponse.json(
          {
            ...apiErrorBody('VALIDATION_FAILED', 'Validation failed', 'trace-reg-3'),
            fieldErrors: [{ field: 'displayName', message: 'displayName must not contain control characters' }],
          },
          { status: 400 },
        ),
      ),
    );

    await fillAndSubmit();

    expect(await screen.findByText('Display name: check this value.')).toBeInTheDocument();
    expect(screen.getByLabelText(/^Display name/)).toHaveAttribute('aria-invalid', 'true');
    expect(screen.queryByText('displayName must not contain control characters')).not.toBeInTheDocument();
  });


  it('sends locale=en from lang=en invite URL even when the browser was Turkish', async () => {
    let body: Record<string, unknown> | null = null;
    server.use(
      http.get(`${API_BASE}/auth/registration-mode`, () => HttpResponse.json({ mode: 'INVITE' })),
      http.post(`${API_BASE}/auth/register`, async ({ request }) => {
        body = (await request.json()) as Record<string, unknown>;
        return HttpResponse.json(authResponse);
      }),
    );

    await withLocale('tr');
    renderWithProviders(
      <Routes>
        <Route path="/register" element={<RegisterPage />} />
        <Route path="/check-email" element={<CheckEmailPage />} />
      </Routes>,
      { initialEntries: ['/register?invite=test-invite-token&lang=en'] },
    );

    const user = userEvent.setup();
    await user.type(await screen.findByLabelText('Display name'), 'New Driver');
    await user.type(screen.getByLabelText('Email'), 'newcomer@parkio.dev');
    await user.type(screen.getByLabelText('Password'), 'SaferPass123');
    await user.type(screen.getByLabelText('Confirm password'), 'SaferPass123');
    await user.click(screen.getByRole('checkbox', { name: /I agree/ }));
    await user.click(screen.getByRole('button', { name: 'Create account' }));

    await waitFor(() => expect(body).not.toBeNull());
    expect(body!.locale).toBe('en');
    expect(body!.inviteToken).toBe('test-invite-token');
    expect(useLocaleStore.getState().locale).toBe('en');
  });

  it('sends locale=tr from lang=tr invite URL even when the browser was English', async () => {
    let body: Record<string, unknown> | null = null;
    server.use(
      http.get(`${API_BASE}/auth/registration-mode`, () => HttpResponse.json({ mode: 'INVITE' })),
      http.post(`${API_BASE}/auth/register`, async ({ request }) => {
        body = (await request.json()) as Record<string, unknown>;
        return HttpResponse.json(authResponse);
      }),
    );

    await withLocale('en');
    renderWithProviders(
      <Routes>
        <Route path="/register" element={<RegisterPage />} />
        <Route path="/check-email" element={<CheckEmailPage />} />
      </Routes>,
      { initialEntries: ['/register?invite=test-invite-token&lang=tr'] },
    );

    const user = userEvent.setup();
    await user.type(await screen.findByLabelText('Görünen ad'), 'Yeni Surucu');
    await user.type(screen.getByLabelText('E-posta'), 'newcomer@parkio.dev');
    await user.type(screen.getByLabelText('Şifre'), 'SaferPass123');
    await user.type(screen.getByLabelText('Şifreyi onayla'), 'SaferPass123');
    await user.click(screen.getByRole('checkbox', { name: /Kabul ediyorum/i }));
    await user.click(screen.getByRole('button', { name: 'Hesap oluştur' }));

    await waitFor(() => expect(body).not.toBeNull());
    expect(body!.locale).toBe('tr');
    expect(body!.inviteToken).toBe('test-invite-token');
    expect(useLocaleStore.getState().locale).toBe('tr');
  });

  it('opens check-email without the address in the URL (CL-F39.1)', async () => {
    server.use(http.post(`${API_BASE}/auth/register`, () => HttpResponse.json(authResponse)));

    const { runtime } = await fillAndSubmit();

    expect(await screen.findByText('Check your email')).toBeInTheDocument();
    const { pathname, search, hash } = runtime.router.state.location;
    expect(pathname).toBe('/check-email');
    expect(`${pathname}${search}${hash}`).not.toMatch(/newcomer|%40|@/);
    expect(screen.getByLabelText('Email')).toHaveValue('newcomer@parkio.dev');
  });

  it('blocks a password over 72 bytes before calling the API (CL-F36)', async () => {
    let registerCalls = 0;
    server.use(
      http.post(`${API_BASE}/auth/register`, () => {
        registerCalls += 1;
        return HttpResponse.json(authResponse);
      }),
    );
    const longTurkish = `Aa1${'ş'.repeat(35)}`;

    await fillAndSubmit({ password: longTurkish, confirmPassword: longTurkish });

    expect(
      await screen.findByText('Password must be at most 72 bytes; letters such as ş or ğ count as two'),
    ).toBeInTheDocument();
    expect(registerCalls).toBe(0);
  });

  it('resends verification from the check-email screen', async () => {
    let resendBody: Record<string, unknown> | null = null;
    server.use(
      http.post(`${API_BASE}/auth/register`, () => HttpResponse.json(authResponse)),
      http.post(`${API_BASE}/auth/resend-verification`, async ({ request }) => {
        resendBody = (await request.json()) as Record<string, unknown>;
        return new HttpResponse(null, { status: 202 });
      }),
    );

    await fillAndSubmit();

    expect(await screen.findByText('Check your email')).toBeInTheDocument();
    await userEvent.setup().click(screen.getByRole('button', { name: 'Resend the email' }));

    await waitFor(() => expect(resendBody).toEqual({ email: 'newcomer@parkio.dev', locale: 'en' }));
    expect(
      screen.getByText(
        'If this address still needs verification, check your inbox for a link. If you already verified, sign in instead.',
      ),
    ).toBeInTheDocument();
  });

  it('opens the Terms and the Privacy Policy in a new tab, so the typed form stays', async () => {
    renderRegister();

    for (const name of ['Terms', 'Privacy Policy']) {
      const link = await screen.findByRole('link', { name });
      expect(link).toHaveAttribute('target', '_blank');
      expect(link).toHaveAttribute('rel', expect.stringContaining('noopener'));
    }
  });

  describe('when registration is by invitation', () => {
    function inviteOnly(onRegister?: (body: Record<string, unknown>) => void) {
      server.use(
        http.get(`${API_BASE}/auth/registration-mode`, () => HttpResponse.json({ mode: 'INVITE' })),
        http.post(`${API_BASE}/auth/register`, async ({ request }) => {
          onRegister?.((await request.json()) as Record<string, unknown>);
          return HttpResponse.json(authResponse);
        }),
      );
    }

    // The page takes the token out of the address at once, so a reload finds none there.
    it('keeps the invite across a reload, and forgets it once the account exists', async () => {
      let body: Record<string, unknown> | null = null;
      inviteOnly((sent) => {
        body = sent;
      });
      const beforeReload = renderWithProviders(
        <Routes>
          <Route path="/register" element={<RegisterPage />} />
        </Routes>,
        { initialEntries: ['/register?invite=test-invite-token'] },
      );
      await screen.findByLabelText('Display name');
      beforeReload.unmount();

      await fillAndSubmit();

      await waitFor(() => expect(body).not.toBeNull());
      expect(body!.inviteToken).toBe('test-invite-token');
      expect(await screen.findByText('Check your email')).toBeInTheDocument();
      expect(JSON.stringify(sessionStorage)).not.toContain('test-invite-token');
    });

    /** An invited visitor opened the link and left without registering: the invite is kept for the tab. */
    async function leaveWithInviteKept() {
      inviteOnly();
      const invited = renderWithProviders(
        <Routes>
          <Route path="/register" element={<RegisterPage />} />
        </Routes>,
        { initialEntries: ['/register?invite=test-invite-token'] },
      );
      await screen.findByLabelText('Display name');
      invited.unmount();
      expect(JSON.stringify(sessionStorage)).toContain('test-invite-token');
    }

    it('forgets the invite once the server says that registration is closed', async () => {
      await leaveWithInviteKept();
      server.use(
        http.get(`${API_BASE}/auth/registration-mode`, () => HttpResponse.json({ mode: 'CLOSED' })),
      );

      renderRegister();

      expect(await screen.findByText(/New account registrations are currently closed/)).toBeInTheDocument();
      await waitFor(() => expect(JSON.stringify(sessionStorage)).not.toContain('test-invite-token'));
    });

    // Only the server's answer says "closed"; a failed check, even a repeated one, says nothing.
    it('keeps the invite when the registration mode could not be checked', async () => {
      await leaveWithInviteKept();
      server.use(
        http.get(`${API_BASE}/auth/registration-mode`, () =>
          HttpResponse.json({ code: 'UNAVAILABLE' }, { status: 503 })),
      );

      renderRegister();

      expect(
        await screen.findByRole('heading', { name: 'Registration status unavailable' }),
      ).toBeInTheDocument();
      await userEvent.setup().click(screen.getByRole('button', { name: 'Try again' }));
      expect(
        await screen.findByRole('heading', { name: 'Registration status unavailable' }),
      ).toBeInTheDocument();
      expect(JSON.stringify(sessionStorage)).toContain('test-invite-token');
    });

    it('explains the invitation to a visitor without one, instead of a form that can only be refused', async () => {
      inviteOnly();
      renderRegister();

      expect(
        await screen.findByRole('heading', { name: 'Registration is by invitation only' }),
      ).toBeInTheDocument();
      expect(screen.queryByRole('button', { name: 'Create account' })).not.toBeInTheDocument();
      expect(screen.queryByLabelText('Email')).not.toBeInTheDocument();
      expect(screen.getByRole('link', { name: 'Explore live Parkio' })).toHaveAttribute('href', '/explore');
      expect(screen.getByRole('link', { name: 'Sign in' })).toHaveAttribute('href', '/login');
    });
  });
  // A signed-in user's new tab or reload opens this page while the session restore is pending.
  it.each([
    ['ends signed in', false],
    ['ends signed out', true],
  ])('stores a link language only if the pending restore %s', async (_end, signedOut) => {
    await withLocale('tr');
    useLocaleStore.setState({ locale: 'tr' });
    localStorage.clear();
    const entry = '/register?lang=en';
    const runtime = createTestAppRuntime(undefined, [entry], { bootstrapPending: true });
    renderWithProviders((
      <Routes>
        <Route path="/register" element={<RegisterPage />} />
      </Routes>
    ), { runtime, initialEntries: [entry] });
    await waitFor(() => expect(useLocaleStore.getState().locale).toBe('en'));
    expect(readStoredLocale()).toBeNull();

    act(() => {
      if (signedOut) {
        runtime.authStore.getState().endBootstrap();
      } else {
        runtime.authStore.getState().setSession('access-1', newcomer);
      }
    });

    expect(readStoredLocale()).toBe(signedOut ? 'en' : null);
  });
});
