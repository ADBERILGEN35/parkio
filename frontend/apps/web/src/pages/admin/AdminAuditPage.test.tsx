import type { AdminAuditEvent, AdminAuditListParams, AdminPage } from '@parkio/types';
import { screen, waitFor } from '@testing-library/react';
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
    targetResourceType: 'AUTH_USER',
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

    expect(await screen.findByText('ADMIN_USER_SUSPENDED')).toBeInTheDocument();
    expect(screen.queryByText('ADMIN_USER_REACTIVATED')).not.toBeInTheDocument();
    expect(listAuditEvents).toHaveBeenLastCalledWith(
      expect.objectContaining({ correlationId: MATCHING_ID, page: 0 }),
    );
  });

  it('starts the search from the first page', async () => {
    const user = userEvent.setup();
    renderPage('/admin/audit?page=2');
    expect(await screen.findByText('ADMIN_USER_REACTIVATED')).toBeInTheDocument();

    await user.type(screen.getByRole('textbox', { name: 'Correlation id' }), MATCHING_ID);

    expect(await screen.findByText('ADMIN_USER_SUSPENDED')).toBeInTheDocument();
    expect(listAuditEvents).toHaveBeenLastCalledWith(
      expect.objectContaining({ correlationId: MATCHING_ID, page: 0 }),
    );
  });

  it('waits for typing to pause before it searches', async () => {
    const user = userEvent.setup();
    renderPage('/admin/audit');
    expect(await screen.findByText('ADMIN_USER_REACTIVATED')).toBeInTheDocument();

    await user.type(screen.getByRole('textbox', { name: 'Correlation id' }), MATCHING_ID);

    expect(await screen.findByText('ADMIN_USER_SUSPENDED')).toBeInTheDocument();
    // One exact-match search for the whole id, not one for every prefix typed on the way.
    const searched = listAuditEvents.mock.calls
      .map(([params]) => (params as AdminAuditListParams).correlationId)
      .filter((id) => id !== undefined);
    expect(searched).toEqual([MATCHING_ID]);
  });

  it('keeps a result filter chosen while the search waits for typing to pause', async () => {
    const user = userEvent.setup();
    renderPage('/admin/audit');
    expect(await screen.findByText('ADMIN_USER_REACTIVATED')).toBeInTheDocument();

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
    expect(await screen.findByText('ADMIN_USER_REACTIVATED')).toBeInTheDocument();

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
    expect(await screen.findByText('ADMIN_USER_REACTIVATED')).toBeInTheDocument();

    await user.click(screen.getByRole('link', { name: 'Open the older event' }));

    expect(await screen.findByText('ADMIN_USER_SUSPENDED')).toBeInTheDocument();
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
    expect(screen.queryByText('ADMIN_USER_REACTIVATED')).not.toBeInTheDocument();
  });
});
