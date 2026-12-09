import { fireEvent, screen, waitFor } from '@testing-library/react';
import { http, HttpResponse } from 'msw';
import { describe, expect, it, vi } from 'vitest';
import { resetProductAnalyticsIdentity } from '@/services/productAnalytics';
import { API_BASE, server } from '@/test/server';
import { createTestAppRuntime, renderWithProviders } from '@/test/utils';
import { SessionRestorePendingPage } from './SessionRestorePendingPage';

vi.mock('@/services/productAnalytics', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/services/productAnalytics')>()),
  resetProductAnalyticsIdentity: vi.fn(async () => undefined),
}));

const OUT_OF_REACH = /We need to reach the server to open your session/;
const SLOW = 'Opening your session is taking longer than usual. The server has not answered yet.';

function renderWaiting(failed: boolean) {
  const runtime = createTestAppRuntime(undefined, ['/profile'], { bootstrapPending: true });
  expect(runtime.authStore.getState().restorePending).toBe(false);
  runtime.authStore.getState().markRestorePending(failed);
  expect(runtime.authStore.getState()).toMatchObject({ restorePending: true, restoreFailed: failed });
  renderWithProviders(<SessionRestorePendingPage />, { runtime, initialEntries: ['/profile'] });
  return runtime;
}

describe('SessionRestorePendingPage', () => {
  it('does not call a restore that is only slow a failure', async () => {
    renderWaiting(false);

    expect(await screen.findByText(SLOW)).toBeInTheDocument();
    expect(screen.queryByText(OUT_OF_REACH)).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Try again' })).toBeInTheDocument();
  });

  it('says the server is out of reach once the restore failed', async () => {
    renderWaiting(true);

    expect(await screen.findByText(OUT_OF_REACH)).toBeInTheDocument();
    expect(screen.queryByText(SLOW)).not.toBeInTheDocument();
  });
  it('resets the analytics identity once when the visitor signs out meanwhile', async () => {
    vi.mocked(resetProductAnalyticsIdentity).mockClear();
    const runtime = renderWaiting(true);
    expect(runtime.authStore.getState().user).toBeNull();

    server.use(http.post(`${API_BASE}/auth/logout`, () => new HttpResponse(null, { status: 204 })));
    fireEvent.click(await screen.findByRole('button', { name: 'Sign out' }));

    await waitFor(() => expect(runtime.authStore.getState().lifecycle).toBe('anonymous'));
    expect(resetProductAnalyticsIdentity).toHaveBeenCalledTimes(1);
  });
});
