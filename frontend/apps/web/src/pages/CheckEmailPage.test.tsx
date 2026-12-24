import { http, HttpResponse } from 'msw';
import { act, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { Route, Routes } from 'react-router-dom';
import type { User } from '@parkio/types';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import * as toast from '@/lib/toast';
import { API_BASE, apiErrorBody, server } from '@/test/server';
import { renderWithProviders, withLocale } from '@/test/utils';
import { CheckEmailPage } from './CheckEmailPage';

const CONDITIONAL_RESENT_EN =
  'If this address still needs verification, check your inbox for a link. If you already verified, sign in instead.';
const CONDITIONAL_RESENT_TR =
  'Bu adres hâlâ doğrulanmayı bekliyorsa gelen kutunuzdaki bağlantıyı kontrol edin. Zaten doğruladıysanız giriş yapın.';

const otherDriver: User = {
  id: '0b8f6c3a-0000-4000-8000-0000000000e2',
  email: 'second-driver@parkio.dev',
  status: 'ACTIVE',
  roles: ['USER'],
};

function renderCheckEmail(
  entry: string | { pathname: string; state?: unknown } = {
    pathname: '/check-email',
    state: { email: 'verified@parkio.dev' },
  },
) {
  return renderWithProviders(
    <Routes>
      <Route path="/check-email" element={<CheckEmailPage />} />
      <Route path="/login" element={<div>Login stub</div>} />
      <Route path="/register" element={<div>Register stub</div>} />
    </Routes>,
    { initialEntries: [entry] },
  );
}

/**
 * Which mail a registration sends depends on the address: a verification link, a link to choose a
 * password (an unverified address registered again), or a note without a link (an address that has an
 * account). The page is the same for all three, so its text must be true for each and hint at none.
 */
describe('CheckEmailPage after a registration', () => {
  it.each([
    [
      'tr',
      'Giriş yapmadan önce bir adım kaldı.',
      'Girdiğiniz adrese bir e-posta gönderdik. Devam etmek için e-postada yazanları izleyin.',
    ],
    [
      'en',
      'One more step before you sign in.',
      'We sent an email to the address you entered. Follow the instructions in it to continue.',
    ],
  ] as const)('says that an e-mail was sent, not which one (%s)', async (locale, subtitle, body) => {
    await withLocale(locale);
    renderCheckEmail();

    expect(await screen.findByText(body)).toBeInTheDocument();
    expect(screen.getByText(subtitle)).toBeInTheDocument();
    const text = document.body.textContent ?? '';
    expect(text).not.toMatch(/doğrulama bağlantısı|verification link|bağlantı|\blink\b/i);
    expect(text).not.toMatch(/hesap varsa|has an account|parola|şifre|password/i);
  });

  // The verification link lives 24 hours, the link to choose a password one: "at most" is true for both.
  it.each([
    [
      'tr',
      'Birkaç dakika içinde gelmezse spam klasörüne bakın. E-posta en çok 24 saat geçerlidir.',
      'Yanlış adres mi?',
      'Değiştir',
    ],
    [
      'en',
      'If it does not arrive in a few minutes, look in your spam folder. The email is valid for at most 24 hours.',
      'Wrong address?',
      'Change it',
    ],
  ] as const)(
    'names the spam folder, the validity and the way back for a wrong address (%s, PG-6)',
    async (locale, hint, question, change) => {
      await withLocale(locale);
      renderCheckEmail('/check-email');

      expect(await screen.findByText(hint)).toBeInTheDocument();
      const way = screen.getByRole('link', { name: change });
      expect(way.closest('p')).toHaveTextContent(`${question} ${change}`);
      // Without a form behind it (a direct visit) the way leads to a new one.
      expect(way).toHaveAttribute('href', '/register');
      await userEvent.setup().click(way);
      expect(await screen.findByText('Register stub')).toBeInTheDocument();
    },
  );
});

/**
 * auth-service sends one mail per address in five minutes and answers a request inside them like a
 * sent one, so only the page can say that nothing goes out.
 */
describe('CheckEmailPage inside the pause between two e-mails (PG-6)', () => {
  const START = new Date('2026-12-24T09:00:00Z').getTime();
  let calls: string[];

  beforeEach(async () => {
    // Only Date is faked: timers, user-event and MSW keep real time.
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(START);
    calls = [];
    server.use(
      http.post(`${API_BASE}/auth/resend-verification`, async ({ request }) => {
        calls.push(((await request.json()) as { email: string }).email);
        return new HttpResponse(null, { status: 202 });
      }),
    );
    await withLocale('en');
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('says how long to wait instead of asking the server again', async () => {
    renderCheckEmail();
    const user = userEvent.setup();
    const button = await screen.findByRole('button', { name: 'Resend the email' });
    await user.click(button);
    expect(await screen.findByText(CONDITIONAL_RESENT_EN)).toBeInTheDocument();

    vi.setSystemTime(START + 60_000);
    await user.click(button);
    expect(await screen.findByRole('alert')).toHaveTextContent(
      'You just asked for an email to this address. Wait 4 minutes before trying again.',
    );
    expect(screen.queryByText(CONDITIONAL_RESENT_EN)).not.toBeInTheDocument();

    vi.setSystemTime(START + 5 * 60_000 - 20_000);
    await user.click(button);
    expect(await screen.findByRole('alert')).toHaveTextContent('Wait 20 seconds before trying again.');
    expect(calls).toEqual(['verified@parkio.dev']);

    vi.setSystemTime(START + 5 * 60_000);
    await user.click(button);
    expect(await screen.findByText(CONDITIONAL_RESENT_EN)).toBeInTheDocument();
    expect(calls).toEqual(['verified@parkio.dev', 'verified@parkio.dev']);
  });

  it('counts the pause per address, however it is written', async () => {
    renderCheckEmail();
    const user = userEvent.setup();
    const email = await screen.findByLabelText('Email');
    const button = screen.getByRole('button', { name: 'Resend the email' });
    await user.click(button);
    expect(await screen.findByText(CONDITIONAL_RESENT_EN)).toBeInTheDocument();

    await user.clear(email);
    await user.type(email, 'other@parkio.dev');
    await user.click(button);
    await waitFor(() => expect(calls).toEqual(['verified@parkio.dev', 'other@parkio.dev']));

    await user.clear(email);
    await user.type(email, ' Verified@Parkio.dev ');
    await user.click(button);
    expect(await screen.findByRole('alert')).toHaveTextContent('Wait 5 minutes before trying again.');
    expect(calls).toHaveLength(2);
  });

  it('starts no pause when the server refused the request', async () => {
    let refused = 0;
    server.use(
      http.post(
        `${API_BASE}/auth/resend-verification`,
        () => {
          refused += 1;
          return HttpResponse.json(apiErrorBody('EMAIL_DELIVERY_UNAVAILABLE', 'No.'), { status: 503 });
        },
        { once: true },
      ),
    );
    renderCheckEmail();
    const user = userEvent.setup();
    const button = await screen.findByRole('button', { name: 'Resend the email' });
    await user.click(button);
    expect(await screen.findByRole('alert')).toBeInTheDocument();
    expect(refused).toBe(1);

    await user.click(button);
    expect(await screen.findByText(CONDITIONAL_RESENT_EN)).toBeInTheDocument();
    expect(calls).toHaveLength(1);
  });
});

describe('CheckEmailPage resend feedback', () => {
  it('shows enumeration-safe conditional copy after accepted resend (EN)', async () => {
    let calls = 0;
    server.use(
      http.post(`${API_BASE}/auth/resend-verification`, async () => {
        calls += 1;
        return new HttpResponse(null, { status: 202 });
      }),
    );

    await withLocale('en');
    renderCheckEmail();
    const user = userEvent.setup();
    await user.click(screen.getByRole('button', { name: 'Resend the email' }));

    await waitFor(() => expect(calls).toBe(1));
    expect(screen.getByText(CONDITIONAL_RESENT_EN)).toBeInTheDocument();
    expect(screen.queryByText(/Verification email sent/i)).not.toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Sign in' })).toHaveAttribute('href', '/login');
  });

  it('shows enumeration-safe conditional copy after accepted resend (TR)', async () => {
    server.use(
      http.post(`${API_BASE}/auth/resend-verification`, () => new HttpResponse(null, { status: 202 })),
    );

    await withLocale('tr');
    renderCheckEmail({ pathname: '/check-email', state: { email: 'verified@parkio.dev' } });
    const user = userEvent.setup();
    await user.click(await screen.findByRole('button', { name: 'E-postayı yeniden gönder' }));

    expect(await screen.findByText(CONDITIONAL_RESENT_TR)).toBeInTheDocument();
    expect(screen.queryByText(/gönderildi/i)).not.toBeInTheDocument();
  });
});

describe('CheckEmailPage left before the answer', () => {
  it.each([
    ['a success', 202, false, [CONDITIONAL_RESENT_EN]],
    ['a failure', 503, false, ['Email cannot be sent right now. Please try again later.']],
    ['a success', 202, true, []],
    ['a failure', 503, true, []],
  ])('tells %s (%i) to its sender, not to somebody who has signed in since (%s)', async (_what, status, signedInSince, told) => {
    const says: string[] = [];
    vi.spyOn(toast, 'showSuccess').mockImplementation((message) => void says.push(message));
    vi.spyOn(toast, 'showError').mockImplementation((message) => void says.push(message));
    let answer!: () => void;
    const held = new Promise<void>((resolve) => (answer = resolve));
    server.use(
      http.post(`${API_BASE}/auth/resend-verification`, async () => {
        await held;
        return status === 202
          ? new HttpResponse(null, { status })
          : HttpResponse.json(apiErrorBody('EMAIL_DELIVERY_UNAVAILABLE', 'No.'), { status });
      }),
    );
    await withLocale('en');
    const { runtime } = renderCheckEmail();
    await userEvent.setup().click(await screen.findByRole('button', { name: 'Resend the email' }));

    await act(async () => {
      if (signedInSince) runtime.authStore.getState().setSession('other-access-token', otherDriver);
      await runtime.router.navigate('/login');
    });
    answer();

    await act(() => new Promise((resolve) => setTimeout(resolve, 100)));
    expect(says).toEqual(told);
  });
});

describe('CheckEmailPage address handling (CL-F39.1)', () => {
  it('prefills the address passed in navigation state', async () => {
    await withLocale('en');
    renderCheckEmail({ pathname: '/check-email', state: { email: 'state@parkio.dev' } });

    expect(await screen.findByLabelText('Email')).toHaveValue('state@parkio.dev');
  });

  it('does not take an address from the query string', async () => {
    await withLocale('en');
    renderCheckEmail('/check-email?email=leak@parkio.dev');

    expect(await screen.findByLabelText('Email')).toHaveValue('');
  });

  it('starts empty on a direct visit and resends only after an address is typed', async () => {
    let body: Record<string, unknown> | null = null;
    server.use(
      http.post(`${API_BASE}/auth/resend-verification`, async ({ request }) => {
        body = (await request.json()) as Record<string, unknown>;
        return new HttpResponse(null, { status: 202 });
      }),
    );

    await withLocale('en');
    renderCheckEmail('/check-email');
    const user = userEvent.setup();
    const button = await screen.findByRole('button', { name: 'Resend the email' });

    expect(screen.getByLabelText('Email')).toHaveValue('');
    expect(button).toBeDisabled();
    await user.type(screen.getByLabelText('Email'), 'typed@parkio.dev');
    await user.click(button);

    await waitFor(() => expect(body).toEqual({ email: 'typed@parkio.dev', locale: 'en' }));
  });

  it('sends an address that arrived with spaces around it', async () => {
    let body: unknown;
    server.use(
      http.post(`${API_BASE}/auth/resend-verification`, async ({ request }) => {
        body = await request.json();
        return new HttpResponse(null, { status: 202 });
      }),
    );
    await withLocale('en');
    renderCheckEmail({ pathname: '/check-email', state: { email: ' verified@parkio.dev ' } });

    await userEvent.setup().click(await screen.findByRole('button', { name: 'Resend the email' }));

    await waitFor(() => expect(body).toEqual({ email: 'verified@parkio.dev', locale: 'en' }));
  });

  it.each([
    ['success', 202, CONDITIONAL_RESENT_EN],
    ['error', 429, /Too many/],
  ])('takes the %s away when the next address is malformed', async (_outcome, status, text) => {
    server.use(
      http.post(`${API_BASE}/auth/resend-verification`, () =>
        status === 202
          ? new HttpResponse(null, { status })
          : HttpResponse.json(apiErrorBody('RATE_LIMITED', 'Slow down.'), { status }),
      ),
    );
    await withLocale('en');
    renderCheckEmail();
    const user = userEvent.setup();
    await user.click(await screen.findByRole('button', { name: 'Resend the email' }));
    expect(await screen.findByText(text)).toBeInTheDocument();

    const email = screen.getByLabelText('Email');
    await user.clear(email);
    await user.type(email, 'ali@');
    await user.click(screen.getByRole('button', { name: 'Resend the email' }));

    await waitFor(() => expect(email).toHaveAccessibleDescription('Enter a valid email'));
    expect(screen.queryByText(text)).not.toBeInTheDocument();
  });

  it.each(['ali@', 'a@b'])('names a malformed address (%s) at its field and sends nothing', async (address) => {
    let calls = 0;
    server.use(
      http.post(`${API_BASE}/auth/resend-verification`, () => {
        calls += 1;
        return new HttpResponse(null, { status: 202 });
      }),
    );
    await withLocale('en');
    renderCheckEmail('/check-email');
    const user = userEvent.setup();
    const email = await screen.findByLabelText<HTMLInputElement>('Email');
    // The browser would refuse it in a bubble of its own, in its own language.
    expect(email.form).toHaveProperty('noValidate', true);
    await user.type(email, address);
    await user.click(screen.getByRole('button', { name: 'Resend the email' }));

    await waitFor(() => expect(email).toHaveAccessibleDescription('Enter a valid email'));
    expect(email).toHaveFocus();
    expect(calls).toBe(0);

    await user.clear(email);
    await user.type(email, ' typed@parkio.dev ');
    expect(email).not.toHaveAccessibleDescription();
    await user.click(screen.getByRole('button', { name: 'Resend the email' }));
    await waitFor(() => expect(calls).toBe(1));
  });
});
