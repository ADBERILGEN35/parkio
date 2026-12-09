import { fireEvent, screen, waitFor } from '@testing-library/react';
import { http, HttpResponse } from 'msw';
import { describe, expect, it, vi } from 'vitest';
import { resetProductAnalyticsIdentity } from '@/services/productAnalytics';
import { API_BASE, server } from '@/test/server';
import { createTestAppRuntime, renderWithProviders } from '@/test/utils';
import { AccountSuspendedPage } from './AccountSuspendedPage';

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
});
