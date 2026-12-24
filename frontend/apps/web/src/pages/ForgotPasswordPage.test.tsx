import { http, HttpResponse } from 'msw';
import { act, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { Route, Routes } from 'react-router-dom';
import type { User } from '@parkio/types';
import { afterEach, describe, expect, it, vi } from 'vitest';
import * as toast from '@/lib/toast';
import { API_BASE, apiErrorBody, server } from '@/test/server';
import { renderWithProviders, withLocale } from '@/test/utils';
import { ForgotPasswordPage } from './ForgotPasswordPage';

const otherDriver: User = {
  id: '0b8f6c3a-0000-4000-8000-0000000000e2',
  email: 'second-driver@parkio.dev',
  status: 'ACTIVE',
  roles: ['USER'],
};

function renderPage() {
  return renderWithProviders(
    <Routes>
      <Route path="/forgot-password" element={<ForgotPasswordPage />} />
      <Route path="/login" element={<div>Login stub</div>} />
    </Routes>,
    { initialEntries: ['/forgot-password'] },
  );
}

afterEach(() => {
  vi.useRealTimers();
});

describe('ForgotPasswordPage', () => {
  it('submits email and shows the generic success message', async () => {
    let requestedEmail = '';
    server.use(
      http.post(`${API_BASE}/auth/forgot-password`, async ({ request }) => {
        requestedEmail = ((await request.json()) as { email: string }).email;
        return new HttpResponse(null, { status: 200 });
      }),
    );

    renderPage();
    const user = userEvent.setup();
    await user.type(screen.getByLabelText('Email'), 'tester@parkio.dev');
    await user.click(screen.getByRole('button', { name: /Send instructions/ }));

    expect(await screen.findByText('If an account exists, we sent password reset instructions.')).toBeInTheDocument();
    expect(requestedEmail).toBe('tester@parkio.dev');
  });

  it.each([
    ['a success', 200, false, ['If an account exists, we sent password reset instructions.']],
    ['a failure', 503, false, ['Email cannot be sent right now. Please try again later.']],
    ['a success', 200, true, []],
    ['a failure', 503, true, []],
  ])('tells %s (%i) after the page was left to its sender, not to somebody who has signed in since (%s)', async (_what, status, signedInSince, told) => {
    const says: string[] = [];
    vi.spyOn(toast, 'showSuccess').mockImplementation((message) => void says.push(message));
    vi.spyOn(toast, 'showError').mockImplementation((message) => void says.push(message));
    let answer!: () => void;
    const held = new Promise<void>((resolve) => (answer = resolve));
    server.use(
      http.post(`${API_BASE}/auth/forgot-password`, async () => {
        await held;
        return status === 200
          ? new HttpResponse(null, { status })
          : HttpResponse.json(apiErrorBody('EMAIL_DELIVERY_UNAVAILABLE', 'No.'), { status });
      }),
    );
    const { runtime } = renderPage();
    const user = userEvent.setup();
    await user.type(screen.getByLabelText('Email'), 'tester@parkio.dev');
    await user.click(screen.getByRole('button', { name: /Send instructions/ }));

    await act(async () => {
      if (signedInSince) runtime.authStore.getState().setSession('other-access-token', otherDriver);
      await runtime.router.navigate('/login');
    });
    answer();

    await act(() => new Promise((resolve) => setTimeout(resolve, 100)));
    expect(says).toEqual(told);
  });

  it('takes the success of an earlier attempt away when the next one fails', async () => {
    let calls = 0;
    server.use(
      http.post(`${API_BASE}/auth/forgot-password`, () => {
        calls += 1;
        return calls === 1
          ? new HttpResponse(null, { status: 200 })
          : HttpResponse.json(apiErrorBody('RATE_LIMITED', 'Slow down.'), { status: 429 });
      }),
    );
    renderPage();
    const user = userEvent.setup();
    await user.type(screen.getByLabelText('Email'), 'tester@parkio.dev');
    await user.click(screen.getByRole('button', { name: /Send instructions/ }));
    expect(await screen.findByText(/If an account exists/)).toBeInTheDocument();

    // Another address: the same one has to wait for five minutes (PG-6).
    await user.type(screen.getByLabelText('Email'), '.tr');
    await user.click(screen.getByRole('button', { name: /Send instructions/ }));

    expect(await screen.findByRole('alert')).toBeInTheDocument();
    expect(screen.queryByText(/If an account exists/)).not.toBeInTheDocument();
  });

  it.each([
    [
      'tr',
      'E-posta',
      /Bağlantı gönder/,
      'Bağlantı 1 saat geçerlidir. Birkaç dakika içinde gelmezse spam klasörüne bakın.',
    ],
    [
      'en',
      'Email',
      /Send instructions/,
      'The link is valid for 1 hour. If it does not arrive in a few minutes, look in your spam folder.',
    ],
  ] as const)('says how long the link lives and where it may have landed (%s, PG-6)', async (locale, label, submit, hint) => {
    server.use(http.post(`${API_BASE}/auth/forgot-password`, () => new HttpResponse(null, { status: 200 })));
    await withLocale(locale);
    renderPage();
    const user = userEvent.setup();
    expect(screen.queryByText(hint)).not.toBeInTheDocument();
    await user.type(await screen.findByLabelText(label), 'tester@parkio.dev');
    await user.click(screen.getByRole('button', { name: submit }));

    expect(await screen.findByText(hint)).toBeInTheDocument();
  });

  // The server answers a request inside the pause like a sent one, so only the page can say it.
  it('says how long to wait when the same address is sent again too soon (PG-6)', async () => {
    let calls = 0;
    server.use(
      http.post(`${API_BASE}/auth/forgot-password`, () => {
        calls += 1;
        return new HttpResponse(null, { status: 200 });
      }),
    );
    vi.useFakeTimers({ toFake: ['Date'] });
    const start = new Date('2026-12-24T09:00:00Z').getTime();
    vi.setSystemTime(start);
    renderPage();
    const user = userEvent.setup();
    const button = screen.getByRole('button', { name: /Send instructions/ });
    await user.type(screen.getByLabelText('Email'), 'tester@parkio.dev');
    await user.click(button);
    expect(await screen.findByText(/If an account exists/)).toBeInTheDocument();

    vi.setSystemTime(start + 2 * 60_000);
    await user.click(button);
    expect(await screen.findByRole('alert')).toHaveTextContent(
      'You just asked for an email to this address. Wait 3 minutes before trying again.',
    );
    expect(screen.queryByText(/If an account exists/)).not.toBeInTheDocument();
    expect(calls).toBe(1);

    vi.setSystemTime(start + 5 * 60_000);
    await user.click(button);
    expect(await screen.findByText(/If an account exists/)).toBeInTheDocument();
    expect(calls).toBe(2);
  });

  it('takes the success away when the next address is malformed', async () => {
    server.use(http.post(`${API_BASE}/auth/forgot-password`, () => new HttpResponse(null, { status: 200 })));
    renderPage();
    const user = userEvent.setup();
    const email = screen.getByLabelText('Email');
    await user.type(email, 'tester@parkio.dev');
    await user.click(screen.getByRole('button', { name: /Send instructions/ }));
    expect(await screen.findByText(/If an account exists/)).toBeInTheDocument();

    await user.clear(email);
    await user.type(email, 'ali@');
    await user.click(screen.getByRole('button', { name: /Send instructions/ }));

    await waitFor(() => expect(email).toHaveAccessibleDescription('Enter a valid email'));
    expect(screen.queryByText(/If an account exists/)).not.toBeInTheDocument();
  });

  it('checks the address itself instead of leaving it to the browser and its language', async () => {
    let calls = 0;
    server.use(
      http.post(`${API_BASE}/auth/forgot-password`, () => {
        calls += 1;
        return new HttpResponse(null, { status: 200 });
      }),
    );
    renderPage();
    const user = userEvent.setup();
    const email = screen.getByLabelText<HTMLInputElement>('Email');
    await user.type(email, 'ali@');
    expect(email.form).toHaveProperty('noValidate', true);
    await user.click(screen.getByRole('button', { name: /Send instructions/ }));

    await waitFor(() => expect(email).toHaveAccessibleDescription('Enter a valid email'));
    expect(calls).toBe(0);
  });
});
