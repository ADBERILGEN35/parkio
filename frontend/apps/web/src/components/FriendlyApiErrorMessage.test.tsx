import { useQuery } from '@tanstack/react-query';
import { screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { delay, http, HttpResponse } from 'msw';
import { describe, expect, it } from 'vitest';
import { useParkioSdk } from '@/app/AppRuntimeContext';
import { failNextRead } from '@/test/failedRead';
import { API_BASE, server } from '@/test/server';
import { renderWithProviders } from '@/test/utils';
import { FriendlyApiErrorMessage } from './FriendlyApiErrorMessage';

function Box() {
  const { parkingApi } = useParkioSdk();
  const query = useQuery({ queryKey: ['box'], queryFn: () => parkingApi.getMySpots() });
  if (query.data) return <p>{query.data.length} spots</p>;
  if (query.isPending && !query.isError) return <p>Loading</p>;
  return <FriendlyApiErrorMessage error={query.error} onRetry={query.refetch} retrying={query.isFetching} />;
}

/** E2E-WE-41: the shared retry of a page's failed read. */
describe('FriendlyApiErrorMessage with a retry', () => {
  it('refetches, is busy while it runs, and leaves as soon as the data is there', async () => {
    let answer!: () => void;
    const answered = new Promise<void>((resolve) => {
      answer = resolve;
    });
    let requests = 0;
    server.use(
      http.get(`${API_BASE}/parking/my-spots`, async () => {
        requests += 1;
        await answered;
        await delay(0);
        return HttpResponse.json([]);
      }),
    );
    failNextRead('/parking/my-spots');
    renderWithProviders(<Box />);

    const button = await screen.findByRole('button', { name: 'Try again' });
    expect(screen.getByRole('alert')).toBeInTheDocument();
    await userEvent.setup().click(button);

    await waitFor(() => expect(button).toHaveAttribute('aria-busy', 'true'));
    expect(requests).toBe(1);
    answer();
    expect(await screen.findByText('0 spots')).toBeInTheDocument();
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Try again' })).not.toBeInTheDocument();
  });
});
