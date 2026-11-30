import type { AdminUserDetail } from '@parkio/types';
import { screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { Route, Routes } from 'react-router-dom';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { renderWithProviders } from '@/test/utils';
import { AdminUserDetailPage } from './AdminUserDetailPage';

const getUser = vi.fn();
const suspendUser = vi.fn();
const revokeAllSessions = vi.fn();

vi.mock('@/app/AppRuntimeContext', async () => {
  const actual = await vi.importActual<typeof import('@/app/AppRuntimeContext')>(
    '@/app/AppRuntimeContext',
  );
  return {
    ...actual,
    useParkioSdk: () => ({
      adminApi: { getUser, suspendUser, revokeAllSessions },
    }),
  };
});

const USER_ID = '11111111-0000-0000-0000-000000000001';

const detail: AdminUserDetail = {
  user: {
    id: USER_ID,
    email: 'driver@example.test',
    status: 'ACTIVE',
    emailVerified: true,
    roles: ['USER'],
    createdAt: '2026-11-01T09:00:00Z',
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
    { authRoles: ['ADMIN'], initialEntries: [`/admin/users/${USER_ID}`] },
  );
}

function reasonField() {
  return within(screen.getByRole('dialog')).getByRole('textbox', { name: 'Reason' });
}

describe('AdminUserDetailPage confirm dialog', () => {
  beforeEach(() => {
    getUser.mockReset().mockResolvedValue(detail);
    suspendUser.mockReset().mockResolvedValue(undefined);
    revokeAllSessions.mockReset().mockResolvedValue(undefined);
  });

  it('starts with an empty reason after a confirmed action', async () => {
    const user = userEvent.setup();
    renderPage();

    await user.click(await screen.findByRole('button', { name: 'Suspend' }));
    await user.type(reasonField(), 'spam');
    await user.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Suspend' }));
    expect(suspendUser).toHaveBeenCalledWith(USER_ID, { reason: 'spam' });
    expect(await screen.findByRole('button', { name: 'Revoke all sessions' })).toBeInTheDocument();
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();

    // The next action must not inherit "spam" and record it as its own audit reason.
    await user.click(screen.getByRole('button', { name: 'Revoke all sessions' }));
    expect(reasonField()).toHaveValue('');
    const confirm = within(screen.getByRole('dialog')).getByRole('button', { name: 'Revoke sessions' });
    expect(confirm).toBeDisabled();

    await user.type(reasonField(), 'lost device');
    await user.click(confirm);
    expect(revokeAllSessions).toHaveBeenCalledWith(USER_ID, { reason: 'lost device' });
  });

  it('starts with an empty reason when the keyboard opens another action behind the open dialog', async () => {
    const user = userEvent.setup();
    renderPage();

    await user.click(await screen.findByRole('button', { name: 'Suspend' }));
    await user.type(reasonField(), 'spam');
    // The dialog traps no focus: Shift+Tab leaves the reason field for the role buttons behind it.
    await user.tab({ shift: true });
    expect(screen.getByRole('button', { name: 'Grant Moderator' })).toHaveFocus();
    await user.keyboard('{Enter}');

    const dialog = screen.getByRole('dialog');
    expect(within(dialog).getByRole('heading', { name: 'Grant Moderator' })).toBeInTheDocument();
    expect(reasonField()).toHaveValue('');
    expect(within(dialog).getByRole('button', { name: 'Grant role' })).toBeDisabled();
  });

  it('starts with an empty reason after a cancelled action', async () => {
    const user = userEvent.setup();
    renderPage();

    await user.click(await screen.findByRole('button', { name: 'Suspend' }));
    await user.type(reasonField(), 'spam');
    await user.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Cancel' }));
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: 'Revoke all sessions' }));
    expect(reasonField()).toHaveValue('');

    await user.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Cancel' }));
    await user.click(screen.getByRole('button', { name: 'Suspend' }));
    expect(reasonField()).toHaveValue('');
    expect(suspendUser).not.toHaveBeenCalled();
    expect(revokeAllSessions).not.toHaveBeenCalled();
  });
});
