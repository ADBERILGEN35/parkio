import { toParkioError } from '@parkio/api-client';
import { API_ERROR_CATALOGUE, type AdminUserDetail, type AuthRoleName, type AuthUserStatus } from '@parkio/types';
import { act, fireEvent, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { Route, Routes } from 'react-router-dom';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { adminKeys } from '@/data/keys';
import * as toast from '@/lib/toast';
import { renderWithProviders, withLocale } from '@/test/utils';
import { AdminUserDetailPage } from './AdminUserDetailPage';

const getUser = vi.fn();
const suspendUser = vi.fn();
const revokeAllSessions = vi.fn();
const resendVerification = vi.fn();

vi.mock('@/app/AppRuntimeContext', async () => {
  const actual = await vi.importActual<typeof import('@/app/AppRuntimeContext')>(
    '@/app/AppRuntimeContext',
  );
  return {
    ...actual,
    useParkioSdk: () => ({
      adminApi: { getUser, suspendUser, revokeAllSessions, resendVerification },
    }),
  };
});

const USER_ID = '11111111-0000-0000-0000-000000000001';
/** The account `renderWithProviders` signs in. */
const SIGNED_IN_USER_ID = '6f9619ff-8b86-4d01-b42d-00cf4fc964ff';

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

function renderPage(authRoles: AuthRoleName[] = ['ADMIN']) {
  return renderWithProviders(
    <Routes>
      <Route path="/admin/users/:id" element={<AdminUserDetailPage />} />
    </Routes>,
    { authRoles, initialEntries: [`/admin/users/${USER_ID}`] },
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

  it('moves focus into the dialog, keeps it there and gives it back on Escape', async () => {
    const user = userEvent.setup();
    renderPage();

    const trigger = await screen.findByRole('button', { name: 'Suspend' });
    await user.click(trigger);
    const dialog = screen.getByRole('dialog', { name: 'Suspend account' });
    expect(dialog).toHaveAccessibleDescription(/driver@example.test/);
    expect(reasonField()).toHaveFocus();
    expect(reasonField()).toBeRequired();

    await user.type(reasonField(), 'spam');
    // The page behind the dialog is out of reach: Tab cycles through the dialog's own controls.
    await user.tab();
    expect(within(dialog).getByRole('button', { name: 'Cancel' })).toHaveFocus();
    await user.tab();
    expect(within(dialog).getByRole('button', { name: 'Suspend' })).toHaveFocus();
    await user.tab();
    expect(reasonField()).toHaveFocus();
    await user.tab({ shift: true });
    expect(within(dialog).getByRole('button', { name: 'Suspend' })).toHaveFocus();

    await user.keyboard('{Escape}');
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(trigger).toHaveFocus();
    expect(suspendUser).not.toHaveBeenCalled();
  });

  it('puts focus back into the dialog when the action fails', async () => {
    suspendUser.mockImplementation(
      () => new Promise((_, reject) => setTimeout(() => reject(new Error('offline')), 20)),
    );
    vi.spyOn(toast, 'showError').mockImplementation(() => undefined);
    const user = userEvent.setup();
    renderPage();

    await user.click(await screen.findByRole('button', { name: 'Suspend' }));
    await user.type(reasonField(), 'spam');
    await user.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Suspend' }));

    await waitFor(() => expect(reasonField()).toHaveFocus());
    expect(reasonField()).toHaveValue('spam');
    await user.keyboard('{Escape}');
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  });

  it('keeps the keyboard in the dialog while the request runs, and the reason as it was sent', async () => {
    let done!: () => void;
    suspendUser.mockImplementation(() => new Promise<void>((resolve) => (done = resolve)));
    const user = userEvent.setup();
    renderPage();
    await user.click(await screen.findByRole('button', { name: 'Suspend' }));
    const dialog = screen.getByRole('dialog');
    const confirm = within(dialog).getByRole('button', { name: 'Suspend' });
    await user.type(reasonField(), 'spam');

    await user.click(confirm);
    await waitFor(() => expect(confirm).toHaveAttribute('aria-busy', 'true'));
    expect(confirm).toHaveFocus();
    await user.type(reasonField(), ' and more');
    expect(reasonField()).toHaveValue('spam');
    await user.keyboard('{Escape}');
    expect(dialog).toBeInTheDocument();

    await act(async () => done());
    await waitFor(() => expect(dialog).not.toBeInTheDocument());
    expect(suspendUser).toHaveBeenCalledExactlyOnceWith(USER_ID, { reason: 'spam' });
  });

  it('keeps Shift+Tab inside the dialog after a click on its text', async () => {
    const user = userEvent.setup();
    renderPage();

    await user.click(await screen.findByRole('button', { name: 'Suspend' }));
    const dialog = screen.getByRole('dialog');
    await user.click(within(dialog).getByRole('heading', { name: 'Suspend account' }));
    expect(dialog).toHaveFocus();

    await user.tab({ shift: true });
    expect(within(dialog).getByRole('button', { name: 'Cancel' })).toHaveFocus();
  });

  it('sends one request for a double click on confirm', async () => {
    suspendUser.mockImplementation(() => new Promise((resolve) => setTimeout(resolve, 50)));
    const user = userEvent.setup();
    renderPage();

    await user.click(await screen.findByRole('button', { name: 'Suspend' }));
    await user.type(reasonField(), 'spam');
    const confirm = within(screen.getByRole('dialog')).getByRole('button', { name: 'Suspend' });
    // Both clicks land before React renders the pending request.
    fireEvent.click(confirm);
    fireEvent.click(confirm);

    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    expect(suspendUser).toHaveBeenCalledTimes(1);
  });

  it('limits the reason to what the audit log stores', async () => {
    const user = userEvent.setup();
    renderPage();

    await user.click(await screen.findByRole('button', { name: 'Suspend' }));
    expect(reasonField()).toHaveAttribute('maxLength', '512');
  });

  it("does not offer suspending or a role change on the signed-in admin's own account, and says why", async () => {
    getUser.mockResolvedValue({ ...detail, user: { ...detail.user, id: SIGNED_IN_USER_ID } });
    renderPage();

    const note =
      'This is your own account. You cannot suspend yourself or change your own roles from the panel; another admin can if needed.';
    expect(await screen.findAllByText(note)).toHaveLength(2);
    expect(screen.queryByRole('button', { name: 'Suspend' })).not.toBeInTheDocument();
    // Taking away one's own admin role locks one out the same way.
    expect(screen.queryByRole('button', { name: /^(Grant|Revoke) (Moderator|Admin|Super admin)$/ })).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Revoke all sessions' })).toBeInTheDocument();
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

/** auth-service refuses suspend, reactivate, resend verification and role grants on these accounts. */
describe('AdminUserDetailPage erasure-locked account', () => {
  function erasureLocked(status: AuthUserStatus): AdminUserDetail {
    return {
      ...detail,
      user: {
        ...detail.user,
        // Erasure clears emailVerified and leaves a tombstone address.
        email: `erased-${USER_ID}@invalid.localhost`,
        status,
        emailVerified: false,
        roles: ['USER', 'MODERATOR'],
        activeSessionCount: 0,
      },
    };
  }

  beforeEach(async () => {
    await withLocale('en');
    getUser.mockReset();
  });

  it.each<AuthUserStatus>(['ERASED', 'ERASURE_IN_PROGRESS'])('offers only actions that take access away for %s', async (status) => {
    getUser.mockResolvedValue(erasureLocked(status));
    renderPage(['SUPER_ADMIN']);

    expect(
      await screen.findByText(
        'This account is deleted or being deleted. Only actions that take access away are available.',
      ),
    ).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Suspend' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Reactivate' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Resend verification' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /^Grant / })).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Revoke all sessions' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Revoke Moderator' })).toBeInTheDocument();
  });

  it('says so in Turkish', async () => {
    await withLocale('tr');
    getUser.mockResolvedValue(erasureLocked('ERASED'));
    renderPage(['SUPER_ADMIN']);

    expect(
      await screen.findByText(
        'Bu hesap silindi ya da silinmekte. Yalnızca erişimi kaldıran işlemler kullanılabilir.',
      ),
    ).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Askıya al' })).not.toBeInTheDocument();
  });

  it('keeps every action for an account that is not being erased', async () => {
    getUser.mockResolvedValue({ ...detail, user: { ...detail.user, emailVerified: false } });
    renderPage(['SUPER_ADMIN']);

    expect(await screen.findByRole('button', { name: 'Suspend' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Resend verification' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Grant Moderator' })).toBeInTheDocument();
    expect(
      screen.queryByText(
        'This account is deleted or being deleted. Only actions that take access away are available.',
      ),
    ).not.toBeInTheDocument();
  });
});

/** #680: Turkish confirmations ask a question in "siz" instead of giving the admin a bare command. */
describe('AdminUserDetailPage Turkish confirmations', () => {
  beforeEach(async () => {
    await withLocale('tr');
    getUser.mockReset().mockResolvedValue(detail);
  });

  it('asks whether to grant the role', async () => {
    const user = userEvent.setup();
    renderPage();

    await user.click(await screen.findByRole('button', { name: 'Moderatör ver' }));
    expect(
      within(screen.getByRole('dialog')).getByText(
        'driver@example.test için Moderatör rolü verilsin mi?',
      ),
    ).toBeInTheDocument();
  });

  it('says what revoking every session does', async () => {
    const user = userEvent.setup();
    renderPage();

    await user.click(await screen.findByRole('button', { name: 'Tüm oturumları iptal et' }));
    expect(
      within(screen.getByRole('dialog')).getByText(
        'Bu kullanıcının tüm aktif yenileme jetonları geçersiz kılınır.',
      ),
    ).toBeInTheDocument();
  });
});

/** #674: the action toast showed any error's own message, so a refusal showed the backend's English. */
describe('AdminUserDetailPage action errors', () => {
  const lastSuperAdmin: AdminUserDetail = {
    ...detail,
    user: { ...detail.user, roles: ['USER', 'SUPER_ADMIN'] },
  };

  beforeEach(async () => {
    await withLocale('tr');
    getUser.mockReset().mockResolvedValue(lastSuperAdmin);
    suspendUser.mockReset();
    vi.spyOn(toast, 'showError').mockImplementation(() => undefined);
    vi.spyOn(toast, 'showSuccess').mockImplementation(() => undefined);
  });

  async function suspendWithReason() {
    const user = userEvent.setup();
    await user.click(await screen.findByRole('button', { name: 'Askıya al' }));
    const dialog = screen.getByRole('dialog');
    await user.type(within(dialog).getByRole('textbox'), 'Test nedeni');
    await user.click(within(dialog).getByRole('button', { name: 'Askıya al' }));
  }

  it('announces a refused action once, from the error catalogue, never the backend text', async () => {
    const backendText = 'Cannot remove or demote the final SUPER_ADMIN.';
    suspendUser.mockRejectedValue(
      toParkioError(409, {
        code: 'LAST_SUPER_ADMIN',
        message: backendText,
        traceId: 'trace-674',
        timestamp: '2026-11-30T10:00:00Z',
      }),
    );
    renderPage(['SUPER_ADMIN']);

    await suspendWithReason();

    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent(API_ERROR_CATALOGUE.LAST_SUPER_ADMIN.tr);
    expect(screen.queryByText(backendText)).not.toBeInTheDocument();
    // The alert speaks; a toast with the same text would say it twice.
    expect(toast.showError).not.toHaveBeenCalled();
  });

  function apiError(status: number, code: string) {
    return toParkioError(status, {
      code,
      message: 'Backend text that is never shown.',
      traceId: 'trace-39',
      timestamp: '2026-12-09T10:00:00Z',
    });
  }

  // E2E-WD-39: another tab suspended the account first. auth-service answers 400
  // INVALID_ADMIN_ACTION ("already suspended"); a 409 means the same.
  it.each([
    [400, 'INVALID_ADMIN_ACTION'],
    [409, 'INVALID_ADMIN_ACTION'],
  ])('closes the dialog after a %i %s and shows the account as it is now, with the reason', async (status, code) => {
    getUser.mockReset().mockResolvedValueOnce(lastSuperAdmin).mockResolvedValue({
      ...lastSuperAdmin,
      user: { ...lastSuperAdmin.user, status: 'SUSPENDED' },
    });
    suspendUser.mockRejectedValue(apiError(status, code));
    renderPage(['SUPER_ADMIN']);

    await suspendWithReason();

    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    expect(await screen.findByRole('button', { name: 'Yeniden etkinleştir' })).toBeInTheDocument();
    expect(getUser).toHaveBeenCalledTimes(2);
    const block = screen.getByText(/İşlem reddedildi/).parentElement;
    // The opener ("Askıya al") is gone after the refetch: the keyboard is on the refusal.
    expect(screen.queryByRole('button', { name: 'Askıya al' })).not.toBeInTheDocument();
    expect(block).toHaveFocus();
    expect(block).toHaveTextContent(API_ERROR_CATALOGUE.INVALID_ADMIN_ACTION.tr);
    expect(block).toHaveTextContent('INVALID_ADMIN_ACTION');
    expect(block).not.toHaveTextContent('Backend text that is never shown.');

    // A later dialog starts clean, and cancelling it does not bring the old refusal back.
    const user = userEvent.setup();
    const opener = screen.getByRole('button', { name: 'Yeniden etkinleştir' });
    await user.click(opener);
    expect(screen.queryByText(/İşlem reddedildi/)).not.toBeInTheDocument();
    await user.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'İptal' }));
    expect(screen.queryByText(/İşlem reddedildi/)).not.toBeInTheDocument();
    // A cancelled dialog still gives the focus back to the button that opened it.
    expect(opener).toHaveFocus();
  });

  it.each([
    [400, 'MALFORMED_REQUEST'],
    [422, 'VALIDATION_ERROR'],
    [429, 'RATE_LIMITED'],
  ])('keeps the dialog and the typed reason after a %i, with the error inside it', async (status, code) => {
    suspendUser.mockRejectedValue(apiError(status, code));
    renderPage(['SUPER_ADMIN']);

    await suspendWithReason();

    const dialog = await screen.findByRole('dialog');
    expect(await within(dialog).findByRole('alert')).toHaveTextContent(code);
    expect(toast.showError).not.toHaveBeenCalled();
    expect(within(dialog).getByRole('textbox')).toHaveValue('Test nedeni');
    expect(screen.queryByText(/İşlem reddedildi/)).not.toBeInTheDocument();
    expect(getUser).toHaveBeenCalledTimes(1);
  });

  it('shows the generic failure in the dialog for an error without an API response', async () => {
    suspendUser.mockRejectedValue(new Error('socket hang up'));
    renderPage(['SUPER_ADMIN']);

    await suspendWithReason();

    const dialog = await screen.findByRole('dialog');
    expect(await within(dialog).findByRole('alert')).toHaveTextContent('İşlem başarısız');
    expect(screen.queryByText('socket hang up')).not.toBeInTheDocument();
    expect(within(dialog).getByRole('textbox')).toHaveValue('Test nedeni');
  });
});

describe('AdminUserDetailPage after an action', () => {
  beforeEach(() => {
    getUser.mockReset().mockResolvedValue(detail);
    suspendUser.mockReset().mockResolvedValue(undefined);
  });

  it('leads back to the users list the admin came from', async () => {
    renderWithProviders(
      <Routes>
        <Route path="/admin/users/:id" element={<AdminUserDetailPage />} />
      </Routes>,
      {
        authRoles: ['ADMIN'],
        initialEntries: [
          { pathname: `/admin/users/${USER_ID}`, state: { usersSearch: '?q=driver&status=ACTIVE&page=2' } },
        ],
      },
    );

    expect(await screen.findByRole('link', { name: 'Users' })).toHaveAttribute(
      'href',
      '/admin/users?q=driver&status=ACTIVE&page=2',
    );
  });

  it('marks the users list, the counts and the audit trail out of date', async () => {
    const user = userEvent.setup();
    const { queryClient } = renderPage();
    for (const key of [
      ['admin', 'users', '', '', 0],
      ['admin', 'security'],
      ['admin', 'audit', 0, '', ''],
    ]) {
      queryClient.setQueryData(key, { cached: true });
    }

    await user.click(await screen.findByRole('button', { name: 'Suspend' }));
    await user.type(reasonField(), 'spam');
    await user.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Suspend' }));

    await waitFor(() =>
      expect(queryClient.getQueryState(['admin', 'users', '', '', 0])?.isInvalidated).toBe(true),
    );
    expect(queryClient.getQueryState(['admin', 'security'])?.isInvalidated).toBe(true);
    expect(queryClient.getQueryState(['admin', 'audit', 0, '', ''])?.isInvalidated).toBe(true);
  });

  it('leads back to the users list from an account that cannot be loaded', async () => {
    getUser.mockReset().mockRejectedValue(new Error('offline'));
    renderWithProviders(
      <Routes>
        <Route path="/admin/users/:id" element={<AdminUserDetailPage />} />
      </Routes>,
      {
        authRoles: ['ADMIN'],
        initialEntries: [{ pathname: `/admin/users/${USER_ID}`, state: { usersSearch: '?q=driver' } }],
      },
    );

    const back = await screen.findByRole('link', { name: 'Back to the users list' });
    // It stands alone, so its colour is not enough to tell it from text.
    expect(back.className.split(/\s+/)).toContain('underline');
    expect(back).toHaveAttribute(
      'href',
      '/admin/users?q=driver',
    );
  });

  it('asks again for an account that failed to load', async () => {
    const user = userEvent.setup();
    getUser.mockReset().mockRejectedValueOnce(new Error('offline')).mockResolvedValue(detail);
    renderPage();

    await user.click(await screen.findByRole('button', { name: 'Try again' }));

    expect(await screen.findByRole('button', { name: 'Suspend' })).toBeInTheDocument();
  });
});

// One verification mail per address and cooldown: the refusal must not read like a failure.
describe('AdminUserDetailPage verification mail too soon', () => {
  const pending: AdminUserDetail = {
    ...detail,
    user: { ...detail.user, status: 'PENDING_VERIFICATION', emailVerified: false },
  };

  beforeEach(() => {
    getUser.mockReset().mockResolvedValue(pending);
    resendVerification.mockReset();
  });

  function tooSoon(retryAfterMs?: number) {
    return toParkioError(
      429,
      {
        code: 'RATE_LIMITED',
        message: 'Backend text that is never shown.',
        traceId: 'trace-429',
        timestamp: '2026-12-22T10:00:00Z',
      },
      { retryAfterMs },
    );
  }

  async function resend() {
    const user = userEvent.setup();
    await user.click(await screen.findByRole('button', { name: 'Resend verification' }));
    const dialog = await screen.findByRole('dialog');
    const reason = within(dialog).queryByRole('textbox');
    if (reason) await user.type(reason, 'asked by phone');
    await user.click(within(dialog).getByRole('button', { name: 'Resend' }));
    return within(await screen.findByRole('dialog')).findByRole('alert');
  }

  it('says that a mail was just sent, and when to try again', async () => {
    resendVerification.mockRejectedValue(tooSoon(42_000));
    renderPage();

    const alert = await resend();
    expect(alert).toHaveTextContent('A verification email was just sent to this account');
    expect(alert).toHaveTextContent(/42 seconds/);
    expect(alert).not.toHaveTextContent('Backend text that is never shown.');
  });

  it('asks to wait when the server names no time', async () => {
    resendVerification.mockRejectedValue(tooSoon());
    renderPage();

    expect(await resend()).toHaveTextContent('Please wait a moment and try again.');
  });
});

describe('AdminUserDetailPage recent actions', () => {
  it('says what an action on the account changed', async () => {
    getUser.mockReset().mockResolvedValue({
      ...detail,
      recentAuditEvents: [
        {
          id: 'event-1',
          occurredAt: '2026-12-20T09:00:00Z',
          actorUserId: SIGNED_IN_USER_ID,
          actorRoles: 'SUPER_ADMIN',
          actionType: 'ADMIN_USER_ROLE_GRANTED',
          targetResourceType: 'AuthUser',
          targetResourceId: USER_ID,
          result: 'SUCCESS',
          reason: 'new moderator',
          correlationId: 'corr-1',
          details: { role: 'MODERATOR' },
        },
      ],
    });
    renderPage();

    const event = (await screen.findByText('Role: Moderator')).closest('li');
    // To the second, as in the audit list: the order within a minute matters.
    expect(event).toHaveTextContent(/\d{1,2}:\d{2}:00\b/);
  });
});

describe('AdminUserDetailPage with a malformed id (VWB-02)', () => {
  it('asks nothing of the server, says the link is invalid and leads back to the list', async () => {
    getUser.mockReset().mockResolvedValue(detail);
    renderWithProviders(
      <Routes>
        <Route path="/admin/users/:id" element={<AdminUserDetailPage />} />
      </Routes>,
      { authRoles: ['ADMIN'], initialEntries: ['/admin/users/not-a-uuid'] },
    );

    expect(await screen.findByText('Invalid user link')).toBeInTheDocument();
    const back = screen.getByRole('link', { name: 'Back to the users list' });
    expect(back.className.split(/\s+/)).toContain('underline');
    expect(back).toHaveAttribute('href', '/admin/users');
    expect(screen.queryByRole('button', { name: 'Try again' })).not.toBeInTheDocument();
    expect(getUser).not.toHaveBeenCalled();
  });
});

// The window gets the focus back and the refresh fails: nothing that was loaded or typed is lost (RVP-7).
describe('AdminUserDetailPage after a refresh that fails', () => {
  const failed = 'Could not refresh. This is the data as it was last loaded.';
  const refuse = (status: number, code: string) =>
    toParkioError(status, { code, message: 'No.', traceId: 'trace-1', timestamp: '2026-12-22T10:00:00Z' });

  it('keeps the account, the open dialog and the typed reason, and asks again on request', async () => {
    getUser.mockReset().mockResolvedValue(detail);
    const user = userEvent.setup();
    const { queryClient } = renderPage();
    await user.click(await screen.findByRole('button', { name: 'Suspend' }));
    await user.type(reasonField(), 'spam in three spots');

    getUser.mockRejectedValue(refuse(503, 'SERVICE_UNAVAILABLE'));
    await act(() => queryClient.refetchQueries());

    expect(await screen.findByText(failed)).toBeInTheDocument();
    expect(reasonField()).toHaveValue('spam in three spots');
    expect(screen.getByRole('heading', { name: 'driver@example.test' })).toBeInTheDocument();

    await user.keyboard('{Escape}');
    getUser.mockResolvedValue(detail);
    await user.click(screen.getByRole('button', { name: 'Try again' }));
    await waitFor(() => expect(screen.queryByText(failed)).not.toBeInTheDocument());
    expect(screen.getByRole('heading', { name: 'driver@example.test' })).toBeInTheDocument();
  });

  it.each([
    [403, 'FORBIDDEN'],
    [404, 'USER_NOT_FOUND'],
  ])('shows no account the server no longer gives out (%d)', async (status, code) => {
    getUser.mockReset().mockResolvedValue(detail);
    const { queryClient } = renderPage();
    await screen.findByRole('button', { name: 'Suspend' });

    getUser.mockRejectedValue(refuse(status, code));
    await act(() => queryClient.refetchQueries());

    expect(await screen.findByRole('link', { name: 'Back to the users list' })).toBeInTheDocument();
    expect(screen.queryByText('driver@example.test')).not.toBeInTheDocument();
  });

  it('does not open the dialog again, without its reason, once the account can be read again', async () => {
    getUser.mockReset().mockResolvedValue(detail);
    const user = userEvent.setup();
    const { queryClient } = renderPage();
    await user.click(await screen.findByRole('button', { name: 'Suspend' }));
    await user.type(reasonField(), 'spam');
    getUser.mockRejectedValue(refuse(404, 'USER_NOT_FOUND'));
    await act(() => queryClient.refetchQueries());
    await screen.findByRole('link', { name: 'Back to the users list' });

    getUser.mockResolvedValue(detail);
    await user.click(screen.getByRole('button', { name: 'Try again' }));

    expect(await screen.findByRole('heading', { name: 'driver@example.test' })).toBeInTheDocument();
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  });

  it('does not say the account is shown as it is now when that read failed', async () => {
    getUser.mockReset().mockResolvedValue(detail);
    suspendUser.mockReset().mockImplementation(async () => {
      getUser.mockRejectedValue(refuse(503, 'SERVICE_UNAVAILABLE'));
      throw refuse(409, 'INVALID_ADMIN_ACTION');
    });
    const user = userEvent.setup();
    renderPage();
    await user.click(await screen.findByRole('button', { name: 'Suspend' }));
    await user.type(reasonField(), 'spam');
    await user.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Suspend' }));

    expect(await screen.findByText(failed)).toBeInTheDocument();
    expect(screen.queryByText(/The page now shows the account as it is now/)).not.toBeInTheDocument();
  });
});

// The browser's Back menu goes over several entries at once: from one account straight to another.
describe('AdminUserDetailPage when the address names another account', () => {
  const OTHER_ID = '11111111-0000-0000-0000-000000000002';
  const other: AdminUserDetail = { ...detail, user: { ...detail.user, id: OTHER_ID, email: 'other@example.test' } };
  const refused = toParkioError(409, {
    code: 'INVALID_ADMIN_ACTION',
    message: 'No.',
    traceId: 'trace-2',
    timestamp: '2026-12-24T10:00:00Z',
  });

  beforeEach(() => {
    getUser.mockReset().mockImplementation(async (id: string) => (id === OTHER_ID ? other : detail));
    suspendUser.mockReset().mockResolvedValue(undefined);
  });

  /** The question before suspending the first account, with a reason; `back` leads over the list to the other one. */
  async function askToSuspend({ otherIsRead = true } = {}) {
    const user = userEvent.setup();
    const { router, queryClient } = renderWithProviders(
      <Routes>
        <Route path="/admin/users/:id" element={<AdminUserDetailPage />} />
      </Routes>,
      {
        authRoles: ['ADMIN'],
        initialEntries: [`/admin/users/${OTHER_ID}`, '/admin/users', `/admin/users/${USER_ID}`],
      },
    );
    if (otherIsRead) queryClient.setQueryData(adminKeys.userDetail(OTHER_ID), other);
    await user.click(await screen.findByRole('button', { name: 'Suspend' }));
    await user.type(reasonField(), 'spam');
    return { user, back: () => act(() => router.navigate(-2)) };
  }

  it.each([
    ['still known', true],
    ['read anew', false],
  ])('closes the open dialog and sends nothing, with the other account %s', async (_case, otherIsRead) => {
    const { user, back } = await askToSuspend({ otherIsRead });

    await back();
    expect(await screen.findByRole('heading', { name: 'other@example.test' })).toBeInTheDocument();
    // Somebody who was about to confirm the first one still presses Enter.
    await user.keyboard('{Enter}');

    expect(suspendUser).not.toHaveBeenCalled();
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Suspend' }));
    expect(screen.getByRole('dialog')).toHaveAccessibleDescription(/other@example\.test/);
    expect(reasonField()).toHaveValue('');
  });

  it.each([
    [
      'a refusal',
      refused,
      'driver@example.test: The action was not carried out. This administrative action is invalid.',
    ],
    [
      'a lost connection',
      new Error('offline'),
      'driver@example.test: We did not hear back, so it may have gone through all the same. Check before you try again.',
    ],
  ])('tells %s of the account left behind in a message, not on the other one', async (_case, error, says) => {
    let fail!: (error: Error) => void;
    suspendUser.mockImplementation(() => new Promise((_, reject) => (fail = reject)));
    const said = vi.spyOn(toast, 'showError').mockImplementation(() => undefined);
    const { user, back } = await askToSuspend();
    await user.keyboard('{Enter}');
    expect(suspendUser).toHaveBeenCalledExactlyOnceWith(USER_ID, { reason: 'spam' });

    await back();
    expect(screen.getByRole('heading', { name: 'other@example.test' })).toBeInTheDocument();
    await act(async () => fail(error));

    await waitFor(() => expect(said).toHaveBeenCalledExactlyOnceWith(says));
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  });

  it('names the account left behind when its action is done, too', async () => {
    let done!: () => void;
    suspendUser.mockImplementation(() => new Promise<void>((resolve) => (done = resolve)));
    const said = vi.spyOn(toast, 'showSuccess').mockImplementation(() => undefined);
    const { user, back } = await askToSuspend();
    await user.keyboard('{Enter}');

    await back();
    await act(async () => done());

    await waitFor(() => expect(said).toHaveBeenCalledExactlyOnceWith('driver@example.test: Admin action completed'));
  });
});

// auth-service refuses every action of a plain admin on a super admin's account (RVP-11).
describe("AdminUserDetailPage on a super admin's account", () => {
  const superAdmin: AdminUserDetail = {
    ...detail,
    user: { ...detail.user, roles: ['USER', 'ADMIN', 'SUPER_ADMIN'], emailVerified: false },
    sessions: [
      {
        sessionId: '33333333-0000-0000-0000-000000000001',
        createdAt: '2026-12-20T09:00:00Z',
        expiresAt: '2027-01-20T09:00:00Z',
        revoked: false,
        revokedReason: null,
      } as AdminUserDetail['sessions'][number],
    ],
  };
  const note = "This is a super admin's account. Only a super admin can act on it.";

  it.each<[string, AdminUserDetail['user']['status']]>([
    ['an active', 'ACTIVE'],
    ['a suspended', 'SUSPENDED'],
    ['an erased', 'ERASED'],
  ])('offers a plain admin nothing on %s one, and says why once', async (_name, status) => {
    getUser.mockReset().mockResolvedValue({ ...superAdmin, user: { ...superAdmin.user, status } });
    renderPage(['ADMIN']);

    expect(await screen.findByText(note)).toBeInTheDocument();
    const page = screen.getByText(note).closest('main') ?? document.body;
    expect(within(page).queryAllByRole('button')).toEqual([]);
    expect(screen.queryByText(/requires the Super admin role/)).not.toBeInTheDocument();
    expect(screen.queryByText(/Only actions that take access away/)).not.toBeInTheDocument();
  });

  it('offers a super admin the actions', async () => {
    getUser.mockReset().mockResolvedValue(superAdmin);
    renderPage(['SUPER_ADMIN']);

    expect(await screen.findByRole('button', { name: 'Suspend' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Revoke all sessions' })).toBeInTheDocument();
    expect(screen.queryByText(note)).not.toBeInTheDocument();
  });

  it('offers a plain admin the actions on any other account', async () => {
    getUser.mockReset().mockResolvedValue({ ...detail, user: { ...detail.user, roles: ['USER', 'ADMIN'] } });
    renderPage(['ADMIN']);

    expect(await screen.findByRole('button', { name: 'Suspend' })).toBeInTheDocument();
    expect(screen.queryByText(note)).not.toBeInTheDocument();
  });
});

describe('AdminUserDetailPage role names (RVP-21)', () => {
  it.each([
    ['en', 'Granting or revoking the Admin or Super admin role requires the Super admin role.'],
    ['tr', 'Yönetici veya Süper Yönetici rolünü vermek ya da kaldırmak için Süper Yönetici olmanız gerekir.'],
  ] as const)('names the roles as the badges do, not by their code (%s)', async (locale, sentence) => {
    await withLocale(locale);
    getUser.mockReset().mockResolvedValue(detail);
    renderPage(['ADMIN']);

    expect(await screen.findByText(sentence)).toBeInTheDocument();
    expect(screen.queryByText(/ADMIN/)).not.toBeInTheDocument();
  });
});
