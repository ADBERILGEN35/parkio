import { toParkioError } from '@parkio/api-client';
import { API_ERROR_CATALOGUE, type AdminUserDetail } from '@parkio/types';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { Route, Routes } from 'react-router-dom';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import * as toast from '@/lib/toast';
import { renderWithProviders, withLocale } from '@/test/utils';
import { AdminUserDetailPage } from './AdminUserDetailPage';

const getUser = vi.fn();
const suspendUser = vi.fn();

vi.mock('@/app/AppRuntimeContext', async () => {
  const actual = await vi.importActual<typeof import('@/app/AppRuntimeContext')>(
    '@/app/AppRuntimeContext',
  );
  return { ...actual, useParkioSdk: () => ({ adminApi: { getUser, suspendUser } }) };
});

const userId = '11111111-1111-4111-8111-111111111111';
const detail: AdminUserDetail = {
  user: {
    id: userId,
    email: 'owner@example.test',
    status: 'ACTIVE',
    emailVerified: true,
    roles: ['USER', 'SUPER_ADMIN'],
    createdAt: '2026-09-22T10:00:00Z',
    activeSessionCount: 1,
  },
  sessions: [],
  recentAuditEvents: [],
};

function renderPage() {
  return renderWithProviders(
    <Routes>
      <Route path="/admin/users/:id" element={<AdminUserDetailPage />} />
    </Routes>,
    { authRoles: ['SUPER_ADMIN'], initialEntries: [`/admin/users/${userId}`] },
  );
}

async function suspendWithReason() {
  const user = userEvent.setup();
  await user.click(await screen.findByRole('button', { name: 'Askıya al' }));
  const dialog = screen.getByRole('dialog');
  await user.type(within(dialog).getByRole('textbox'), 'Test nedeni');
  await user.click(within(dialog).getByRole('button', { name: 'Askıya al' }));
}

/** #674: the action toast showed any error's own message, so a refusal showed the backend's English. */
describe('AdminUserDetailPage action errors', () => {
  beforeEach(async () => {
    await withLocale('tr');
    getUser.mockResolvedValue(detail);
    vi.spyOn(toast, 'showError').mockImplementation(() => undefined);
    vi.spyOn(toast, 'showSuccess').mockImplementation(() => undefined);
  });

  it('toasts a refused action from the error catalogue, never the backend text', async () => {
    const backendText = 'Cannot remove or demote the final SUPER_ADMIN.';
    suspendUser.mockRejectedValue(
      toParkioError(409, {
        code: 'LAST_SUPER_ADMIN',
        message: backendText,
        traceId: 'trace-674',
        timestamp: '2026-11-30T10:00:00Z',
      }),
    );
    renderPage();

    await suspendWithReason();

    await waitFor(() => {
      expect(toast.showError).toHaveBeenCalledWith(API_ERROR_CATALOGUE.LAST_SUPER_ADMIN.tr);
    });
    expect(toast.showError).not.toHaveBeenCalledWith(backendText);
  });

  it('toasts the generic failure for an error without an API response', async () => {
    suspendUser.mockRejectedValue(new Error('socket hang up'));
    renderPage();

    await suspendWithReason();

    await waitFor(() => {
      expect(toast.showError).toHaveBeenCalledWith('İşlem başarısız');
    });
    expect(toast.showError).not.toHaveBeenCalledWith('socket hang up');
  });
});
