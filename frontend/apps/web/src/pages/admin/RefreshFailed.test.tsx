import { act, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';
import type { ReactElement } from 'react';
import { describe, expect, it } from 'vitest';
import { API_BASE, apiErrorBody, server } from '@/test/server';
import { renderWithProviders, withLocale } from '@/test/utils';
import { AnalyticsPage } from '../AnalyticsPage';
import { AdminAuditPage } from './AdminAuditPage';
import { AdminDashboardPage } from './AdminDashboardPage';
import { AdminSecurityPage } from './AdminSecurityPage';
import { AdminUsersPage } from './AdminUsersPage';
import { AdminWaitlistPage } from './AdminWaitlistPage';

const USER_ID = '22222222-0000-0000-0000-000000000009';
const pageOf = (row: object) => ({ content: [row], page: 0, size: 20, totalElements: 1, totalPages: 1 });
const metricRow = (metricType: string, eventCount: number) => ({ metricType, eventCount, sumValue: 0 });

const ANSWERS: Record<string, object> = {
  '/admin/dashboard': {
    totalUsers: 4321,
    usersByStatus: { ACTIVE: 3 },
    verifiedUsers: 3,
    unverifiedUsers: 0,
    registrationsToday: 0,
    registrationsLast7Days: 2,
    registrationsLast30Days: 9,
    verificationConversionRate: 0.5,
    activeSessionCount: 2,
  },
  '/analytics/overview': {
    totalParkingCreated: 23456,
    totalParkingVerified: 0,
    totalParkingClaimed: 0,
    totalParkingRejected: 0,
    totalPointsEarned: 0,
    totalLevelUps: 0,
    totalNotificationsCreated: 0,
  },
  '/parking/review-queue': Array.from({ length: 77 }, (_, index) => ({ id: `spot-${index}` })),
  '/moderation/cases': [],
  '/moderation/appeals': [],
  '/admin/security/summary': {
    suspendedUsers: 1200,
    pendingVerificationUsers: 0,
    activeSessionCount: 0,
    reuseDetectedSessionCount: 0,
  },
  '/admin/users': pageOf({
    id: USER_ID,
    email: 'driver@example.test',
    status: 'ACTIVE',
    emailVerified: true,
    roles: ['USER'],
    createdAt: '2026-11-20T09:00:00Z',
    activeSessionCount: 0,
  }),
  '/admin/audit-events': pageOf({
    id: 'event-1',
    occurredAt: '2026-11-20T09:00:00Z',
    actorUserId: null,
    actorRoles: 'ADMIN',
    actionType: 'ADMIN_USER_REACTIVATED',
    targetResourceType: 'AuthUser',
    targetResourceId: null,
    result: 'SUCCESS',
    reason: 'asked by phone',
    correlationId: 'corr-1',
  }),
  '/waitlist/admin/summary': { pending: 0, confirmed: 777, withdrawn: 0, total: 777 },
  '/waitlist/admin': pageOf({
    id: '11111111-1111-1111-1111-111111111111',
    email: 'waiting@example.test',
    fullName: null,
    status: 'CONFIRMED',
    locale: 'tr',
    source: 'parkio.dev-landing',
    createdAt: '2026-09-22T10:00:00Z',
    confirmedAt: '2026-09-22T11:00:00Z',
    withdrawnAt: null,
  }),
  '/analytics/daily': [{ date: '2026-12-01', ...metricRow('PARKING_CREATED', 1111) }],
  '/analytics/points-refunds': [
    { date: '2026-12-01', penaltyRefunds: 2222, penaltyRefundPoints: 0, rewardReversals: 0, rewardReversalPoints: 0 },
  ],
  '/analytics/parking': [metricRow('PARKING_CREATED', 3333)],
  '/analytics/metrics': [{ metricType: 'PARKING_CREATED', totalCount: 4444, totalValue: 0 }],
  [`/analytics/users/${USER_ID}`]: [metricRow('PARKING_CREATED', 5555)],
};

/** Serves every read of the staff pages, or refuses them all once `status` is set. */
function serveStaffReads() {
  const state = { status: 200, asked: new Set<string>() };
  server.use(
    http.get(`${API_BASE}/*`, ({ request }) => {
      const path = new URL(request.url).pathname.replace(new URL(API_BASE, 'http://localhost').pathname, '');
      state.asked.add(path);
      if (path === '/notifications/me') return HttpResponse.json([]);
      if (state.status !== 200) return HttpResponse.json(apiErrorBody('REFUSED', 'No.'), { status: state.status });
      return ANSWERS[path] ? HttpResponse.json(ANSWERS[path]) : new HttpResponse(null, { status: 404 });
    }),
  );
  return state;
}

const FAILED = 'Could not refresh. This is the data as it was last loaded.';

const PAGES: [string, ReactElement, RegExp[]][] = [
  ['/admin', <AdminDashboardPage />, [/^4,321$/, /^23,456$/, /^77$/]],
  ['/admin/users', <AdminUsersPage />, [/driver@example\.test/]],
  ['/admin/audit', <AdminAuditPage />, [/asked by phone/]],
  ['/admin/security', <AdminSecurityPage />, [/^1,200$/]],
  ['/admin/waitlist', <AdminWaitlistPage />, [/777/, /waiting@example\.test/]],
  ['/analytics', <AnalyticsPage />, [/^23,456$/, /^1,111$/, /^2,222$/, /^3,333$/, /^4,444$/, /^5,555$/]],
];

async function renderLoaded(path: string, page: ReactElement, loaded: RegExp[]) {
  const reads = serveStaffReads();
  const result = renderWithProviders(page, { authRoles: ['ADMIN'], initialEntries: [path] });
  if (path === '/analytics') {
    const user = userEvent.setup();
    await user.type(await screen.findByLabelText('User id'), USER_ID);
    await user.click(screen.getByRole('button', { name: 'Fetch analytics' }));
  }
  for (const text of loaded) {
    await waitFor(() => expect(screen.getAllByText(text).length).toBeGreaterThan(0), { timeout: 5_000 }).catch(() => {
      throw new Error(`${String(text)} is not shown; asked for ${[...reads.asked].join(', ')}`);
    });
  }
  return { reads, ...result };
}

// Coming back to the window reads a page again; when that fails, what is on screen stays (RVP-7).
describe('staff pages after a refresh that fails', () => {
  it.each(PAGES)('keeps what %s shows, says so and asks again on request', async (path, page, loaded) => {
    const { reads, queryClient } = await renderLoaded(path, page, loaded);

    reads.status = 503;
    await act(() => queryClient.refetchQueries());

    await waitFor(() => expect(screen.getAllByText(FAILED)).toHaveLength(loaded.length));
    for (const text of loaded) expect(screen.getAllByText(text).length).toBeGreaterThan(0);

    reads.status = 200;
    const user = userEvent.setup();
    for (let left = loaded.length; left > 0; left -= 1) {
      await user.click(screen.getAllByRole('button', { name: 'Try again' })[0]!);
      await waitFor(() => expect(screen.queryAllByText(FAILED)).toHaveLength(left - 1));
    }
  });

  it.each(PAGES)('shows nothing on %s that the server no longer gives out', async (path, page, loaded) => {
    const { reads, queryClient } = await renderLoaded(path, page, loaded);

    reads.status = 403;
    await act(() => queryClient.refetchQueries());

    for (const text of loaded) await waitFor(() => expect(screen.queryByText(text)).not.toBeInTheDocument());
    expect(screen.queryByText(FAILED)).not.toBeInTheDocument();
  });

  it.each(PAGES)('does not speak of a refresh on %s when nothing was loaded before', async (path, page) => {
    const reads = serveStaffReads();
    reads.status = 503;
    renderWithProviders(page, { authRoles: ['ADMIN'], initialEntries: [path] });

    await waitFor(() => expect(screen.queryByText('Loading…')).not.toBeInTheDocument());
    expect(reads.asked.size).toBeGreaterThan(0);
    expect(screen.queryByText(FAILED)).not.toBeInTheDocument();
  });

  it('says it in Turkish', async () => {
    await withLocale('tr');
    const reads = serveStaffReads();
    const { queryClient } = renderWithProviders(<AdminSecurityPage />, {
      authRoles: ['ADMIN'],
      initialEntries: ['/admin/security'],
    });
    await screen.findByText('1.200');

    reads.status = 503;
    await act(() => queryClient.refetchQueries());

    expect(await screen.findByText('Yenilenemedi. En son yüklenen veriler gösteriliyor.')).toBeInTheDocument();
  });
});
