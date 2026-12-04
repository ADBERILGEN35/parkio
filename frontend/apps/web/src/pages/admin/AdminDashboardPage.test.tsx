import type { AdminDashboard } from '@parkio/types';
import { screen } from '@testing-library/react';
import { http, HttpResponse } from 'msw';
import { describe, expect, it } from 'vitest';
import { API_BASE, server } from '@/test/server';
import { renderWithProviders, withLocale } from '@/test/utils';
import { AdminDashboardPage } from './AdminDashboardPage';

// The live test's numbers (#809): nine accounts, six of them erased, none waiting for verification.
const dashboard: AdminDashboard = {
  totalUsers: 9,
  usersByStatus: { ACTIVE: 3, ERASED: 6 },
  verifiedUsers: 3,
  unverifiedUsers: 0,
  registrationsToday: 0,
  registrationsLast7Days: 2,
  registrationsLast30Days: 9,
  verificationConversionRate: 1 / 3,
  activeSessionCount: 2,
};

function useDashboardHandlers() {
  server.use(
    http.get(`${API_BASE}/notifications/me`, () => HttpResponse.json([])),
    http.get(`${API_BASE}/admin/dashboard`, () => HttpResponse.json(dashboard)),
    http.get(`${API_BASE}/analytics/overview`, () => HttpResponse.json({}, { status: 503 })),
  );
}

function renderPage() {
  return renderWithProviders(<AdminDashboardPage />, {
    authRoles: ['ADMIN'],
    initialEntries: ['/admin'],
  });
}

// #809: the verification counts leave out erased accounts, so the page says so; otherwise verified
// plus unverified, short of the total, reads as an error.
describe('AdminDashboardPage verification counts', () => {
  it('says that the verification counts leave out deleted accounts', async () => {
    useDashboardHandlers();
    renderPage();

    expect(await screen.findByText('Unverified')).toBeInTheDocument();
    expect(
      screen.getByText('Verified and unverified counts leave out deleted accounts and accounts being deleted.'),
    ).toBeInTheDocument();
  });

  it('says it in Turkish', async () => {
    await withLocale('tr');
    useDashboardHandlers();
    renderPage();

    expect(await screen.findByText('Doğrulanmamış')).toBeInTheDocument();
    expect(
      screen.getByText(
        'Doğrulanmış ve doğrulanmamış sayılarına silinen ve silinmekte olan hesaplar dahil değildir.',
      ),
    ).toBeInTheDocument();
  });
});
