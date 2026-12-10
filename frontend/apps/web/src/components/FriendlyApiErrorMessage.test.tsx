import { useQuery } from '@tanstack/react-query';
import { screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { delay, http, HttpResponse } from 'msw';
import { describe, expect, it } from 'vitest';
import { failNextRead } from '@/test/failedRead';
import { API_BASE, server } from '@/test/server';
import { renderWithProviders } from '@/test/utils';
import { FriendlyApiErrorMessage } from './FriendlyApiErrorMessage';

function Box() {
  const query = useQuery({
    queryKey: ['box'],
    queryFn: async () => {
      const response = await fetch(`${API_BASE}/box`);
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      return (await response.json()) as { name: string };
    },
  });
  if (query.data) return <p>{query.data.name}</p>;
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
      http.get(`${API_BASE}/box`, async () => {
        requests += 1;
        await answered;
        await delay(0);
        return HttpResponse.json({ name: 'The data' });
      }),
    );
    failNextRead('/box');
    renderWithProviders(<Box />);

    const button = await screen.findByRole('button', { name: 'Try again' });
    expect(screen.getByRole('alert')).toBeInTheDocument();
    await userEvent.setup().click(button);

    await waitFor(() => expect(button).toHaveAttribute('aria-busy', 'true'));
    expect(requests).toBe(1);
    answer();
    expect(await screen.findByText('The data')).toBeInTheDocument();
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Try again' })).not.toBeInTheDocument();
  });
});
