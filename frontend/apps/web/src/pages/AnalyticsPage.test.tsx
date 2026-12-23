import type { AnalyticsOverview } from '@parkio/types';
import { http, HttpResponse } from 'msw';
import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { API_BASE, apiErrorBody, server } from '@/test/server';
import { renderWithProviders, withLocale } from '@/test/utils';
import { AnalyticsPage } from './AnalyticsPage';

const overview: AnalyticsOverview = {
  totalParkingCreated: 12,
  totalParkingVerified: 5,
  totalParkingClaimed: 3,
  totalParkingRejected: 1,
  totalPointsEarned: 200,
  totalLevelUps: 4,
  totalNotificationsCreated: 8,
};

function useAnalyticsHandlers() {
  server.use(
    http.get(`${API_BASE}/notifications/me`, () => HttpResponse.json([])),
    http.get(`${API_BASE}/analytics/overview`, () => HttpResponse.json(overview)),
    http.get(`${API_BASE}/analytics/daily`, () => HttpResponse.json([])),
    http.get(`${API_BASE}/analytics/points-refunds`, () => HttpResponse.json([])),
    http.get(`${API_BASE}/analytics/parking`, () => HttpResponse.json([])),
    http.get(`${API_BASE}/analytics/metrics`, () => HttpResponse.json([])),
  );
}

describe('AnalyticsPage', () => {
  it('renders the overview KPI cards', async () => {
    useAnalyticsHandlers();
    renderWithProviders(<AnalyticsPage />, {
      authRoles: ['ADMIN'],
      initialEntries: ['/analytics'],
    });

    expect(await screen.findByText('Spots created')).toBeInTheDocument();
    expect(screen.getByText('12')).toBeInTheDocument();
  });

  it('shows the empty state for daily snapshots', async () => {
    useAnalyticsHandlers();
    renderWithProviders(<AnalyticsPage />, {
      authRoles: ['ADMIN'],
      initialEntries: ['/analytics'],
    });

    expect(await screen.findByText('No daily snapshots in this range')).toBeInTheDocument();
  });

  // #809: the six ParkingSession metrics showed "Bilinmiyor"/"Unknown" in the metrics table.
  it('labels the parking session metrics', async () => {
    useAnalyticsHandlers();
    server.use(
      http.get(`${API_BASE}/analytics/metrics`, () =>
        HttpResponse.json(
          [
            'PARKING_SESSION_STARTED_MANUAL',
            'PARKING_SESSION_STARTED_COMMUNITY',
            'PARKING_SESSION_STARTED_OTHER',
            'PARKING_SESSION_COMPLETED',
            'PARKING_SESSION_CANCELLED',
            'PARKING_SESSION_HISTORY_DELETED',
          ].map((metricType) => ({ metricType, totalCount: 1, totalValue: 1 })),
        ),
      ),
    );
    renderWithProviders(<AnalyticsPage />, {
      authRoles: ['ADMIN'],
      initialEntries: ['/analytics'],
    });

    expect(await screen.findByText('Parking session started (manual)')).toBeInTheDocument();
    for (const label of [
      'Parking session started (community spot)',
      'Parking session started (other)',
      'Parking session completed',
      'Parking session cancelled',
      'Parking history deleted',
    ]) {
      expect(screen.getByText(label)).toBeInTheDocument();
    }
    expect(screen.queryByText('Unknown')).not.toBeInTheDocument();
  });

  it('lets the keyboard reach every table that scrolls sideways', async () => {
    const metric = { metricType: 'PARKING_CREATED', totalCount: 1, totalValue: 1 };
    useAnalyticsHandlers();
    server.use(
      http.get(`${API_BASE}/analytics/daily`, () =>
        HttpResponse.json([{ date: '2026-12-01', metricType: 'PARKING_CREATED', eventCount: 1, sumValue: 1 }]),
      ),
      http.get(`${API_BASE}/analytics/points-refunds`, () =>
        HttpResponse.json([
          {
            date: '2026-12-01',
            penaltyRefunds: 1,
            penaltyRefundPoints: 20,
            rewardReversals: 0,
            rewardReversalPoints: 0,
          },
        ]),
      ),
      http.get(`${API_BASE}/analytics/parking`, () => HttpResponse.json([metric])),
      http.get(`${API_BASE}/analytics/metrics`, () => HttpResponse.json([metric])),
      http.get(`${API_BASE}/analytics/users/:userId`, () => HttpResponse.json([metric])),
    );
    renderWithProviders(<AnalyticsPage />, { authRoles: ['ADMIN'], initialEntries: ['/analytics'] });
    const user = userEvent.setup();
    await user.type(await screen.findByLabelText('User id'), '11111111-1111-1111-1111-111111111111');
    await user.click(screen.getByRole('button', { name: 'Fetch analytics' }));

    for (const name of [
      'Daily snapshots',
      'Penalties given back and rewards taken back',
      'Parking funnel',
      'All metrics',
      'User analytics lookup',
    ]) {
      const box = await screen.findByRole('region', { name });
      expect(box).toHaveAttribute('tabindex', '0');
      expect(within(box).getByRole('table')).toBeInTheDocument();
    }
  });

  it('shows the friendly 403 message when looking up another user', async () => {
    useAnalyticsHandlers();
    server.use(
      http.get(`${API_BASE}/analytics/users/:userId`, () =>
        HttpResponse.json(apiErrorBody('FORBIDDEN', 'Forbidden'), { status: 403 }),
      ),
    );
    renderWithProviders(<AnalyticsPage />, {
      authRoles: ['ADMIN'],
      initialEntries: ['/analytics'],
    });
    const user = userEvent.setup();

    await user.type(
      await screen.findByLabelText('User id'),
      '11111111-1111-1111-1111-111111111111',
    );
    await user.click(screen.getByRole('button', { name: 'Fetch analytics' }));

    expect(
      await screen.findByText(/You may only view your own analytics/),
    ).toBeInTheDocument();
  });
});

describe('AnalyticsPage round 3', () => {
  it('lists the newest day first, says the day is UTC, and groups the numbers', async () => {
    useAnalyticsHandlers();
    server.use(
      http.get(`${API_BASE}/analytics/daily`, () =>
        HttpResponse.json([
          { date: '2026-12-01', metricType: 'PARKING_CREATED', eventCount: 3, sumValue: 3 },
          { date: '2026-12-09', metricType: 'POINTS_EARNED', eventCount: 1410, sumValue: 0.30000000000000004 },
        ]),
      ),
    );
    renderWithProviders(<AnalyticsPage />, { authRoles: ['ADMIN'], initialEntries: ['/analytics'] });

    const table = (await screen.findByRole('columnheader', { name: 'Date (UTC)' })).closest('table')!;
    const rows = within(table).getAllByRole('row').slice(1);
    expect(rows[0]).toHaveTextContent('Dec 9, 2026');
    expect(rows[0]).toHaveTextContent('1,410');
    expect(rows[0]).toHaveTextContent('0.3');
    expect(rows[0]).not.toHaveTextContent('0.30000000000000004');
    expect(rows[1]).toHaveTextContent('Dec 1, 2026');
  });

  it('looks the same id up again after a failure', async () => {
    useAnalyticsHandlers();
    let calls = 0;
    server.use(
      http.get(`${API_BASE}/analytics/users/:userId`, () => {
        calls += 1;
        return calls === 1
          ? HttpResponse.json(apiErrorBody('SERVICE_UNAVAILABLE', 'Down.'), { status: 503 })
          : HttpResponse.json([]);
      }),
    );
    renderWithProviders(<AnalyticsPage />, { authRoles: ['ADMIN'], initialEntries: ['/analytics'] });
    const user = userEvent.setup();

    await user.type(await screen.findByLabelText('User id'), '11111111-1111-1111-1111-111111111111');
    await user.click(screen.getByRole('button', { name: 'Fetch analytics' }));
    await waitFor(() => expect(calls).toBe(1));
    await user.click(await screen.findByRole('button', { name: 'Fetch analytics' }));

    expect(await screen.findByText('No analytics for this user yet')).toBeInTheDocument();
    expect(calls).toBe(2);
  });

  it('explains a malformed id in Turkish', async () => {
    await withLocale('tr');
    useAnalyticsHandlers();
    renderWithProviders(<AnalyticsPage />, { authRoles: ['ADMIN'], initialEntries: ['/analytics'] });
    const user = userEvent.setup();

    await user.type(await screen.findByLabelText('Kullanıcı kimliği'), 'abc');
    await user.click(screen.getByRole('button', { name: 'Analitiği getir' }));

    expect(await screen.findByText('Tam bir kullanıcı kimliği (UUID) girin.')).toBeInTheDocument();
    expect(screen.queryByText(/Enter a valid user id/)).not.toBeInTheDocument();
  });
});

describe('AnalyticsPage daily range', () => {
  /** Evening in New York, already the next day in UTC: the range is in UTC days. */
  const NOW = new Date('2026-12-22T01:30:00Z');

  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(NOW);
  });
  afterEach(() => vi.useRealTimers());

  /** Every range asked for, in order, for the daily rows and for the refunds. */
  function useRangeHandlers() {
    const asked = { daily: [] as string[], refunds: [] as string[] };
    useAnalyticsHandlers();
    server.use(
      http.get(`${API_BASE}/analytics/daily`, ({ request }) => {
        asked.daily.push(new URL(request.url).search);
        return HttpResponse.json([]);
      }),
      http.get(`${API_BASE}/analytics/points-refunds`, ({ request }) => {
        asked.refunds.push(new URL(request.url).search);
        return HttpResponse.json([
          {
            date: '2026-12-01',
            penaltyRefunds: 1,
            penaltyRefundPoints: 20,
            rewardReversals: 0,
            rewardReversalPoints: 0,
          },
          {
            date: '2026-12-09',
            penaltyRefunds: 2,
            penaltyRefundPoints: 1250,
            rewardReversals: 3,
            rewardReversalPoints: 45,
          },
        ]);
      }),
    );
    return asked;
  }

  function renderPage() {
    renderWithProviders(<AnalyticsPage />, { authRoles: ['ADMIN'], initialEntries: ['/analytics'] });
  }

  it('asks for the last 30 UTC days first', async () => {
    const asked = useRangeHandlers();
    renderPage();

    await waitFor(() => expect(asked.daily).toEqual(['?from=2026-11-23&to=2026-12-22']));
    expect(asked.refunds).toEqual(['?from=2026-11-23&to=2026-12-22']);
    expect(screen.getByLabelText('First day (UTC)')).toHaveValue('2026-11-23');
    expect(screen.getByLabelText('Last day (UTC)')).toHaveValue('2026-12-22');
  });

  it('lists the points given back and taken back, newest day first', async () => {
    useRangeHandlers();
    renderPage();

    const table = (await screen.findByRole('columnheader', { name: 'Penalties given back' })).closest('table')!;
    const rows = within(table)
      .getAllByRole('row')
      .slice(1)
      .map((row) => within(row).getAllByRole('cell').map((cell) => cell.textContent));
    expect(rows).toEqual([
      ['Dec 9, 2026', '2', '1,250', '3', '45'],
      ['Dec 1, 2026', '1', '20', '0', '0'],
    ]);
  });

  it('asks for a chosen range once it is submitted', async () => {
    const asked = useRangeHandlers();
    renderPage();
    const user = userEvent.setup();
    await waitFor(() => expect(asked.daily).toHaveLength(1));

    fireEvent.change(screen.getByLabelText('First day (UTC)'), { target: { value: '2025-12-22' } });
    expect(asked.daily).toHaveLength(1);
    await user.click(screen.getByRole('button', { name: 'Show' }));

    // 366 days, both included: the longest range the server accepts.
    await waitFor(() => expect(asked.daily.at(-1)).toBe('?from=2025-12-22&to=2026-12-22'));
    await waitFor(() => expect(asked.refunds.at(-1)).toBe('?from=2025-12-22&to=2026-12-22'));
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  });

  it.each([
    ['2026-12-23', '2026-12-22', 'The first day cannot be after the last day.'],
    ['', '2026-12-22', 'Enter the first and the last day.'],
    ['2025-12-21', '2026-12-22', 'Choose a range of at most 366 days.'],
  ])('sends nothing for a range from "%s" to "%s"', async (from, to, problem) => {
    const asked = useRangeHandlers();
    renderPage();
    const user = userEvent.setup();
    await waitFor(() => expect(asked.daily).toHaveLength(1));

    fireEvent.change(screen.getByLabelText('First day (UTC)'), { target: { value: from } });
    fireEvent.change(screen.getByLabelText('Last day (UTC)'), { target: { value: to } });
    await user.click(screen.getByRole('button', { name: 'Show' }));

    expect(await screen.findByRole('alert')).toHaveTextContent(problem);
    expect(screen.getByLabelText('First day (UTC)')).toHaveAccessibleDescription(problem);
    expect(asked.daily).toHaveLength(1);
    expect(asked.refunds).toHaveLength(1);
  });

  it('keeps the daily rows when only the refunds cannot be read', async () => {
    useRangeHandlers();
    server.use(
      http.get(`${API_BASE}/analytics/points-refunds`, () =>
        HttpResponse.json(apiErrorBody('FORBIDDEN', 'No.'), { status: 403 }),
      ),
    );
    renderPage();

    expect(await screen.findByText('No daily snapshots in this range')).toBeInTheDocument();
    expect(await screen.findByRole('button', { name: 'Try again' })).toBeInTheDocument();
  });
});
