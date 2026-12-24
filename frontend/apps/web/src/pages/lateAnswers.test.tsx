import type { AuthRoleName } from '@parkio/types';
import { act, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';
import type { ReactNode } from 'react';
import { Route, Routes } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { WebAppRuntime } from '@/app/runtime';
import { adminKeys, moderationKeys, notificationsKeys, reportsKeys } from '@/data/keys';
import * as toast from '@/lib/toast';
import { API_BASE, apiErrorBody, server } from '@/test/server';
import { createTestAppRuntime, renderWithProviders, signInAs } from '@/test/utils';
import { AdminUserDetailPage } from './admin/AdminUserDetailPage';
import { ModerationPage } from './ModerationPage';
import { NotificationsPage } from './NotificationsPage';
import { ReportsPage } from './ReportsPage';

const CASE_ID = '0b8f6c3a-0000-4000-8000-0000000000c1';
const APPEAL_ID = '0b8f6c3a-0000-4000-8000-0000000000a1';
const SPOT_ID = '0b8f6c3a-0000-4000-8000-0000000000e1';
const USER_ID = '11111111-0000-4000-8000-000000000001';
const nextUser = {
  id: '0f4af9c8-92db-49b1-bb3e-e1e09f727c91',
  email: 'other@parkio.dev',
  status: 'ACTIVE',
  roles: ['USER', 'MODERATOR', 'ADMIN'],
};

const openCase = {
  id: CASE_ID,
  targetType: 'PARKING_SPOT',
  targetId: SPOT_ID,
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
const closedCase = {
  ...openCase,
  status: 'RESOLVED',
  resolutionAction: 'REJECT',
  resolvedAt: '2026-06-11T10:00:00Z',
};
const openAppeal = {
  id: APPEAL_ID,
  appealUserId: USER_ID,
  caseId: CASE_ID,
  note: 'Please reconsider.',
  status: 'OPEN',
  resolverModeratorId: null,
  resolutionNote: null,
  createdAt: '2026-06-11T09:30:00Z',
  resolvedAt: null,
};
const decisionAboutMe = {
  id: CASE_ID,
  reason: 'SPAM_BEHAVIOR',
  resolutionAction: 'DEDUCT_POINTS',
  resolvedAt: '2026-06-13T11:00:00Z',
  appealable: true,
  appealStatus: null,
};
const notification = {
  id: 'n-unread',
  type: 'POINT_EARNED',
  channel: 'IN_APP',
  title: 'You earned points',
  body: 'Your spot was verified.',
  metadata: {},
  status: 'SENT',
  createdAt: '2026-06-11T09:00:00Z',
  readAt: null as string | null,
};
const minutesFromNow = (minutes: number) => new Date(Date.now() + minutes * 60_000).toISOString();
const waitingSpot = {
  id: SPOT_ID,
  mediaId: '0b8f6c3a-0000-4000-8000-0000000000d1',
  latitude: 41.01,
  longitude: 29.02,
  addressText: 'Test Street 1',
  description: null,
  manualLocationEdited: false,
  suitableVehicleTypes: ['SEDAN'],
  parkingContext: 'STREET_PARKING',
  legalStatus: 'LEGAL',
  violationReasons: [],
  status: 'PENDING_REVIEW',
  expiresAt: minutesFromNow(120),
  createdAt: minutesFromNow(-6),
  updatedAt: minutesFromNow(-6),
  publishableUntil: minutesFromNow(24),
  submittedByYou: false,
};
const account = {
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

const failed = () => HttpResponse.json(apiErrorBody('INTERNAL_ERROR', 'Failed.'), { status: 500 });

interface Action {
  roles: AuthRoleName[];
  path: string;
  route?: string;
  page: ReactNode;
  send: { method: 'post' | 'patch'; path: string };
  press: (user: ReturnType<typeof userEvent.setup>) => Promise<void>;
  /** The answers that the page tells in a toast. */
  answers: Record<string, () => Response>;
}

const pressButton = async (user: ReturnType<typeof userEvent.setup>, name: string | RegExp) =>
  user.click(await screen.findByRole('button', { name }));
const moderation = { path: '/moderation', page: <ModerationPage /> };

const actions: Record<string, Action> = {
  'an appeal': {
    roles: ['USER'],
    path: '/reports',
    page: <ReportsPage />,
    send: { method: 'post', path: '/moderation/appeals' },
    press: async (user) => {
      await pressButton(user, 'Appeal this decision');
      await user.type(screen.getByRole('textbox', { name: /reconsidered/ }), 'I did not spam');
      await pressButton(user, 'Submit appeal');
    },
    answers: { done: () => HttpResponse.json(openAppeal, { status: 201 }), failed },
  },
  'a notification marked as read': {
    roles: ['USER'],
    path: '/notifications',
    page: <NotificationsPage />,
    send: { method: 'patch', path: '/notifications/n-unread/read' },
    press: (user) => pressButton(user, 'Mark as read'),
    answers: {
      done: () => HttpResponse.json({ ...notification, status: 'READ', readAt: '2026-06-11T10:30:00Z' }),
      failed,
    },
  },
  'the rejection of a waiting spot': {
    ...moderation,
    roles: ['MODERATOR'],
    send: { method: 'post', path: `/moderation/spot-reviews/${SPOT_ID}/decision` },
    press: async (user) => {
      const waiting = await screen.findByRole('list', { name: 'Spots waiting for review' });
      await user.click(await within(waiting).findByRole('button', { name: 'Reject' }));
    },
    answers: {
      done: () => HttpResponse.json(closedCase),
      'decided by a colleague': () =>
        HttpResponse.json(apiErrorBody('INVALID_CASE_STATE', 'Already decided.'), { status: 409 }),
    },
  },
  'a case taken over': {
    ...moderation,
    roles: ['MODERATOR'],
    send: { method: 'post', path: `/moderation/cases/${CASE_ID}/assign` },
    press: async (user) => {
      await pressButton(user, /Fake photo/);
      await pressButton(user, /Assign to me/);
    },
    answers: { done: () => HttpResponse.json({ ...openCase, assignedModeratorId: USER_ID }), failed },
  },
  'a closed case': {
    ...moderation,
    roles: ['MODERATOR'],
    send: { method: 'post', path: `/moderation/cases/${CASE_ID}/resolve` },
    press: async (user) => {
      await pressButton(user, /Fake photo/);
      await user.selectOptions(await screen.findByLabelText(/Resolve with action/), 'REJECT');
      await pressButton(user, 'Resolve case');
    },
    answers: { done: () => HttpResponse.json(closedCase), failed },
  },
  'the answer to an appeal': {
    ...moderation,
    roles: ['ADMIN'],
    send: { method: 'post', path: `/moderation/appeals/${APPEAL_ID}/resolve` },
    press: async (user) => {
      await user.click(await screen.findByLabelText('Accept'));
      await pressButton(user, 'Resolve appeal');
      await user.click(within(await screen.findByRole('dialog')).getByRole('button', { name: 'Accept appeal' }));
    },
    answers: { done: () => HttpResponse.json({ ...openAppeal, status: 'ACCEPTED' }), failed },
  },
  'a suspended account': {
    roles: ['ADMIN'],
    path: `/admin/users/${USER_ID}`,
    route: '/admin/users/:id',
    page: <AdminUserDetailPage />,
    send: { method: 'post', path: `/admin/users/${USER_ID}/suspend` },
    press: async (user) => {
      await pressButton(user, 'Suspend');
      const dialog = within(await screen.findByRole('dialog'));
      await user.type(dialog.getByRole('textbox', { name: 'Reason' }), 'spam');
      await user.click(dialog.getByRole('button', { name: 'Suspend' }));
    },
    answers: { done: () => new HttpResponse(null, { status: 204 }) },
  },
};

/** What the next account has read by the time the answer arrives. */
const nextAccounts: [readonly unknown[], unknown][] = [
  [notificationsKeys.all, { pages: [[{ ...notification, id: 'n-next', title: 'Theirs' }]], pageParams: [undefined] }],
  [notificationsKeys.unreadCount(), { count: 7 }],
  [reportsKeys.casesAboutMe(), []],
  [moderationKeys.caseDetail(CASE_ID), { ...openCase, reportCount: 9 }],
  [adminKeys.userDetail(USER_ID), { ...account, recentAuditEvents: ['theirs'] }],
];

/** The saves of the account pages have such tests beside them; these are the actions of the other pages. */
describe('an answer that arrives after another account has signed in', () => {
  let runtime: WebAppRuntime;

  beforeEach(() => {
    runtime = createTestAppRuntime();
    for (const show of ['showSuccess', 'showError', 'showWarning'] as const) {
      vi.spyOn(toast, show).mockImplementation(() => undefined);
    }
    server.use(
      http.post(`${API_BASE}/auth/logout`, () => HttpResponse.json({ revoked: true })),
      http.get(`${API_BASE}/notifications/me`, () => HttpResponse.json([notification])),
      http.get(`${API_BASE}/notifications/me/unread-count`, () => HttpResponse.json({ count: 1 })),
      http.get(`${API_BASE}/moderation/reports/me`, () => HttpResponse.json([])),
      http.get(`${API_BASE}/moderation/cases/me`, () => HttpResponse.json([decisionAboutMe])),
      http.get(`${API_BASE}/moderation/cases`, () => HttpResponse.json([openCase])),
      http.get(`${API_BASE}/moderation/cases/:id`, () => HttpResponse.json(openCase)),
      http.get(`${API_BASE}/moderation/appeals`, () => HttpResponse.json([openAppeal])),
      http.get(`${API_BASE}/parking/review-queue`, () => HttpResponse.json([waitingSpot])),
      http.get(`${API_BASE}/admin/users/:id`, () => HttpResponse.json(account)),
      http.get(`${API_BASE}/*`, () =>
        HttpResponse.json(apiErrorBody('NOT_FOUND', 'None.'), { status: 404 }),
      ),
    );
  });
  afterEach(() => {
    vi.restoreAllMocks();
  });

  const cases = Object.entries(actions).flatMap(([name, action]) =>
    Object.entries(action.answers).map(([answered, answer]) => ({ name, answered, action, answer })),
  );

  it.each(cases)('is not told to that account: $name, $answered', async ({ action, answer }) => {
    const { roles, path, route = path, page, send, press } = action;
    const sent = vi.fn();
    let release!: () => void;
    const released = new Promise<void>((resolve) => {
      release = resolve;
    });
    server.use(
      http[send.method](`${API_BASE}${send.path}`, async () => {
        sent();
        await released;
        return answer();
      }),
    );
    signInAs(runtime, roles);
    renderWithProviders(
      <Routes>
        <Route path={route} element={page} />
        <Route path="/map" element={<div>Map page</div>} />
      </Routes>,
      { runtime, initialEntries: [path] },
    );
    await press(userEvent.setup());
    await waitFor(() => expect(sent).toHaveBeenCalledTimes(1));

    await act(async () => {
      await runtime.authSession.logout();
      await runtime.authSession.signIn(async () => ({ accessToken: 'other-access-token', user: nextUser }) as never);
      await runtime.router.navigate('/map');
      for (const [key, data] of nextAccounts) runtime.queryClient.setQueryData(key, data);
    });
    expect(await screen.findByText('Map page')).toBeInTheDocument();
    release();
    await waitFor(() => expect(runtime.queryClient.isMutating()).toBe(0));

    expect(toast.showSuccess).not.toHaveBeenCalled();
    expect(toast.showError).not.toHaveBeenCalled();
    expect(toast.showWarning).not.toHaveBeenCalled();
    for (const [key, data] of nextAccounts) expect(runtime.queryClient.getQueryData(key)).toEqual(data);
  });
});
