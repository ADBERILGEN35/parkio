import type { AnalyticsOverview } from '@parkio/types';
import { http, HttpResponse } from 'msw';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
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

    expect(await screen.findByText('No daily snapshots yet')).toBeInTheDocument();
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
