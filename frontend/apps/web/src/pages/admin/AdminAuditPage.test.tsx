import type { AdminAuditDetails, AdminAuditEvent, AdminAuditListParams, AdminPage } from '@parkio/types';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { Link, Route, Routes, useNavigate } from 'react-router-dom';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { renderWithProviders } from '@/test/utils';
import { AdminAuditPage } from './AdminAuditPage';

const listAuditEvents = vi.fn();

vi.mock('@/app/AppRuntimeContext', async () => {
  const actual = await vi.importActual<typeof import('@/app/AppRuntimeContext')>(
    '@/app/AppRuntimeContext',
  );
  return {
    ...actual,
    useParkioSdk: () => ({ adminApi: { listAuditEvents } }),
  };
});

const MATCHING_ID = 'corr-older-suspension';

function auditEvent(id: string, actionType: AdminAuditEvent['actionType'], correlationId: string): AdminAuditEvent {
  return {
    id,
    occurredAt: '2026-11-20T09:00:00Z',
    actorUserId: 'aaaaaaaa-0000-0000-0000-000000000001',
    actorRoles: 'ADMIN',
    actionType,
    targetResourceType: 'AuthUser',
    targetResourceId: null,
    result: 'SUCCESS',
    reason: null,
    correlationId,
  };
}

/** Newest event, on the first page of the unfiltered list. */
const recentEvent = auditEvent('event-recent', 'ADMIN_USER_REACTIVATED', 'corr-recent');
/** Older event that only a search across every page can find. */
const olderEvent = auditEvent('event-older', 'ADMIN_USER_SUSPENDED', MATCHING_ID);

function pageOf(content: AdminAuditEvent[]): AdminPage<AdminAuditEvent> {
  return { content, page: 0, size: 25, totalElements: content.length, totalPages: 3 };
}

function BackButton() {
  const navigate = useNavigate();
  return (
    <button type="button" onClick={() => navigate(-1)}>
      Go back
    </button>
  );
}

function renderPage(path: string) {
  return renderWithProviders(
    <Routes>
      <Route path="/admin/audit" element={<AdminAuditPage />} />
    </Routes>,
    { authRoles: ['ADMIN'], initialEntries: [path] },
  );
}

// The one-shot command that deletes an account on request by e-mail acts for no account.
describe('AdminAuditPage with a row of the host command (CT-1)', () => {
  it('names the action and the command, and links to no account for it', async () => {
    const target = 'aaaaaaaa-0000-0000-0000-000000000009';
    listAuditEvents.mockReset().mockResolvedValue(
      pageOf([
        {
          ...auditEvent('event-deletion', 'ADMIN_USER_DELETION_REQUESTED', 'corr-deletion'),
          actorUserId: '00000000-0000-0000-0000-000000000000',
          actorRoles: 'HOST_COMMAND',
          targetResourceId: target,
        },
      ]),
    );
    renderPage('/admin/audit');

    const event = (await screen.findByText('Account deletion requested')).closest('li')!;
    expect(event).toHaveTextContent(/actor Server command/);
    expect(event).not.toHaveTextContent(/HOST_COMMAND|00000000-0000/);
    expect(within(event).getAllByRole('link').map((link) => link.getAttribute('href'))).toEqual([
      `/admin/users/${target}`,
    ]);
  });
});

describe('AdminAuditPage correlation search', () => {
  beforeEach(() => {
    // Like auth-service: the correlation filter applies to the whole log before paging.
    listAuditEvents.mockReset().mockImplementation(async (params: AdminAuditListParams) => {
      if (params.correlationId === undefined) return pageOf([recentEvent]);
      return pageOf(params.correlationId === MATCHING_ID ? [olderEvent] : []);
    });
  });

  it('asks the server for the correlation id instead of filtering the loaded page', async () => {
    renderPage(`/admin/audit?correlationId=${MATCHING_ID}`);

    expect(await screen.findByText('Account suspended')).toBeInTheDocument();
    expect(screen.queryByText('Account reactivated')).not.toBeInTheDocument();
    expect(listAuditEvents).toHaveBeenLastCalledWith(
      expect.objectContaining({ correlationId: MATCHING_ID, page: 0 }),
    );
  });

  it('shows the time of an event to the second (LK-16)', async () => {
    renderPage('/admin/audit');

    const event = (await screen.findByText('Account reactivated')).closest('li');
    expect(event).toHaveTextContent(/\d{1,2}:\d{2}:00\b/);
  });

  it('starts the search from the first page', async () => {
    const user = userEvent.setup();
    renderPage('/admin/audit?page=2');
    expect(await screen.findByText('Account reactivated')).toBeInTheDocument();

    await user.type(screen.getByRole('textbox', { name: 'Correlation id' }), MATCHING_ID);

    expect(await screen.findByText('Account suspended')).toBeInTheDocument();
    expect(listAuditEvents).toHaveBeenLastCalledWith(
      expect.objectContaining({ correlationId: MATCHING_ID, page: 0 }),
    );
  });

  it('waits for typing to pause before it searches', async () => {
    const user = userEvent.setup();
    renderPage('/admin/audit');
    expect(await screen.findByText('Account reactivated')).toBeInTheDocument();

    await user.type(screen.getByRole('textbox', { name: 'Correlation id' }), MATCHING_ID);

    expect(await screen.findByText('Account suspended')).toBeInTheDocument();
    // One exact-match search for the whole id, not one for every prefix typed on the way.
    const searched = listAuditEvents.mock.calls
      .map(([params]) => (params as AdminAuditListParams).correlationId)
      .filter((id) => id !== undefined);
    expect(searched).toEqual([MATCHING_ID]);
  });

  it('keeps a result filter chosen while the search waits for typing to pause', async () => {
    const user = userEvent.setup();
    renderPage('/admin/audit');
    expect(await screen.findByText('Account reactivated')).toBeInTheDocument();

    await user.type(screen.getByRole('textbox', { name: 'Correlation id' }), MATCHING_ID);
    // Within the debounce window: the delayed search must not write the URL it saw when scheduled.
    await user.selectOptions(screen.getByRole('combobox', { name: /^Result/ }), 'FAILURE');

    await waitFor(() =>
      expect(listAuditEvents).toHaveBeenLastCalledWith(
        expect.objectContaining({ correlationId: MATCHING_ID, result: 'FAILURE', page: 0 }),
      ),
    );
    expect(screen.getByRole('combobox', { name: /^Result/ })).toHaveValue('FAILURE');
  });

  it('keeps a Back navigation made while the search waits for typing to pause', async () => {
    const user = userEvent.setup();
    renderWithProviders(
      <Routes>
        <Route
          path="/admin/audit"
          element={
            <>
              <AdminAuditPage />
              <BackButton />
            </>
          }
        />
      </Routes>,
      { authRoles: ['ADMIN'], initialEntries: ['/admin/audit', '/admin/audit?result=FAILURE'] },
    );
    expect(await screen.findByText('Account reactivated')).toBeInTheDocument();

    await user.type(screen.getByRole('textbox', { name: 'Correlation id' }), MATCHING_ID);
    await user.click(screen.getByRole('button', { name: 'Go back' }));

    // The search lands on the page Back returned to, without the result filter Back left behind.
    await waitFor(() =>
      expect(listAuditEvents).toHaveBeenLastCalledWith(
        expect.objectContaining({ correlationId: MATCHING_ID, result: undefined, page: 0 }),
      ),
    );
    expect(screen.getByRole('combobox', { name: /^Result/ })).toHaveValue('');
  });

  it('shows the id the URL searches for when the URL changes from outside the field', async () => {
    const user = userEvent.setup();
    renderWithProviders(
      <Routes>
        <Route
          path="/admin/audit"
          element={
            <>
              <AdminAuditPage />
              <Link to={`/admin/audit?correlationId=${MATCHING_ID}`}>Open the older event</Link>
            </>
          }
        />
      </Routes>,
      { authRoles: ['ADMIN'], initialEntries: ['/admin/audit'] },
    );
    expect(await screen.findByText('Account reactivated')).toBeInTheDocument();

    await user.click(screen.getByRole('link', { name: 'Open the older event' }));

    expect(await screen.findByText('Account suspended')).toBeInTheDocument();
    expect(screen.getByRole('textbox', { name: 'Correlation id' })).toHaveValue(MATCHING_ID);
  });

  it('says so when no event matches', async () => {
    renderPage('/admin/audit?correlationId=corr-unknown');

    expect(await screen.findByText('No matching audit events')).toBeInTheDocument();
    await waitFor(() =>
      expect(listAuditEvents).toHaveBeenLastCalledWith(
        expect.objectContaining({ correlationId: 'corr-unknown' }),
      ),
    );
    expect(screen.queryByText('Account reactivated')).not.toBeInTheDocument();
  });
});

describe('AdminAuditPage pages', () => {
  it('keeps the keyboard on the button that leads to the last or the first page', async () => {
    listAuditEvents.mockReset().mockImplementation(async ({ page }: AdminAuditListParams) => ({
      ...pageOf([page === 0 ? recentEvent : olderEvent]),
      totalPages: 2,
    }));
    const user = userEvent.setup();
    renderPage('/admin/audit');
    expect(await screen.findByText('Account reactivated')).toBeInTheDocument();
    const next = screen.getByRole('button', { name: 'Next' });

    await user.click(next);
    expect(await screen.findByText('Account suspended')).toBeInTheDocument();
    expect(next).toHaveAttribute('aria-disabled', 'true');
    expect(next).toHaveFocus();

    await user.keyboard('{Enter}');
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(listAuditEvents).toHaveBeenCalledTimes(2);

    const previous = screen.getByRole('button', { name: 'Previous' });
    await user.click(previous);
    expect(await screen.findByText('Account reactivated')).toBeInTheDocument();
    expect(previous).toHaveAttribute('aria-disabled', 'true');
    expect(previous).toHaveFocus();
  });

  it('does not say that nothing matches before the next search has been answered', async () => {
    let answer!: () => void;
    listAuditEvents.mockReset().mockImplementation(({ result }: AdminAuditListParams) =>
      result === 'FAILURE'
        ? Promise.resolve(pageOf([]))
        : new Promise((resolve) => (answer = () => resolve(pageOf([recentEvent])))),
    );
    const user = userEvent.setup();
    renderPage('/admin/audit?result=FAILURE');
    expect(await screen.findByText('No matching audit events')).toBeInTheDocument();

    await user.selectOptions(screen.getByLabelText('Result'), 'SUCCESS');
    expect(await screen.findByRole('status', { name: 'Loading…' })).toBeInTheDocument();
    expect(screen.queryByText('No matching audit events')).not.toBeInTheDocument();

    answer();
    expect(await screen.findByText('Account reactivated')).toBeInTheDocument();
  });
});

describe('AdminAuditPage rows', () => {
  beforeEach(() => {
    listAuditEvents.mockReset();
  });

  it('names the action and links the accounts instead of printing stored constants', async () => {
    const targetId = 'bbbbbbbb-0000-0000-0000-000000000002';
    listAuditEvents.mockResolvedValue(
      pageOf([
        {
          ...auditEvent('event-role', 'ADMIN_USER_ROLE_GRANTED', 'corr-role'),
          actorRoles: 'ADMIN,USER',
          targetResourceId: targetId,
          result: 'FAILURE',
        },
      ]),
    );
    renderPage('/admin/audit');

    expect(await screen.findByText('Role granted')).toBeInTheDocument();
    expect(screen.queryByText('ADMIN_USER_ROLE_GRANTED')).not.toBeInTheDocument();
    expect(screen.queryByText(/AuthUser/)).not.toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'aaaaaaaa-0000-0000-0000-000000000001' })).toHaveAttribute(
      'href',
      '/admin/users/aaaaaaaa-0000-0000-0000-000000000001',
    );
    expect(screen.getByRole('link', { name: targetId })).toHaveAttribute('href', `/admin/users/${targetId}`);
  });

  it('names the accounts by address when the server does, with the id on the link', async () => {
    const targetId = 'bbbbbbbb-0000-0000-0000-000000000002';
    listAuditEvents.mockResolvedValue(
      pageOf([
        {
          ...auditEvent('event-named', 'ADMIN_USER_SUSPENDED', 'corr-named'),
          actorEmail: 'admin@example.test',
          targetResourceId: targetId,
          targetEmail: 'driver@example.test',
        },
      ]),
    );
    renderPage('/admin/audit');

    const target = await screen.findByRole('link', { name: 'driver@example.test' });
    expect(target).toHaveAttribute('href', `/admin/users/${targetId}`);
    expect(target).toHaveAttribute('title', targetId);
    expect(screen.getByRole('link', { name: 'admin@example.test' })).toHaveAttribute(
      'href',
      '/admin/users/aaaaaaaa-0000-0000-0000-000000000001',
    );
  });

  it.each<[string, AdminAuditEvent['actionType'], AdminAuditDetails, string]>([
    ['the role', 'ADMIN_USER_ROLE_GRANTED', { role: 'MODERATOR' }, 'Role: Moderator'],
    ['a role it does not know', 'ADMIN_USER_ROLE_GRANTED', { role: 'AUDITOR' }, 'Role: AUDITOR'],
    ['how many sessions ended', 'ADMIN_USER_SESSIONS_REVOKED', { revokedCount: 3 }, 'Sessions ended: 3'],
    ['that no session ended', 'ADMIN_USER_SESSIONS_REVOKED', { revokedCount: 0 }, 'Sessions ended: 0'],
    ['which session ended', 'ADMIN_SESSION_REVOKED', { sessionId: 'session-7' }, 'Session: session-7'],
    ['why it was refused', 'ADMIN_USER_SUSPENDED', { errorCode: 'LAST_SUPER_ADMIN' }, 'Error code: LAST_SUPER_ADMIN'],
    [
      'the moderation case behind it',
      'ADMIN_USER_SUSPENDED',
      { origin: 'MODERATION', caseId: 'case-9', caseReason: 'ABUSE_REPORT' },
      'Decided on a moderation case (opened for: Abuse or harassment) · Case: case-9',
    ],
    [
      'a moderation case opened for a reason it does not know',
      'ADMIN_USER_SUSPENDED',
      { origin: 'MODERATION', caseId: 'case-9', caseReason: '__proto__' },
      'Decided on a moderation case · Case: case-9',
    ],
  ])('says %s', async (_, actionType, details, text) => {
    listAuditEvents.mockResolvedValue(pageOf([{ ...auditEvent('event-details', actionType, 'corr'), details }]));
    renderPage('/admin/audit');

    expect(await screen.findByText(text)).toBeInTheDocument();
  });

  it('calls a result this build does not know unknown, not a failure', async () => {
    listAuditEvents.mockResolvedValue(
      pageOf([
        { ...auditEvent('event-failed', 'ADMIN_USER_SUSPENDED', 'corr-failed'), result: 'FAILURE' },
        {
          ...auditEvent('event-partial', 'ADMIN_USER_REACTIVATED', 'corr-partial'),
          result: 'PARTIAL' as AdminAuditEvent['result'],
        },
      ]),
    );
    renderPage('/admin/audit');

    expect(await screen.findByText('Unknown result (PARTIAL)')).toBeInTheDocument();
    // Only the failed row says Failure; the other one is the result filter's option.
    expect(screen.getAllByText('Failure').filter((node) => node.tagName !== 'OPTION')).toHaveLength(1);
  });

  it('wraps a long reason without spaces inside its row', async () => {
    const reason = 'R'.repeat(512);
    listAuditEvents.mockResolvedValue(
      pageOf([{ ...auditEvent('event-long', 'ADMIN_USER_REACTIVATED', 'corr-long'), reason }]),
    );
    renderPage('/admin/audit');

    const row = (await screen.findByText('Account reactivated')).closest('li');
    expect(row).toHaveTextContent(reason);
    expect(row).toHaveClass('break-words');
  });

  it('offers the last page on a page past the end', async () => {
    const user = userEvent.setup();
    listAuditEvents.mockImplementation(async ({ page }: AdminAuditListParams) => ({
      ...pageOf(page === 1 ? [recentEvent] : []),
      page: page ?? 0,
      totalElements: 26,
      totalPages: 2,
    }));
    renderPage('/admin/audit?page=98');

    await user.click(await screen.findByRole('button', { name: 'Go to the last page' }));

    expect(await screen.findByText('Account reactivated')).toBeInTheDocument();
    expect(listAuditEvents).toHaveBeenLastCalledWith(expect.objectContaining({ page: 1 }));
  });
});
