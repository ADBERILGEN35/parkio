import { useQuery } from '@tanstack/react-query';
import { screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { delay, http, HttpResponse } from 'msw';
import { describe, expect, it } from 'vitest';
import { useParkioSdk } from '@/app/AppRuntimeContext';
import { failNextRead } from '@/test/failedRead';
import { API_BASE, server } from '@/test/server';
import { renderWithProviders } from '@/test/utils';
import { ParkioApiError } from '@parkio/api-client';
import { FriendlyApiErrorMessage } from './FriendlyApiErrorMessage';

function Box() {
  const { parkingApi } = useParkioSdk();
  const query = useQuery({ queryKey: ['box'], queryFn: () => parkingApi.getMySpots() });
  if (query.data) return <p>{query.data.length} spots</p>;
  if (query.isPending && !query.isError) return <p>Loading</p>;
  return <FriendlyApiErrorMessage error={query.error} onRetry={query.refetch} retrying={query.isFetching} />;
}

describe('FriendlyApiErrorMessage for an expected refusal', () => {
  const refusal = (status: number) =>
    new ParkioApiError(status, {
      timestamp: '2026-06-11T09:00:00Z',
      status,
      code: 'ALREADY_VERIFIED',
      message: 'Internal text',
      traceId: 'trace-1',
    } as never);

  it('shows only the sentence the page has for it', () => {
    renderWithProviders(<FriendlyApiErrorMessage error={refusal(409)} mapper={() => 'You did this already.'} />);

    const alert = screen.getByRole('alert');
    expect(alert).toHaveTextContent('You did this already.');
    expect(alert).not.toHaveTextContent(/ALREADY_VERIFIED|trace-1/);
  });

  it.each([
    ['a refusal the page has no sentence for', 409, () => null],
    ['a session that was not accepted', 401, () => 'Something mapped.'],
    ['a server failure', 503, () => 'Something mapped.'],
  ])('keeps the code and the trace id on %s', (_, status, mapper) => {
    renderWithProviders(<FriendlyApiErrorMessage error={refusal(status)} mapper={mapper} />);

    expect(screen.getByRole('alert')).toHaveTextContent('ALREADY_VERIFIED');
    expect(screen.getByRole('alert')).toHaveTextContent('trace-1');
  });
});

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
