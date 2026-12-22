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

describe('AdminDashboardPage numbers', () => {
  function useLargeNumbers() {
    server.use(
      http.get(`${API_BASE}/notifications/me`, () => HttpResponse.json([])),
      http.get(`${API_BASE}/admin/dashboard`, () =>
        HttpResponse.json({ ...dashboard, totalUsers: 12345, verificationConversionRate: 0.456 }),
      ),
      http.get(`${API_BASE}/analytics/overview`, () =>
        HttpResponse.json({
          totalParkingCreated: 23456,
          totalParkingVerified: 0,
          totalParkingClaimed: 0,
          totalParkingRejected: 0,
          totalPointsEarned: 1000000,
          totalLevelUps: 0,
          totalNotificationsCreated: 0,
        }),
      ),
    );
  }

  it('groups the numbers in the app language', async () => {
    useLargeNumbers();
    renderPage();

    expect(await screen.findByText('12,345')).toBeInTheDocument();
    expect(screen.getByText('46%')).toBeInTheDocument();
    expect(await screen.findByText('23,456')).toBeInTheDocument();
    expect(screen.getByText('1,000,000')).toBeInTheDocument();
  });

  it('groups them in Turkish', async () => {
    await withLocale('tr');
    useLargeNumbers();
    renderPage();

    expect(await screen.findByText('12.345')).toBeInTheDocument();
    expect(screen.getByText('%46')).toBeInTheDocument();
    expect(await screen.findByText('1.000.000')).toBeInTheDocument();
  });
});

// #809: the verification counts leave out erased accounts, so the page says so; otherwise verified
// plus unverified, short of the total, reads as an error. It also says what the rate is a share of.
describe('AdminDashboardPage verification counts', () => {
  it('says that the verification counts leave out deleted accounts', async () => {
    useDashboardHandlers();
    renderPage();

    expect(await screen.findByText('Unverified')).toBeInTheDocument();
    expect(
      screen.getByText(
        'Verified and unverified counts leave out deleted accounts and accounts being deleted. The verification rate is the verified share of the two counts together.',
      ),
    ).toBeInTheDocument();
  });

  it('says it in Turkish', async () => {
    await withLocale('tr');
    useDashboardHandlers();
    renderPage();

    expect(await screen.findByText('Doğrulanmamış')).toBeInTheDocument();
    expect(
      screen.getByText(
        'Doğrulanmış ve doğrulanmamış sayılarına silinen ve silinmekte olan hesaplar dahil değildir. Doğrulama oranı, doğrulanmış hesapların bu iki sayının toplamına oranıdır.',
      ),
    ).toBeInTheDocument();
  });
});

// On a phone two cards share a row: a label longer than its card wraps inside it, even within a
// word, instead of running past the edge, where "Doğrulanmamış" read as "Doğrulanmamı".
describe('AdminDashboardPage card labels', () => {
  it('wraps a long label inside its card instead of cutting it', async () => {
    await withLocale('tr');
    useDashboardHandlers();
    renderPage();

    const label = await screen.findByText('Doğrulanmamış');
    expect(label).toHaveClass('break-words');
    expect(label).not.toHaveClass('truncate');
    expect(screen.getByText('Son 24 saatte kayıt olan')).toHaveClass('break-words');
  });
});
