import { screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { createTestAppRuntime, renderWithProviders } from '@/test/utils';
import { SessionRestorePendingPage } from './SessionRestorePendingPage';

const OUT_OF_REACH = /We need to reach the server to open your session/;
const SLOW = 'Opening your session is taking longer than usual. The server has not answered yet.';

function renderWaiting(failed: boolean) {
  const runtime = createTestAppRuntime(undefined, ['/profile'], { bootstrapPending: true });
  expect(runtime.authStore.getState().restorePending).toBe(false);
  runtime.authStore.getState().markRestorePending(failed);
  expect(runtime.authStore.getState()).toMatchObject({ restorePending: true, restoreFailed: failed });
  renderWithProviders(<SessionRestorePendingPage />, { runtime, initialEntries: ['/profile'] });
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
});
