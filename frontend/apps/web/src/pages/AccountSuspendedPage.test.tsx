import { act, screen, waitFor } from '@testing-library/react';
import { useEffect } from 'react';
import { describe, expect, it } from 'vitest';
import { renderWithProviders, withLocale } from '@/test/utils';
import { AccountSuspendedPage } from './AccountSuspendedPage';

/** Sets a route title the way the app shell does: in an effect of a component above the page. */
function RouteTitle({ children }: { children: React.ReactNode }) {
  useEffect(() => {
    document.title = 'Parkio — Map';
  }, []);
  return <>{children}</>;
}

describe('AccountSuspendedPage', () => {
  it('gives the tab its own title instead of the route it replaced', async () => {
    renderWithProviders(
      <RouteTitle>
        <AccountSuspendedPage />
      </RouteTitle>,
    );

    expect(await screen.findByRole('heading', { name: 'Your account is not active' })).toBeInTheDocument();
    await waitFor(() => expect(document.title).toBe('Parkio — Account not active'));

    await act(() => withLocale('tr'));
    await waitFor(() => expect(document.title).toBe('Parkio — Hesap aktif değil'));
  });
});
