import type { AuthRoleName } from '@parkio/types';
import { http, HttpResponse } from 'msw';
import { screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { Route, Routes } from 'react-router-dom';
import { beforeEach, describe, expect, it } from 'vitest';
import { useLocaleStore } from '@/i18n/localeStore';
import { API_BASE, apiErrorBody, server } from '@/test/server';
import { renderWithProviders } from '@/test/utils';
import { ResetPasswordPage } from './ResetPasswordPage';

function renderPage(authRoles?: AuthRoleName[], entry = '/reset-password?token=reset-token-1') {
  return renderWithProviders(
    <Routes>
      <Route path="/reset-password" element={<ResetPasswordPage />} />
      <Route path="/login" element={<div>Login page</div>} />
    </Routes>,
    { authRoles, initialEntries: [entry] },
  );
}

/** The reset-link check (C12) answering with `status`, recording the bodies it was sent. */
function linkCheckAnswers(status: number, code?: string) {
  const bodies: unknown[] = [];
  server.use(
    http.post(`${API_BASE}/auth/reset-password/check`, async ({ request }) => {
      bodies.push(await request.json());
      return code
        ? HttpResponse.json(apiErrorBody(code, 'Refused', 'trace-check-1'), { status })
        : new HttpResponse(null, { status });
    }),
  );
  return bodies;
}

describe('ResetPasswordPage', () => {
  beforeEach(() => {
    linkCheckAnswers(204);
  });

  it('renders in the language of the reset link over a stored preference (CL-F21)', async () => {
    useLocaleStore.getState().setLocale('tr');

    renderPage(undefined, '/reset-password?token=reset-token-1&lang=en');

    expect(await screen.findByRole('heading', { name: 'Choose a new password' })).toBeInTheDocument();
    expect(useLocaleStore.getState().locale).toBe('en');
    expect(document.documentElement.lang).toBe('en');
  });

  // E2E-WA-12: each password field has its own control.
  it('shows each new password typed on request', async () => {
    renderPage();
    const user = userEvent.setup();
    const password = await screen.findByLabelText('New password');
    const confirmation = screen.getByLabelText('Confirm password');
    const showPassword = screen.getByRole('button', { name: 'Show (New password)' });
    const showConfirmation = screen.getByRole('button', { name: 'Show (Confirm password)' });

    expect(showPassword).toHaveAttribute('aria-controls', password.id);
    expect(showConfirmation).toHaveAttribute('aria-controls', confirmation.id);
    await user.click(showPassword);

    expect(password).toHaveAttribute('type', 'text');
    expect(confirmation).toHaveAttribute('type', 'password');
  });

  it('validates confirmation before submitting', async () => {
    renderPage();
    const user = userEvent.setup();

    await user.type(await screen.findByLabelText('New password'), 'FreshStrong123');
    await user.type(screen.getByLabelText('Confirm password'), 'FreshStrong124');
    await user.click(screen.getByRole('button', { name: /Reset password/ }));

    expect(await screen.findByText('Passwords do not match')).toBeInTheDocument();
  });

  it('resets password and redirects to login', async () => {
    let body: { token: string; newPassword: string } | null = null;
    server.use(
      http.post(`${API_BASE}/auth/reset-password`, async ({ request }) => {
        body = (await request.json()) as { token: string; newPassword: string };
        return new HttpResponse(null, { status: 204 });
      }),
    );

    const { runtime } = renderPage(['USER']);
    const user = userEvent.setup();
    await user.type(await screen.findByLabelText('New password'), 'FreshStrong123');
    await user.type(screen.getByLabelText('Confirm password'), 'FreshStrong123');
    await user.click(screen.getByRole('button', { name: /Reset password/ }));

    expect(await screen.findByText('Login page')).toBeInTheDocument();
    expect(body).toEqual({ token: 'reset-token-1', newPassword: 'FreshStrong123' });
    expect(runtime.authStore.getState().isAuthenticated).toBe(false);
  });

  it('explains a link without a token and points to a new one, instead of a dead form', async () => {
    renderPage(undefined, '/reset-password');

    expect(await screen.findByRole('heading', { name: 'This link cannot be used' })).toBeInTheDocument();
    expect(screen.getByText(/This password reset link is incomplete or invalid/)).toBeInTheDocument();
    expect(screen.queryByLabelText('New password')).not.toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Request a new link' })).toHaveAttribute('href', '/forgot-password');
  });

  it('says that a refused link is no longer valid and offers a new one', async () => {
    server.use(
      http.post(`${API_BASE}/auth/reset-password`, () =>
        HttpResponse.json(apiErrorBody('INVALID_RESET_TOKEN', 'Invalid token', 'trace-reset-1'), {
          status: 400,
        })),
    );

    renderPage();
    const user = userEvent.setup();
    await user.type(await screen.findByLabelText('New password'), 'FreshStrong123');
    await user.type(screen.getByLabelText('Confirm password'), 'FreshStrong123');
    await user.click(screen.getByRole('button', { name: /Reset password/ }));

    expect(await screen.findByText(/This password reset link is no longer valid/)).toBeInTheDocument();
    expect(screen.queryByLabelText('New password')).not.toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Request a new link' })).toHaveAttribute('href', '/forgot-password');
  });

  it('puts a server refusal of a weak password under the password field, without a diagnostic id', async () => {
    server.use(
      http.post(`${API_BASE}/auth/reset-password`, () =>
        HttpResponse.json(apiErrorBody('WEAK_PASSWORD', 'Weak password', 'trace-reset-2'), {
          status: 400,
        })),
    );

    renderPage();
    const user = userEvent.setup();
    await user.type(await screen.findByLabelText('New password'), 'FreshStrong123');
    await user.type(screen.getByLabelText('Confirm password'), 'FreshStrong123');
    await user.click(screen.getByRole('button', { name: /Reset password/ }));

    expect(
      await screen.findByText('This password was not accepted. Choose a longer or less predictable one.'),
    ).toBeInTheDocument();
    expect(screen.getByLabelText(/^New password/)).toHaveAttribute('aria-invalid', 'true');
    expect(screen.queryByText('Trace: trace-reset-2')).not.toBeInTheDocument();
  });

  // D-P22: the server refuses the account's current password as the new one, a few times per link.
  it('puts "choose a different password" under the password field, without a diagnostic id', async () => {
    server.use(
      http.post(`${API_BASE}/auth/reset-password`, () =>
        HttpResponse.json(apiErrorBody('PASSWORD_UNCHANGED', 'Password unchanged', 'trace-reset-3'), {
          status: 400,
        })),
    );

    renderPage();
    const user = userEvent.setup();
    await user.type(await screen.findByLabelText('New password'), 'FreshStrong123');
    await user.type(screen.getByLabelText('Confirm password'), 'FreshStrong123');
    await user.click(screen.getByRole('button', { name: /Reset password/ }));

    expect(
      await screen.findByText('The new password must be different from your current password.'),
    ).toBeInTheDocument();
    expect(screen.getByLabelText(/^New password/)).toHaveAttribute('aria-invalid', 'true');
    expect(screen.getByLabelText(/^New password/)).toHaveFocus();
    expect(screen.queryByText('Trace: trace-reset-3')).not.toBeInTheDocument();
    expect(screen.queryByText(/no longer valid/)).not.toBeInTheDocument();
  });

  describe('checks the link before the form (C12)', () => {
    it('explains a dead link at once, without the form', async () => {
      const bodies = linkCheckAnswers(400, 'INVALID_RESET_TOKEN');

      renderPage();

      expect(await screen.findByRole('heading', { name: 'This link cannot be used' })).toBeInTheDocument();
      expect(screen.getByText(/This password reset link is no longer valid/)).toBeInTheDocument();
      expect(screen.queryByLabelText('New password')).not.toBeInTheDocument();
      expect(screen.getByRole('link', { name: 'Request a new link' })).toHaveAttribute('href', '/forgot-password');
      // The token goes in the body, never in an address.
      expect(bodies).toEqual([{ token: 'reset-token-1' }]);
    });

    it('says it is checking, then shows the form for a link that can be used', async () => {
      let answer!: () => void;
      const answered = new Promise<void>((resolve) => {
        answer = resolve;
      });
      server.use(
        http.post(`${API_BASE}/auth/reset-password/check`, async () => {
          await answered;
          return new HttpResponse(null, { status: 204 });
        }),
      );

      renderPage();

      expect(await screen.findByRole('status')).toHaveTextContent('Checking your link…');
      expect(screen.queryByLabelText('New password')).not.toBeInTheDocument();
      answer();
      expect(await screen.findByLabelText('New password')).toBeInTheDocument();
      expect(screen.queryByText('Checking your link…')).not.toBeInTheDocument();
    });

    it.each([
      ['an older gateway that does not list the check', () =>
        HttpResponse.json(apiErrorBody('MISSING_TOKEN', 'Missing token', 'trace-check-2'), { status: 401 })],
      ['a server error', () =>
        HttpResponse.json(apiErrorBody('INTERNAL_ERROR', 'Boom', 'trace-check-3'), { status: 500 })],
      ['no connection', () => HttpResponse.error()],
    ])('shows the form when the check gets %s, and lets the reset decide', async (_answer, respond) => {
      server.use(http.post(`${API_BASE}/auth/reset-password/check`, respond));

      renderPage();

      expect(await screen.findByLabelText('New password')).toBeInTheDocument();
      expect(screen.queryByText(/no longer valid/)).not.toBeInTheDocument();
    });
  });
});
