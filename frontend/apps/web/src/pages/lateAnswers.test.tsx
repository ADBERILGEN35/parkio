import type { AuthRoleName, SmartReturnSettings } from '@parkio/types';
import type { QueryKey } from '@tanstack/react-query';
import { act, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse, type RequestHandler } from 'msw';
import type { ReactNode } from 'react';
import { Route, Routes } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { WebAppRuntime } from '@/app/runtime';
import { adminKeys, meKeys, moderationKeys, notificationsKeys, parkingKeys, reportsKeys } from '@/data/keys';
import * as toast from '@/lib/toast';
import { API_BASE, apiErrorBody, server } from '@/test/server';
import { createTestAppRuntime, renderWithProviders, signInAs } from '@/test/utils';
import { AdminUserDetailPage } from './admin/AdminUserDetailPage';
import { AdminWaitlistPage } from './admin/AdminWaitlistPage';
import { ModerationPage } from './ModerationPage';
import { NotificationsPage } from './NotificationsPage';
import { SmartReturnCard } from './profile/SmartReturnCard';
import { ReportsPage } from './ReportsPage';
import { SpotDetailPage } from './SpotDetailPage';

// The map needs a canvas, which jsdom lacks; it is not under test here.
vi.mock('@/components/map/SpotMap', () => ({ SpotMap: () => <div data-testid="spot-map" /> }));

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
const liveSpot = { ...waitingSpot, status: 'ACTIVE', viewerOwnsSpot: false, endReason: null };
const smartReturn: SmartReturnSettings = {
  enabled: true,
  homeLatitude: 38.4237,
  homeLongitude: 27.1428,
  homeLabel: 'Konak',
  defaultReturnTime: '18:30',
  reminderLeadMinutes: 15,
  lastPromptDate: null,
  todayStatus: 'UNKNOWN',
  todayExpectedReturnAt: null,
  todayReturnCheckCompletedAt: null,
  todayNotificationSentAt: null,
};
const waitlistEntry = {
  id: '0b8f6c3a-0000-4000-8000-0000000000f1',
  email: 'leaving.person@example.test',
  fullName: null,
  status: 'CONFIRMED',
  locale: 'tr',
  source: null,
  createdAt: '2026-09-22T10:00:00Z',
  confirmedAt: '2026-09-22T11:00:00Z',
  withdrawnAt: null,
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

const refused = (status: number, code: string, headers?: Record<string, string>) => () =>
  HttpResponse.json(apiErrorBody(code, 'Internal text.'), { status, headers });
const failed = refused(500, 'INTERNAL_ERROR');

/** A failure that the page shows where the button was pressed, and nothing else once that has left the screen. */
interface LeftBehind {
  /** What it belongs to, as the page called it. */
  about: string;
  refusal: () => Response;
  /** What did not happen, and why. */
  says: string;
  /** Read afresh when nobody knows whether it was done. */
  check: QueryKey;
}

interface Action {
  roles: AuthRoleName[];
  path: string;
  route?: string;
  page: ReactNode;
  /** What only this page reads. */
  reads?: () => RequestHandler[];
  send: { method: 'post' | 'patch'; path: string };
  press: (user: ReturnType<typeof userEvent.setup>) => Promise<void>;
  /** The answers that the page tells in a toast. */
  answers: { done: () => Response } & Record<string, () => Response>;
  leftBehind?: LeftBehind;
}

const pressButton = async (user: ReturnType<typeof userEvent.setup>, name: string | RegExp) =>
  user.click(await screen.findByRole('button', { name }));
const moderation = { path: '/moderation', page: <ModerationPage /> };
const spotPage = {
  roles: ['USER'] as AuthRoleName[],
  path: `/spots/${SPOT_ID}`,
  route: '/spots/:spotId',
  page: <SpotDetailPage />,
  reads: () => [
    http.get(`${API_BASE}/parking/spots/${SPOT_ID}`, () => HttpResponse.json(liveSpot)),
    http.get(`${API_BASE}/parking/sessions/active`, () => new HttpResponse(null, { status: 204 })),
  ],
};
const waitingRow = async () =>
  within(await within(await screen.findByRole('list', { name: 'Spots waiting for review' })).findByRole('listitem'));

const actions: Record<string, Action> = {
  'a claim': {
    ...spotPage,
    send: { method: 'post', path: `/parking/spots/${SPOT_ID}/claim` },
    press: async (user) => {
      await pressButton(user, 'I parked here');
      await pressButton(user, 'Yes, I parked here');
    },
    answers: { done: () => HttpResponse.json({ ...liveSpot, status: 'FILLED' }), failed },
    leftBehind: {
      about: 'Test Street 1',
      refusal: refused(429, 'CLAIM_LIMIT_REACHED', { 'Retry-After': '2400' }),
      says:
        'Could not save that you parked here. You have claimed too many spots in a short time. ' +
        'Wait 40 minutes before trying again.',
      check: parkingKeys.activeSession(),
    },
  },
  'a check of a spot': {
    ...spotPage,
    send: { method: 'post', path: `/parking/spots/${SPOT_ID}/verify` },
    press: async (user) => {
      await user.selectOptions(await screen.findByLabelText(/what did you observe/), 'AVAILABLE');
      await pressButton(user, 'Submit verification');
    },
    answers: { done: () => HttpResponse.json(liveSpot), failed },
    leftBehind: {
      about: 'Test Street 1',
      refusal: refused(409, 'ALREADY_VERIFIED'),
      says: 'Could not submit verification. You have already verified this spot.',
      check: parkingKeys.spot(SPOT_ID),
    },
  },
  'a report of a spot': {
    ...spotPage,
    send: { method: 'post', path: '/moderation/reports' },
    press: async (user) => {
      await user.selectOptions(await screen.findByLabelText('What is wrong with this spot?'), 'FAKE_PHOTO');
      await pressButton(user, 'Report this spot');
    },
    answers: { done: () => HttpResponse.json({ id: 'r-1' }, { status: 201 }), failed },
    leftBehind: {
      about: 'Test Street 1',
      refusal: refused(409, 'DUPLICATE_REPORT'),
      says: 'Could not submit report. You have already reported this spot for this reason.',
      check: reportsKeys.all,
    },
  },
  "the plan for today's return": {
    roles: ['USER'],
    path: '/profile',
    page: <SmartReturnCard />,
    reads: () => [http.get(`${API_BASE}/users/me/smart-return`, () => HttpResponse.json(smartReturn))],
    send: { method: 'post', path: '/users/me/smart-return/today/not-by-car' },
    press: (user) => pressButton(user, 'Not by car'),
    answers: { done: () => HttpResponse.json({ ...smartReturn, todayStatus: 'NOT_BY_CAR' }), failed },
    leftBehind: {
      about: 'Smart Return',
      refusal: refused(429, 'RATE_LIMITED', { 'Retry-After': '30' }),
      says: "We could not update today's plan. Too many attempts. Wait 30 seconds before trying again.",
      check: meKeys.smartReturn(),
    },
  },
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
      'decided by a colleague': refused(409, 'INVALID_CASE_STATE'),
    },
    leftBehind: {
      about: 'Test Street 1',
      refusal: refused(409, 'OWN_SPOT_DECISION'),
      says:
        'Your decision was not recorded. You cannot decide on a spot you shared; another moderator decides.',
      check: moderationKeys.spotReviewQueue(),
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
    leftBehind: {
      about: 'Case 0b8f6c3a… (Fake photo)',
      refusal: refused(409, 'CASE_ASSIGNED'),
      says:
        'Could not assign case. This case was just assigned to another moderator. ' +
        'It now shows as it is; try again if you still want it.',
      check: moderationKeys.caseDetail(CASE_ID),
    },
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
    leftBehind: {
      about: 'Case 0b8f6c3a… (Fake photo)',
      // An open case refuses some actions with this code too.
      refusal: refused(409, 'INVALID_CASE_STATE'),
      says: 'Could not resolve case. This case does not allow this action in its current state.',
      check: moderationKeys.caseDetail(CASE_ID),
    },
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
    leftBehind: {
      about: 'Case 0b8f6c3a…',
      refusal: refused(403, 'FORBIDDEN'),
      says: 'Could not resolve appeal. This action needs the admin role.',
      check: moderationKeys.appealsRoot(),
    },
  },
  'a case about the person who shared a spot': {
    ...moderation,
    roles: ['ADMIN'],
    send: { method: 'post', path: `/moderation/spot-reviews/${SPOT_ID}/sharer-cases` },
    press: async (user) => {
      await user.click(await (await waitingRow()).findByRole('button', { name: 'Open a case about the person' }));
      const dialog = within(await screen.findByRole('dialog'));
      await user.selectOptions(dialog.getByRole('combobox', { name: 'Reason' }), 'Spam');
      await user.click(dialog.getByRole('button', { name: 'Open the case' }));
    },
    answers: { done: () => HttpResponse.json({ ...openCase, targetType: 'USER', targetId: USER_ID }), failed },
    leftBehind: {
      about: 'Test Street 1',
      refusal: refused(403, 'FORBIDDEN'),
      says:
        'The case about the person was not opened. You do not have permission to perform this action.',
      check: moderationKeys.casesRoot(),
    },
  },
  'an entry taken off the waiting list': {
    roles: ['ADMIN'],
    path: '/admin/waitlist',
    page: <AdminWaitlistPage />,
    reads: () => [
      http.get(`${API_BASE}/waitlist/admin/summary`, () =>
        HttpResponse.json({ pending: 0, confirmed: 1, withdrawn: 0, total: 1 }),
      ),
      http.get(`${API_BASE}/waitlist/admin`, () =>
        HttpResponse.json({ content: [], page: 0, size: 20, totalElements: 0, totalPages: 0 }),
      ),
      http.post(`${API_BASE}/waitlist/admin/search`, () => HttpResponse.json({ entry: waitlistEntry })),
    ],
    send: { method: 'post', path: `/waitlist/admin/${waitlistEntry.id}/withdraw` },
    press: async (user) => {
      await user.type(await screen.findByLabelText('Email address'), waitlistEntry.email);
      await pressButton(user, 'Find');
      await pressButton(user, 'Take off the list');
      await user.click(within(await screen.findByRole('dialog')).getByRole('button', { name: 'Take off the list' }));
    },
    answers: { done: () => HttpResponse.json({ status: 'withdrawn' }), failed },
    leftBehind: {
      about: 'leaving.person@example.test',
      refusal: refused(403, 'FORBIDDEN'),
      says: 'Not taken off the list. You do not have permission to perform this action.',
      check: adminKeys.waitlistRoot(),
    },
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
    answers: { done: () => new HttpResponse(null, { status: 204 }), failed },
    leftBehind: {
      about: 'driver@example.test',
      refusal: refused(409, 'INVALID_ADMIN_ACTION'),
      says: 'The action was not carried out. This administrative action is invalid.',
      check: adminKeys.userDetail(USER_ID),
    },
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
    http.get(`${API_BASE}/*`, () => HttpResponse.json(apiErrorBody('NOT_FOUND', 'None.'), { status: 404 })),
  );
});
afterEach(() => {
  vi.restoreAllMocks();
});

/** Presses the action's button on its page. `release` lets the server give its answer. */
async function pressAndWait({ roles, path, route = path, page, reads, send, press }: Action, answer: () => Response) {
  const sent = vi.fn();
  let release!: () => void;
  const released = new Promise<void>((resolve) => {
    release = resolve;
  });
  server.use(
    ...(reads?.() ?? []),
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
  return async () => {
    release();
    await waitFor(() => expect(runtime.queryClient.isMutating()).toBe(0));
  };
}

/** The saves of the account pages have such tests beside them; these are the actions of the other pages. */
describe('an answer that arrives after another account has signed in', () => {
  const cases = Object.entries(actions).flatMap(([name, action]) =>
    Object.entries(action.answers).map(([answered, answer]) => ({ name, answered, action, answer })),
  );

  it.each(cases)('is not told to that account: $name, $answered', async ({ action, answer }) => {
    const release = await pressAndWait(action, answer);

    await act(async () => {
      await runtime.authSession.logout();
      await runtime.authSession.signIn(async () => ({ accessToken: 'other-access-token', user: nextUser }) as never);
      await runtime.router.navigate('/map');
      for (const [key, data] of nextAccounts) runtime.queryClient.setQueryData(key, data);
    });
    expect(await screen.findByText('Map page')).toBeInTheDocument();
    await release();

    expect(toast.showSuccess).not.toHaveBeenCalled();
    expect(toast.showError).not.toHaveBeenCalled();
    expect(toast.showWarning).not.toHaveBeenCalled();
    for (const [key, data] of nextAccounts) expect(runtime.queryClient.getQueryData(key)).toEqual(data);
  });
});

/** Whoever has left the page would go on believing that it was done. */
describe('a failure that arrives after its page was left', () => {
  const cases = Object.entries(actions).flatMap(([name, action]) =>
    action.leftBehind ? [{ name, action, ...action.leftBehind }] : [],
  );
  const leave = async () => {
    await act(() => runtime.router.navigate('/map'));
    expect(screen.getByText('Map page')).toBeInTheDocument();
  };
  const isOutOfDate = (key: QueryKey) =>
    runtime.queryClient.getQueryCache().findAll({ queryKey: key }).some((query) => query.state.isInvalidated);

  it.each(cases)('is told once, with what it belongs to and why: $name', async ({ action, refusal, about, says }) => {
    const release = await pressAndWait(action, refusal);
    await leave();
    await release();

    expect(toast.showError).toHaveBeenCalledExactlyOnceWith(`${about}: ${says}`);
  });

  it.each(
    cases.flatMap((each) => [
      { ...each, lost: 'the connection', answer: () => HttpResponse.error() },
      { ...each, lost: 'the service', answer: refused(503, 'SERVICE_UNAVAILABLE') },
    ]),
  )('is not called one when only $lost was lost: $name', async ({ action, answer, about, check }) => {
    const release = await pressAndWait(action, answer);
    await leave();
    // On the next page nothing reads it again by itself.
    if (!runtime.queryClient.getQueryCache().findAll({ queryKey: check }).length) {
      runtime.queryClient.setQueryData(check, null);
    }
    await release();

    expect(toast.showError).toHaveBeenCalledExactlyOnceWith(
      `${about}: We did not hear back, so it may have gone through all the same. Check before you try again.`,
    );
    expect(isOutOfDate(check)).toBe(true);
  });

  it('is told in the words of the form for a report whose spot nobody knows any more', async () => {
    const report = actions['a report of a spot']!;
    const release = await pressAndWait(report, report.leftBehind!.refusal);
    server.use(http.get(`${API_BASE}/parking/spots/${SPOT_ID}`, refused(404, 'SPOT_NOT_FOUND')));
    await act(() => runtime.queryClient.resetQueries({ queryKey: parkingKeys.spot(SPOT_ID) }));
    expect(await screen.findByText('Spot not found')).toBeInTheDocument();
    await leave();
    await release();

    expect(toast.showError).toHaveBeenCalledExactlyOnceWith(`Report this spot: ${report.leftBehind!.says}`);
  });

  it.each(cases)('is left to the page while that is open: $name', async ({ action, refusal }) => {
    const release = await pressAndWait(action, refusal);
    await release();

    expect(await screen.findByRole('alert')).toBeInTheDocument();
    expect(toast.showError).not.toHaveBeenCalled();
  });

  it.each(cases)('is not told when there was none: $name', async ({ action }) => {
    const release = await pressAndWait(action, action.answers.done);
    await leave();
    await release();

    expect(toast.showError).not.toHaveBeenCalled();
  });

  it('is not told after signing out', async () => {
    const claim = actions['a claim']!;
    const release = await pressAndWait(claim, claim.leftBehind!.refusal);
    await act(() => runtime.authSession.logout());
    await leave();
    await release();

    expect(toast.showError).not.toHaveBeenCalled();
  });

  it('is told once for an appeal that a colleague answered, although its page would say it in a message too', async () => {
    const release = await pressAndWait(actions['the answer to an appeal']!, refused(409, 'INVALID_APPEAL_STATE'));
    await leave();
    await release();

    expect(toast.showError).toHaveBeenCalledExactlyOnceWith(
      'Case 0b8f6c3a…: Could not resolve appeal. This appeal was already resolved.',
    );
  });
});
