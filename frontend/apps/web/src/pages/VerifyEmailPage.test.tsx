import { http, HttpResponse } from 'msw';
import type { User } from '@parkio/types';
import { act, configure, fireEvent, screen, waitFor } from '@testing-library/react';
import { Route, Routes } from 'react-router-dom';
import { describe, expect, it, vi } from 'vitest';
import { readStoredLocale } from '@/i18n/locale-storage';
import { useLocaleStore } from '@/i18n/localeStore';
import * as toast from '@/lib/toast';
import { API_BASE, apiErrorBody, server } from '@/test/server';
import { createTestAppRuntime, createTestQueryClient, renderWithProviders, withLocale } from '@/test/utils';
import { VerifyEmailPage } from './VerifyEmailPage';

const INVALID_LINK_EN =
  'This verification link is invalid, has expired or was already used. If you already verified your email, sign in. Otherwise, request a new link.';
const INVALID_LINK_TR =
  'Bu doğrulama bağlantısı geçersiz, süresi dolmuş veya daha önce kullanılmış. E-postanızı zaten doğruladıysanız giriş yapın; doğrulamadıysanız yeni bir bağlantı isteyin.';

const verifiedUser = {
  id: '6f9619ff-8b86-4d01-b42d-00cf4fc964ff',
  email: 'newcomer@parkio.dev',
  status: 'ACTIVE',
  roles: ['USER'],
};

function renderVerify(query: string) {
  const initialEntries = [`/verify-email${query}`];
  const runtime = createTestAppRuntime(createTestQueryClient(), initialEntries);
  // Counts calls when the page makes them, not when a request reaches the mock server.
  const verifyEmail = vi.spyOn(runtime.sdk.authApi, 'verifyEmail');
  const routes = (
    <Routes>
      <Route path="/verify-email" element={<VerifyEmailPage />} />
      <Route path="/login" element={<div>Login page stub</div>} />
      <Route path="/check-email" element={<div>Check email stub</div>} />
    </Routes>
  );
  renderWithProviders(routes, { initialEntries, runtime });
  return { verifyEmail };
}

/** The server spends a verification token on first use (CL-F35): later calls are rejected. */
function singleUseVerifyHandler() {
  let served = 0;
  server.use(
    http.post(`${API_BASE}/auth/verify-email`, () => {
      served += 1;
      return served === 1
        ? HttpResponse.json(verifiedUser)
        : HttpResponse.json(
            apiErrorBody('INVALID_VERIFICATION_TOKEN', 'Email verification token is invalid or expired.'),
            { status: 400 },
          );
    }),
  );
}

describe('VerifyEmailPage', () => {
  it('shows success when the token verifies', async () => {
    let body: Record<string, unknown> | null = null;
    server.use(
      http.post(`${API_BASE}/auth/verify-email`, async ({ request }) => {
        body = (await request.json()) as Record<string, unknown>;
        return HttpResponse.json(verifiedUser);
      }),
    );

    renderVerify('?token=valid-token');

    expect(await screen.findByText('Email verified')).toBeInTheDocument();
    expect(screen.getByText('Your account is ready for sign in.')).toBeInTheDocument();
    expect(body).toEqual({ token: 'valid-token' });
  });

  it('applies lang from the verification link before rendering copy', async () => {
    useLocaleStore.getState().setLocale('en');
    server.use(
      http.post(`${API_BASE}/auth/verify-email`, () => HttpResponse.json(verifiedUser)),
    );

    renderVerify('?token=valid-token&lang=tr');

    await waitFor(() => expect(useLocaleStore.getState().locale).toBe('tr'));
    expect(await screen.findByText('E-posta doğrulandı')).toBeInTheDocument();
  });

  it('sends the token once when the link switches the language', async () => {
    useLocaleStore.getState().setLocale('en');
    singleUseVerifyHandler();

    const { verifyEmail } = renderVerify('?token=valid-token&lang=tr');

    expect(await screen.findByText('E-posta doğrulandı')).toBeInTheDocument();
    expect(verifyEmail).toHaveBeenCalledTimes(1);
  });

  it('sends the token once when StrictMode re-runs effects', async () => {
    singleUseVerifyHandler();
    // The app renders under a root-level StrictMode (main.tsx). Only a root-level one re-runs
    // effects here; a StrictMode nested inside the test router does not.
    configure({ reactStrictMode: true });
    try {
      const { verifyEmail } = renderVerify('?token=valid-token');

      expect(await screen.findByText('Email verified')).toBeInTheDocument();
      expect(verifyEmail).toHaveBeenCalledTimes(1);
    } finally {
      configure({ reactStrictMode: false });
    }
  });

  it('shows failure when verification is rejected', async () => {
    server.use(
      http.post(`${API_BASE}/auth/verify-email`, () =>
        HttpResponse.json(
          apiErrorBody('INVALID_VERIFICATION_TOKEN', 'Email verification token is invalid or expired.'),
          { status: 400 },
        ),
      ),
    );

    renderVerify('?token=expired-token');

    expect(await screen.findAllByText(INVALID_LINK_EN)).not.toHaveLength(0);
    expect(screen.queryByText('Email verification token is invalid or expired.')).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Request a new link' })).toBeInTheDocument();
    // The check is over: the subtitle no longer says it is running.
    expect(screen.queryByText('Checking your link.')).not.toBeInTheDocument();
    expect(screen.getByText('This link could not verify your email.')).toBeInTheDocument();
  });

  it.each([
    ['a link that cannot be used', 'INVALID_VERIFICATION_TOKEN', 400],
    ['a server that is down', 'SERVICE_UNAVAILABLE', 503],
  ])('tells the failure once, on the page: %s', async (_failure, code, status) => {
    const showError = vi.spyOn(toast, 'showError').mockImplementation(() => undefined);
    server.use(
      http.post(`${API_BASE}/auth/verify-email`, () => HttpResponse.json(apiErrorBody(code, 'Refused.'), { status })),
    );

    renderVerify('?token=valid-token');

    expect(await screen.findByRole('alert')).toBeInTheDocument();
    expect(showError).not.toHaveBeenCalled();
  });

  it('offers sign-in for a link that was already used, in the link language', async () => {
    useLocaleStore.getState().setLocale('en');
    server.use(
      http.post(`${API_BASE}/auth/verify-email`, () =>
        HttpResponse.json(
          apiErrorBody('INVALID_VERIFICATION_TOKEN', 'Email verification token is invalid or expired.'),
          { status: 400 },
        ),
      ),
    );

    renderVerify('?token=spent-token&lang=tr');

    expect(await screen.findAllByText(INVALID_LINK_TR)).not.toHaveLength(0);
    fireEvent.click(screen.getByRole('button', { name: 'Giriş yap' }));
    expect(await screen.findByText('Login page stub')).toBeInTheDocument();
  });

  it('shows failure when token is missing', async () => {
    renderVerify('');

    expect(await screen.findByText(INVALID_LINK_EN)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Sign in' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Try again' })).not.toBeInTheDocument();
  });

  it('sends the same link again on request when verifying failed for the moment', async () => {
    const sent: unknown[] = [];
    server.use(
      http.post(`${API_BASE}/auth/verify-email`, async ({ request }) => {
        sent.push(await request.json());
        return sent.length === 1
          ? HttpResponse.json(apiErrorBody('SERVICE_UNAVAILABLE', 'Server message.'), { status: 503 })
          : HttpResponse.json(verifiedUser);
      }),
    );
    renderVerify('?token=valid-token');

    fireEvent.click(await screen.findByRole('button', { name: 'Try again' }));
    // The button is gone while the link is checked again: the keyboard goes on from the heading.
    expect(screen.queryByRole('button', { name: /Try again|Sign in/ })).not.toBeInTheDocument();
    expect(screen.getByRole('heading', { level: 1 })).toHaveFocus();

    expect(await screen.findByText('Email verified')).toBeInTheDocument();
    expect(sent).toEqual([{ token: 'valid-token' }, { token: 'valid-token' }]);
  });

  it('offers no further try once the server has refused the link itself', async () => {
    let calls = 0;
    server.use(
      http.post(`${API_BASE}/auth/verify-email`, () => {
        calls += 1;
        return calls === 1
          ? HttpResponse.json(apiErrorBody('SERVICE_UNAVAILABLE', 'Server message.'), { status: 503 })
          : HttpResponse.json(apiErrorBody('INVALID_VERIFICATION_TOKEN', 'Invalid or expired.'), { status: 400 });
      }),
    );
    renderVerify('?token=expired-token');

    fireEvent.click(await screen.findByRole('button', { name: 'Try again' }));

    expect(await screen.findByText(INVALID_LINK_EN)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Try again' })).not.toBeInTheDocument();
  });

  // A signed-in user's new tab or reload opens this page while the session restore is pending.
  it.each([
    ['ends signed in', false],
    ['ends signed out', true],
  ])('stores a link language only if the pending restore %s', async (_end, signedOut) => {
    server.use(http.post(`${API_BASE}/auth/verify-email`, () => HttpResponse.json(verifiedUser)));
    await withLocale('tr');
    useLocaleStore.setState({ locale: 'tr' });
    localStorage.clear();
    const entry = '/verify-email?token=valid-token&lang=en';
    const runtime = createTestAppRuntime(undefined, [entry], { bootstrapPending: true });
    renderWithProviders((
      <Routes>
        <Route path="/verify-email" element={<VerifyEmailPage />} />
      </Routes>
    ), { runtime, initialEntries: [entry] });
    await waitFor(() => expect(useLocaleStore.getState().locale).toBe('en'));
    expect(readStoredLocale()).toBeNull();

    act(() => {
      if (signedOut) {
        runtime.authStore.getState().endBootstrap();
      } else {
        runtime.authStore.getState().setSession('access-1', verifiedUser as User);
      }
    });

    expect(readStoredLocale()).toBe(signedOut ? 'en' : null);
  });
});
