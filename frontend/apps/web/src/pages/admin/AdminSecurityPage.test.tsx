import type { AdminSecuritySummary } from '@parkio/types';
import { screen } from '@testing-library/react';
import { http, HttpResponse } from 'msw';
import { describe, expect, it } from 'vitest';
import { API_BASE, server } from '@/test/server';
import { renderWithProviders, withLocale } from '@/test/utils';
import { AdminSecurityPage } from './AdminSecurityPage';

const summary: AdminSecuritySummary = {
  suspendedUsers: 1200,
  pendingVerificationUsers: 0,
  activeSessionCount: 34567,
  reuseDetectedSessionCount: 0,
};

function renderPage() {
  server.use(
    http.get(`${API_BASE}/notifications/me`, () => HttpResponse.json([])),
    http.get(`${API_BASE}/admin/security/summary`, () => HttpResponse.json(summary)),
  );
  return renderWithProviders(<AdminSecurityPage />, { authRoles: ['ADMIN'], initialEntries: ['/admin/security'] });
}

describe('AdminSecurityPage numbers', () => {
  it('groups the numbers in the app language', async () => {
    renderPage();

    expect(await screen.findByText('34,567')).toBeInTheDocument();
    expect(screen.getByText('1,200')).toBeInTheDocument();
  });

  it('groups them in Turkish', async () => {
    await withLocale('tr');
    renderPage();

    expect(await screen.findByText('34.567')).toBeInTheDocument();
    expect(screen.getByText('1.200')).toBeInTheDocument();
  });
});
