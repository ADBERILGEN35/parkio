import type { AuthRoleName } from '@parkio/types';
import { http, HttpResponse } from 'msw';
import { act, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { Route, Routes } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useLocaleStore } from '@/i18n/localeStore';
import * as toast from '@/lib/toast';
import { API_BASE, apiErrorBody, server } from '@/test/server';
import { renderWithProviders } from '@/test/utils';
import { ResetPasswordPage } from './ResetPasswordPage';

function renderPage(authRoles?: AuthRoleName[], entry = '/reset-password?token=reset-token-1') {
  return renderWithProviders(
    <Routes>
      <Route path="/reset-password" element={<ResetPasswordPage />} />
      <Route path="/login" element={<div>Login page</div>} />
      <Route path="/map" element={<div>Map page</div>} />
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

  // Its line turned green while typing, and only the sign-up form also said so (AY-25).
  it('announces a password rule as soon as it is met', async () => {
    renderPage();
    const password = await screen.findByLabelText('New password');
    const rule = screen.getByText('Needed: At least 12 characters');
    expect(rule).toHaveAttribute('aria-live', 'polite');

    await userEvent.setup().type(password, 'Testtest-testtest-1A');

    expect(rule).toHaveTextContent('Met: At least 12 characters');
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
      http.post(`${API_BASE}/auth/logout`, () => new HttpResponse(null, { status: 204 })),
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

  it('names the way to a new link under the form as it does for a link that is no longer valid', async () => {
    renderPage();

    await screen.findByLabelText('New password');
    expect(screen.getByRole('link', { name: 'Request a new link' })).toHaveAttribute('href', '/forgot-password');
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

  it.each([
    ['a proxy that lost the server', () => new HttpResponse('<html>Bad gateway</html>', { status: 502 })],
    [
      'the gateway that lost the service',
      () => HttpResponse.json(apiErrorBody('SERVICE_UNAVAILABLE', 'down'), { status: 503 }),
    ],
    [
      'the gateway that gave up waiting',
      () => HttpResponse.json(apiErrorBody('SERVICE_UNAVAILABLE', 'down'), { status: 504 }),
    ],
  ])('says that the password may have changed after an answer of %s', async (_case, answer) => {
    server.use(http.post(`${API_BASE}/auth/reset-password`, answer));
    renderPage();
    const user = userEvent.setup();
    await user.type(await screen.findByLabelText('New password'), 'FreshStrong123');
    await user.type(screen.getByLabelText('Confirm password'), 'FreshStrong123');

    await user.click(screen.getByRole('button', { name: /Reset password/ }));

    expect(await screen.findByText(/Your password may have changed: try signing in with the new password first/)).toBeInTheDocument();
  });

  // The visitor can leave the page while the server is still at it.
  describe('answered late', () => {
    const nextUser = {
      id: '0f4af9c8-92db-49b1-bb3e-e1e09f727c91',
      email: 'other@parkio.dev',
      status: 'ACTIVE',
      roles: ['USER'],
    };
    let signOutsAsked: number;
    let toldOtherTabs: ReturnType<typeof vi.spyOn>;

    beforeEach(() => {
      signOutsAsked = 0;
      toldOtherTabs = vi.spyOn(BroadcastChannel.prototype, 'postMessage').mockImplementation(() => undefined);
      vi.spyOn(toast, 'showSuccess').mockImplementation(() => undefined);
      vi.spyOn(toast, 'showError').mockImplementation(() => undefined);
      server.use(
        http.post(`${API_BASE}/auth/logout`, () => {
          signOutsAsked += 1;
          return HttpResponse.json({ revoked: true });
        }),
      );
    });
    afterEach(() => {
      vi.restoreAllMocks();
    });

    const done = () => new HttpResponse(null, { status: 204 });
    const failed = () => HttpResponse.json(apiErrorBody('SERVICE_UNAVAILABLE', 'down'), { status: 503 });

    /** Sends the reset from a tab that holds no session, as a link opens it. `answer` waits for the returned function. */
    async function sendReset(answer: () => Response) {
      let release!: () => void;
      const released = new Promise<void>((resolve) => {
        release = resolve;
      });
      const sent = vi.fn();
      server.use(
        http.post(`${API_BASE}/auth/reset-password`, async () => {
          sent();
          await released;
          return answer();
        }),
      );
      const { runtime } = renderPage();
      await act(async () => {
        await runtime.authSession.bootstrap('public');
      });
      const user = userEvent.setup();
      await user.type(await screen.findByLabelText('New password'), 'FreshStrong123');
      await user.type(screen.getByLabelText('Confirm password'), 'FreshStrong123');
      await user.click(screen.getByRole('button', { name: /Reset password/ }));
      await waitFor(() => expect(sent).toHaveBeenCalledTimes(1));
      const answerNow = async () => {
        release();
        await new Promise((resolve) => setTimeout(resolve, 200));
      };
      return { runtime, answerNow };
    }

    it.each([
      ['done', done],
      ['failed', failed],
    ])('leaves an account that has signed in here since where it is, and says nothing: %s', async (_answered, answer) => {
      const { runtime, answerNow } = await sendReset(answer);
      await act(async () => {
        await runtime.authSession.signIn(async () => ({ accessToken: 'other-access-token', user: nextUser }) as never);
        await runtime.router.navigate('/map');
      });

      await answerNow();

      expect.soft(runtime.authStore.getState().user?.id).toBe(nextUser.id);
      expect.soft(runtime.authStore.getState().accessToken).toBe('other-access-token');
      expect.soft(runtime.router.state.location.pathname).toBe('/map');
      expect.soft(toldOtherTabs).not.toHaveBeenCalled();
      expect.soft(signOutsAsked).toBe(0);
      expect.soft(toast.showSuccess).not.toHaveBeenCalled();
      expect.soft(toast.showError).not.toHaveBeenCalled();
    });

    // This tab cannot know whose link it was, nor who is signed in in the others.
    it('goes to sign-in and says so when nobody is signed in here, and leaves the other tabs alone', async () => {
      const { runtime, answerNow } = await sendReset(done);
      await act(async () => {
        await runtime.router.navigate('/map');
      });

      await answerNow();

      expect(toast.showSuccess).toHaveBeenCalledTimes(1);
      expect(`${runtime.router.state.location.pathname}${runtime.router.state.location.search}`).toBe(
        '/login?passwordReset=success',
      );
      expect(toldOtherTabs).not.toHaveBeenCalled();
      expect(signOutsAsked).toBe(0);
    });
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
