import {
  moderationActionsFor,
  type AuthRoleName,
  type ModerationAppeal,
  type ModerationCase,
} from '@parkio/types';
import { http, HttpResponse } from 'msw';
import { screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import { API_BASE, apiErrorBody, server } from '@/test/server';
import { renderWithProviders, withLocale } from '@/test/utils';
import { ModerationPage } from './ModerationPage';

const CASE_ID = '0b8f6c3a-0000-0000-0000-0000000000c1';

const openCase: ModerationCase = {
  id: CASE_ID,
  targetType: 'PARKING_SPOT',
  targetId: '0b8f6c3a-0000-0000-0000-0000000000c2',
  reason: 'FAKE_PHOTO',
  severity: 'HIGH',
  status: 'OPEN',
  assignedModeratorId: null,
  reportCount: 3,
  resolutionAction: null,
  resolutionNote: null,
  openedAt: '2026-06-11T09:00:00Z',
  updatedAt: '2026-06-11T09:00:00Z',
  resolvedAt: null,
};

const openAppeal: ModerationAppeal = {
  id: '0b8f6c3a-0000-0000-0000-0000000000a1',
  appealUserId: '0b8f6c3a-0000-0000-0000-0000000000a2',
  caseId: CASE_ID,
  note: 'Please reconsider.',
  status: 'OPEN',
  resolverModeratorId: null,
  resolutionNote: null,
  createdAt: '2026-06-11T09:30:00Z',
  resolvedAt: null,
};

function useModerationHandlers() {
  server.use(
    http.get(`${API_BASE}/notifications/me`, () => HttpResponse.json([])),
    http.get(`${API_BASE}/moderation/cases`, () => HttpResponse.json([openCase])),
    http.get(`${API_BASE}/moderation/cases/${CASE_ID}`, () => HttpResponse.json(openCase)),
    http.get(`${API_BASE}/moderation/appeals`, () => HttpResponse.json([openAppeal])),
    // The case detail also loads the targeted spot; these tests do not need it.
    http.get(`${API_BASE}/parking/spots/:spotId`, () =>
      HttpResponse.json({ code: 'SPOT_NOT_FOUND', message: 'Not found', traceId: 't' }, { status: 404 }),
    ),
  );
}

describe('ModerationPage', () => {
  it('renders the case queue with reason, severity and status', async () => {
    useModerationHandlers();
    renderWithProviders(<ModerationPage />, {
      authRoles: ['MODERATOR'],
      initialEntries: ['/moderation'],
    });

    expect(await screen.findByText('Fake photo')).toBeInTheDocument();
    expect(screen.getAllByText('High').length).toBeGreaterThan(0);
  });

  it('opens the case detail with an assign action when a case is selected', async () => {
    useModerationHandlers();
    renderWithProviders(<ModerationPage />, {
      authRoles: ['MODERATOR'],
      initialEntries: ['/moderation'],
    });
    const user = userEvent.setup();

    await user.click(await screen.findByRole('button', { name: /Fake photo/ }));

    expect(await screen.findByRole('button', { name: /Assign to me/ })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Resolve case' })).toBeInTheDocument();
  });

  it('renders appeal resolve controls for an open appeal to an admin', async () => {
    useModerationHandlers();
    renderWithProviders(<ModerationPage />, {
      authRoles: ['ADMIN'],
      initialEntries: ['/moderation'],
    });

    expect(await screen.findByRole('button', { name: 'Resolve appeal' })).toBeInTheDocument();
    expect(screen.getByText('Accept')).toBeInTheDocument();
    expect(screen.getByText('Reject')).toBeInTheDocument();
  });

  // #678: moderation-service resolves appeals for ADMIN only; a moderator reads the queue.
  it('shows a moderator the appeal queue without resolve controls', async () => {
    useModerationHandlers();
    renderWithProviders(<ModerationPage />, {
      authRoles: ['MODERATOR'],
      initialEntries: ['/moderation'],
    });

    expect(await screen.findByText('Please reconsider.')).toBeInTheDocument();
    expect(screen.getByText('Only an admin can resolve an appeal.')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Resolve appeal' })).not.toBeInTheDocument();
  });
});

/** The resolve action list a role gets for an open case (#678). */
async function offeredActions(roles: AuthRoleName[]): Promise<string[]> {
  renderWithProviders(<ModerationPage />, { authRoles: roles, initialEntries: ['/moderation'] });
  await userEvent.setup().click(await screen.findByRole('button', { name: /Fake photo/ }));
  const select = await screen.findByLabelText(/Resolve with action/);
  return within(select)
    .getAllByRole('option')
    .map((option) => option.textContent ?? '')
    .filter((label) => label !== 'Select an action…');
}

describe('ModerationPage resolve actions', () => {
  it('offers a moderator only the content actions moderation-service allows them', async () => {
    useModerationHandlers();
    expect(await offeredActions(['MODERATOR'])).toEqual(['Approve', 'Reject', 'Mark risky']);
  });

  it('offers an admin the account-level actions too', async () => {
    useModerationHandlers();
    expect(await offeredActions(['ADMIN'])).toEqual([
      'Approve',
      'Reject',
      'Mark risky',
      'Reduce trust',
      'Deduct points',
      'Suspend user',
      'Restore user',
    ]);
  });

  it('never offers MARK_FILLED, which moderation-service refuses for every role', async () => {
    useModerationHandlers();
    expect(await offeredActions(['SUPER_ADMIN'])).not.toContain('Mark filled');
  });

  it('offers a super admin the same actions as an admin', () => {
    expect(moderationActionsFor(['SUPER_ADMIN'])).toEqual(moderationActionsFor(['ADMIN']));
  });

  it('still shows a closed case resolved with MARK_FILLED in its history', async () => {
    useModerationHandlers();
    server.use(
      http.get(`${API_BASE}/moderation/cases/${CASE_ID}`, () =>
        HttpResponse.json({
          ...openCase,
          status: 'RESOLVED',
          resolutionAction: 'MARK_FILLED',
          resolvedAt: '2026-06-11T10:00:00Z',
        }),
      ),
    );
    renderWithProviders(<ModerationPage />, { authRoles: ['MODERATOR'], initialEntries: ['/moderation'] });

    await userEvent.setup().click(await screen.findByRole('button', { name: /Fake photo/ }));

    expect(await screen.findByText(/Mark filled/)).toBeInTheDocument();
  });

  it('keeps the moderator copy for a refused content action', async () => {
    await withLocale('tr');
    useModerationHandlers();
    server.use(
      http.post(`${API_BASE}/moderation/cases/${CASE_ID}/resolve`, () =>
        HttpResponse.json(apiErrorBody('FORBIDDEN', 'Moderator or admin role required.'), { status: 403 }),
      ),
    );
    const user = userEvent.setup();
    renderWithProviders(<ModerationPage />, { authRoles: ['MODERATOR'], initialEntries: ['/moderation'] });

    await user.click(await screen.findByRole('button', { name: /Sahte fotoğraf/ }));
    await user.selectOptions(await screen.findByLabelText(/Eylemle çöz/), 'APPROVE');
    await user.click(screen.getByRole('button', { name: 'Vakayı çöz' }));

    expect(await screen.findByText('Moderatör veya yönetici rolü gerekir.')).toBeInTheDocument();
    expect(screen.queryByText('Bu işlem için yönetici rolü gerekir.')).not.toBeInTheDocument();
  });

  it('shows a refused appeal resolution as needing the admin role, in Turkish', async () => {
    await withLocale('tr');
    useModerationHandlers();
    server.use(
      http.post(`${API_BASE}/moderation/appeals/${openAppeal.id}/resolve`, () =>
        HttpResponse.json(apiErrorBody('FORBIDDEN', 'Admin role required.'), { status: 403 }),
      ),
    );
    const user = userEvent.setup();
    renderWithProviders(<ModerationPage />, { authRoles: ['ADMIN'], initialEntries: ['/moderation'] });

    await user.click(await screen.findByLabelText('Kabul et'));
    await user.click(screen.getByRole('button', { name: 'İtirazı çöz' }));

    expect(await screen.findByText('Bu işlem için yönetici rolü gerekir.')).toBeInTheDocument();
    expect(screen.queryByText(/Admin role required/)).not.toBeInTheDocument();
  });

  it('shows a refused admin action as needing the admin role, in Turkish', async () => {
    await withLocale('tr');
    useModerationHandlers();
    server.use(
      http.post(`${API_BASE}/moderation/cases/${CASE_ID}/resolve`, () =>
        HttpResponse.json(
          {
            code: 'FORBIDDEN',
            message: 'Admin role required to suspend, restore, or apply trust/score penalties.',
            traceId: 'trace-forbidden',
            timestamp: '2026-06-11T10:00:00Z',
          },
          { status: 403 },
        ),
      ),
    );
    const user = userEvent.setup();
    renderWithProviders(<ModerationPage />, { authRoles: ['ADMIN'], initialEntries: ['/moderation'] });

    await user.click(await screen.findByRole('button', { name: /Sahte fotoğraf/ }));
    await user.selectOptions(await screen.findByLabelText(/Eylemle çöz/), 'SUSPEND_USER');
    await user.click(screen.getByRole('button', { name: 'Vakayı çöz' }));

    expect(await screen.findByText('Bu işlem için yönetici rolü gerekir.')).toBeInTheDocument();
    expect(screen.queryByText(/Admin role required/)).not.toBeInTheDocument();
  });
});
