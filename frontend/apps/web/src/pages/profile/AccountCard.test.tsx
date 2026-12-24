import type { ParkioLocale, Profile } from '@parkio/types';
import { screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';
import { Route, Routes } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { WebAppRuntime } from '@/app/runtime';
import i18n from '@/i18n';
import * as toast from '@/lib/toast';
import { API_BASE, apiErrorBody, server } from '@/test/server';
import { createTestAppRuntime, renderWithProviders, signInAs, withLocale } from '@/test/utils';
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

function renderAccountCard() {
  return renderWithProviders(
    <Routes>
      <Route path="/profile" element={<AccountCard />} />
      <Route path="/login" element={<div>Login page</div>} />
    </Routes>,
    { runtime, initialEntries: ['/profile'] },
  );
}

/** Labels come from the active locale, so the same steps work in Turkish and English. */
async function submitPasswordChange() {
  const label = (key: string) => i18n.t(`settings:account.${key}`);
  const user = userEvent.setup();
  await user.type(await screen.findByLabelText(label('currentPassword')), 'OldStrong123');
  await user.type(screen.getByLabelText(label('newPassword')), 'FreshStrong123');
  await user.type(screen.getByLabelText(label('confirmPassword')), 'FreshStrong123');
  await user.click(screen.getByRole('button', { name: label('changePassword') }));
}

beforeEach(() => {
  runtime = createTestAppRuntime();
  signInAs(runtime, ['USER']);
  vi.spyOn(toast, 'showError').mockImplementation(() => undefined);
  vi.spyOn(toast, 'showSuccess').mockImplementation(() => undefined);
  server.use(
    http.get(`${API_BASE}/users/me`, () => HttpResponse.json(profile)),
    http.post(`${API_BASE}/auth/logout`, () => new HttpResponse(null, { status: 204 })),
  );
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe('AccountCard change-password errors', () => {
  // auth-service answers a wrong current password (and a throttled attempt) with 401
  // INVALID_CREDENTIALS. The message must come from the active locale, never the response body.
  it.each<[ParkioLocale, string]>([
    ['en', 'Invalid email or password.'],
    ['tr', 'E-posta veya şifre hatalı.'],
  ])('shows a wrong current password in the active locale (%s)', async (locale, expected) => {
    await withLocale(locale);
    server.use(
      http.post(`${API_BASE}/auth/change-password`, () =>
        HttpResponse.json(apiErrorBody('INVALID_CREDENTIALS', 'Server message.'), { status: 401 }),
      ),
    );
    renderAccountCard();

    await submitPasswordChange();

    expect(await screen.findByRole('alert')).toHaveTextContent(expected);
    expect(toast.showError).not.toHaveBeenCalled();
    expect(screen.queryByText('Server message.')).not.toBeInTheDocument();
    expect(screen.queryByText('Login page')).not.toBeInTheDocument();
  });

  it.each([
    ['the connection broke', () => HttpResponse.error()],
    ['a proxy lost the server', () => new HttpResponse('<html>Bad gateway</html>', { status: 502 })],
    [
      'the gateway lost the service',
      () => HttpResponse.json(apiErrorBody('SERVICE_UNAVAILABLE', 'Server message.'), { status: 503 }),
    ],
    [
      'the gateway gave up waiting',
      () => HttpResponse.json(apiErrorBody('SERVICE_UNAVAILABLE', 'Server message.'), { status: 504 }),
    ],
  ])('does not ask for a plain retry when the change got no answer: %s', async (_case, answer) => {
    server.use(http.post(`${API_BASE}/auth/change-password`, answer));
    renderAccountCard();

    await submitPasswordChange();

    expect(
      await screen.findByText(/your password may already have changed\. Sign in with the new password/),
    ).toBeInTheDocument();
    expect(screen.queryByText('Password change failed. Please try again.')).not.toBeInTheDocument();
  });

  it('says why when auth-service itself refuses with a 503', async () => {
    server.use(
      http.post(`${API_BASE}/auth/change-password`, () =>
        HttpResponse.json(apiErrorBody('SESSION_EPOCH_UNAVAILABLE', 'Server message.'), { status: 503 }),
      ),
    );
    renderAccountCard();

    await submitPasswordChange();

    expect(await screen.findByRole('alert')).toHaveTextContent(
      'Your session cannot be verified right now. Please try again.',
    );
    expect(screen.queryByText(/may already have changed/)).not.toBeInTheDocument();
  });
});

// #665: logout-all is authorized by the access token. It must take the normal 401 → refresh →
// retry path through the real SDK client, and a failure must say the other devices are still in.
describe('AccountCard log out of all devices', () => {
  const freshUser = {
    id: '6f9619ff-8b86-4d01-b42d-00cf4fc964ff',
    email: 'tester@parkio.dev',
    status: 'ACTIVE',
    roles: ['USER'],
  };

  beforeEach(() => {
    vi.spyOn(toast, 'showWarning').mockImplementation(() => undefined);
    vi.spyOn(window, 'confirm').mockReturnValue(true);
  });

  async function logOutOfAllDevices() {
    renderAccountCard();
    const user = userEvent.setup();
    await user.click(
      await screen.findByRole('button', { name: i18n.t('settings:account.logoutAll') }),
    );
    expect(await screen.findByText('Login page')).toBeInTheDocument();
  }

  it.each([
    ['ends them', 204],
    ['has ended this one already', 401],
  ])('names the account to the other tabs, also when the server %s', async (_answer, status) => {
    const written = vi.spyOn(Storage.prototype, 'setItem');
    const refused = () => HttpResponse.json(apiErrorBody('UNAUTHORIZED', 'No session.'), { status: 401 });
    server.use(
      http.post(`${API_BASE}/auth/logout-all`, () =>
        status === 204 ? new HttpResponse(null, { status }) : refused(),
      ),
      http.post(`${API_BASE}/auth/refresh-token`, refused),
    );

    await logOutOfAllDevices();

    expect(written.mock.calls.filter(([key]) => key === 'parkio.signedOutEverywhere')).toEqual([
      ['parkio.signedOutEverywhere', `- ${freshUser.id}`],
    ]);
    expect(localStorage.getItem('parkio.signedOutEverywhere')).toBeNull();
  });

  it('refreshes an expired access token, then revokes every session', async () => {
    const logoutAllAuth: Array<string | null> = [];
    let refreshes = 0;
    server.use(
      http.post(`${API_BASE}/auth/logout-all`, ({ request }) => {
        const auth = request.headers.get('authorization');
        logoutAllAuth.push(auth);
        if (auth !== 'Bearer fresh-access-token') {
          return HttpResponse.json(apiErrorBody('INVALID_TOKEN', 'Token expired.'), { status: 401 });
        }
        return new HttpResponse(null, { status: 204 });
      }),
      http.post(`${API_BASE}/auth/refresh-token`, () => {
        refreshes += 1;
        return HttpResponse.json({ accessToken: 'fresh-access-token', user: freshUser });
      }),
    );

    await logOutOfAllDevices();

    expect(logoutAllAuth).toEqual(['Bearer test-access-token', 'Bearer fresh-access-token']);
    expect(refreshes).toBe(1);
    expect(toast.showWarning).not.toHaveBeenCalled();
    expect(runtime.authStore.getState().lifecycle).toBe('anonymous');
  });

  it.each<[ParkioLocale, string]>([
    [
      'tr',
      'Diğer cihazlardaki oturumlar kapatılamadı, ancak bu tarayıcıdan çıkış yapıldı. Tekrar giriş yapıp yeniden deneyin.',
    ],
    [
      'en',
      'Could not sign out your other devices, but this browser was signed out. Sign in and try again.',
    ],
  ])('says so in the active locale (%s) when it fails, and still signs this browser out', async (locale, expected) => {
    await withLocale(locale);
    server.use(
      http.post(`${API_BASE}/auth/logout-all`, () =>
        HttpResponse.json(apiErrorBody('SERVICE_UNAVAILABLE', 'Server message.'), { status: 503 }),
      ),
    );

    await logOutOfAllDevices();

    expect(toast.showWarning).toHaveBeenCalledWith(expected);
    expect(runtime.authStore.getState().lifecycle).toBe('anonymous');
    expect(runtime.authStore.getState().accessToken).toBeNull();
  });
});

describe('AccountCard details and password fields', () => {
  it('does not show the internal account id', async () => {
    renderAccountCard();

    await waitFor(() => expect(runtime.queryClient.getQueryData(['me', 'profile'])).toEqual(profile));
    expect(screen.queryByText(profile.authUserId)).not.toBeInTheDocument();
    expect(screen.queryByText('Account ID')).not.toBeInTheDocument();
  });

  // The server revokes every refresh token on a password change, so every device signs out.
  it.each<[ParkioLocale, string]>([
    [
      'tr',
      'Şifrenizi değiştirdiğinizde bu tarayıcı da dahil olmak üzere tüm cihazlardaki oturumlarınız kapanır. Ardından yeni şifrenizle giriş yapın.',
    ],
    [
      'en',
      'Changing your password signs you out on every device, this browser included. Then sign in with your new password.',
    ],
  ])('says in the active locale (%s) that every device signs out', async (locale, expected) => {
    await withLocale(locale);
    renderAccountCard();

    expect(await screen.findByText(expected)).toBeInTheDocument();
  });

  // Its line turned green while typing, and only the sign-up form also said so (AY-25).
  it('announces a password rule as soon as it is met', async () => {
    renderAccountCard();
    const password = await screen.findByLabelText('New password');
    const rule = screen.getByText('Needed: At least 12 characters');
    expect(rule).toHaveAttribute('aria-live', 'polite');

    await userEvent.setup().type(password, 'Testtest-testtest-1A');

    expect(rule).toHaveTextContent('Met: At least 12 characters');
  });

  it('lets each of the three password fields show what was typed', async () => {
    renderAccountCard();
    const user = userEvent.setup();
    const label = (key: string) => i18n.t(`settings:account.${key}`);

    for (const key of ['currentPassword', 'newPassword', 'confirmPassword']) {
      const field = await screen.findByLabelText(label(key));
      expect(field).toHaveAttribute('type', 'password');
      await user.click(screen.getByRole('button', { name: `Show (${label(key)})` }));
      expect(field).toHaveAttribute('type', 'text');
    }
  });
});
