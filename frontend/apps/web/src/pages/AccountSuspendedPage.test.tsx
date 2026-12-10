import { fireEvent, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';
import { describe, expect, it, vi } from 'vitest';
import { resetProductAnalyticsIdentity } from '@/services/productAnalytics';
import { API_BASE, apiErrorBody, server } from '@/test/server';
import { createTestAppRuntime, renderWithProviders } from '@/test/utils';
import { AccountSuspendedPage } from './AccountSuspendedPage';

function renderSuspendedPage() {
  const runtime = createTestAppRuntime(undefined, ['/'], { bootstrapPending: true });
  runtime.authStore.getState().markAccountRestricted('ACCOUNT_NOT_ACTIVE');
  renderWithProviders(<AccountSuspendedPage />, { runtime });
  return runtime;
}

vi.mock('@/services/productAnalytics', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/services/productAnalytics')>()),
  resetProductAnalyticsIdentity: vi.fn(async () => undefined),
}));

describe('AccountSuspendedPage', () => {
  it('resets the analytics identity once on sign-out, though the store holds no user', async () => {
    const runtime = createTestAppRuntime(undefined, ['/'], { bootstrapPending: true });
    runtime.authStore.getState().markAccountRestricted('ACCOUNT_NOT_ACTIVE');
    expect(runtime.authStore.getState()).toMatchObject({ lifecycle: 'account-restricted', user: null });
    renderWithProviders(<AccountSuspendedPage />, { runtime });

    server.use(http.post(`${API_BASE}/auth/logout`, () => new HttpResponse(null, { status: 204 })));
    fireEvent.click(await screen.findByRole('button', { name: 'Sign out' }));

    await waitFor(() => expect(runtime.authStore.getState().lifecycle).toBe('anonymous'));
    expect(resetProductAnalyticsIdentity).toHaveBeenCalledTimes(1);
  });

  it('says what happened, names the contact address and offers the appeal', async () => {
    renderSuspendedPage();

    expect(screen.getByRole('heading', { name: 'Your account is not active' })).toBeInTheDocument();
    expect(
      screen.getByText('Your account has been suspended, so Parkio is unavailable right now.'),
    ).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'info@parkio.dev' })).toHaveAttribute(
      'href',
      'mailto:info@parkio.dev',
    );
    // The appeal is loaded with the page's own file, after the page itself is shown.
    expect(await screen.findByRole('button', { name: 'Show the decision' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Sign out' })).toBeInTheDocument();
  });

  it('signs out when an account that is active again goes to sign-in', async () => {
    const user = userEvent.setup();
    server.use(
      http.post(`${API_BASE}/auth/appeal-session`, () =>
        HttpResponse.json(apiErrorBody('ACCOUNT_NOT_SUSPENDED', 'Not suspended.'), { status: 409 }),
      ),
      http.post(`${API_BASE}/auth/logout`, () => new HttpResponse(null, { status: 204 })),
    );
    const runtime = renderSuspendedPage();

    await user.type(await screen.findByLabelText('Email'), 'appeal@example.test');
    await user.type(screen.getByLabelText('Password'), 'Testtest-testtest-1A');
    await user.click(screen.getByRole('button', { name: 'Show the decision' }));
    await user.click(await screen.findByRole('button', { name: 'Sign in' }));

    await waitFor(() => expect(runtime.authStore.getState().lifecycle).toBe('anonymous'));
  });
});
