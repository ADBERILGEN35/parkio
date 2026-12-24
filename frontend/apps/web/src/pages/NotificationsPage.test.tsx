import type { AppNotification } from '@parkio/types';
import type { QueryClient } from '@tanstack/react-query';
import { http, HttpResponse } from 'msw';
import { act, fireEvent, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { Route, Routes, useLocation } from 'react-router-dom';
import { afterEach, describe, expect, it, onTestFinished, vi } from 'vitest';
import { AppShell } from '@/components/shell/AppShell';
import { notificationsKeys } from '@/data/keys';
import * as toast from '@/lib/toast';
import { API_BASE, apiErrorBody, server } from '@/test/server';
import { createTestAppRuntime, renderWithProviders, withLocale } from '@/test/utils';
import { createWebQueryClient } from '@/providers/query-client';
import { NotificationsPage } from './NotificationsPage';
import { failNextRead, pressRetry } from '@/test/failedRead';

function makeNotifications(): AppNotification[] {
  return [
    {
      id: 'n-unread',
      type: 'POINT_EARNED',
      channel: 'IN_APP',
      title: 'You earned points',
      body: 'Your spot was verified.',
      metadata: {},
      status: 'SENT',
      createdAt: '2026-06-11T09:00:00Z',
      readAt: null,
    },
    {
      id: 'n-read',
      type: 'SYSTEM',
      channel: 'IN_APP',
      title: 'Welcome to Parkio',
      body: 'Share a spot to get started.',
      metadata: {},
      status: 'READ',
      createdAt: '2026-06-10T09:00:00Z',
      readAt: '2026-06-10T10:00:00Z',
    },
  ];
}

/** Stateful handlers: PATCH mutates the list the next GET returns, and the count follows it. */
function useNotificationHandlers(notifications: AppNotification[]) {
  let getCount = 0;
  server.use(
    http.get(`${API_BASE}/notifications/me`, () => {
      getCount += 1;
      return HttpResponse.json(notifications);
    }),
    http.get(`${API_BASE}/notifications/me/unread-count`, () =>
      HttpResponse.json({ count: notifications.filter((n) => n.status !== 'READ').length }),
    ),
    http.patch(`${API_BASE}/notifications/:id/read`, ({ params }) => {
      const target = notifications.find((n) => n.id === params.id);
      if (!target) return HttpResponse.json(null, { status: 404 });
      target.status = 'READ';
      target.readAt = '2026-06-11T10:30:00Z';
      return HttpResponse.json(target);
    }),
  );
  return { getCount: () => getCount };
}

function renderNotifications(initialEntries = ['/notifications']) {
  return renderWithProviders(
    <Routes>
      <Route path="/notifications" element={<NotificationsPage />} />
      <Route path="/profile" element={<LocationProbe label="profile" />} />
      <Route path="/map" element={<LocationProbe label="map" />} />
      <Route path="/my-spots" element={<LocationProbe label="my-spots" />} />
      <Route path="/spots/:spotId" element={<LocationProbe label="spot" />} />
      <Route path="/reports" element={<LocationProbe label="reports" />} />
      <Route path="/gamification" element={<LocationProbe label="gamification" />} />
    </Routes>,
    { authRoles: ['USER'], initialEntries },
  );
}

function LocationProbe({ label }: { label: string }) {
  const location = useLocation();
  return <div>{`${label}:${location.pathname}${location.search}`}</div>;
}

/** A focus the page moves after an update is there by now. */
const afterAnyFocusChange = () => act(() => new Promise((resolve) => setTimeout(resolve, 50)));

describe('NotificationsPage', () => {
  it('renders grouped notifications with a single mark-as-read action for the unread item', async () => {
    useNotificationHandlers(makeNotifications());
    renderNotifications();

    expect(await screen.findByText('You earned points')).toBeInTheDocument();
    expect(screen.getByText('Welcome to Parkio')).toBeInTheDocument();
    // NEW / EARLIER group headers and the filter chips are present.
    expect(screen.getByText('New')).toBeInTheDocument();
    expect(screen.getByText('Earlier')).toBeInTheDocument();
    expect(screen.getByText('All activity')).toBeInTheDocument();
    // Only the one unread item exposes a mark-as-read action.
    expect(screen.getAllByRole('button', { name: 'Mark as read' })).toHaveLength(1);
  });

  it('filters to unread-only via the Unread chip (frontend-only)', async () => {
    useNotificationHandlers(makeNotifications());
    renderNotifications();
    const user = userEvent.setup();

    expect(await screen.findByText('Welcome to Parkio')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: /Unread/ }));

    // The read notification is hidden; the unread one remains.
    expect(screen.queryByText('Welcome to Parkio')).not.toBeInTheDocument();
    expect(screen.getByText('You earned points')).toBeInTheDocument();
  });

  it('shows the empty state when there are no notifications', async () => {
    server.use(
      http.get(`${API_BASE}/notifications/me`, () => HttpResponse.json([])),
      http.get(`${API_BASE}/notifications/me/unread-count`, () => HttpResponse.json({ count: 0 })),
    );
    renderNotifications();

    expect(await screen.findByText(/No notifications yet/)).toBeInTheDocument();
  });

  it('marks a notification as read and updates the cached list without a refetch', async () => {
    const requests = useNotificationHandlers(makeNotifications());
    renderNotifications();
    const user = userEvent.setup();

    await user.click(await screen.findByRole('button', { name: 'Mark as read' }));

    // PATCH returns the updated notification, so the page can update
    // ['notifications'] directly without another list request.
    await waitFor(() =>
      expect(screen.queryByRole('button', { name: 'Mark as read' })).not.toBeInTheDocument(),
    );
    expect(screen.getByText('You earned points')).toBeInTheDocument();
    expect(screen.getByText('Welcome to Parkio')).toBeInTheDocument();
    expect(requests.getCount()).toBe(1);
  });

  it.each([
    ['all of them', null, 'You earned points'],
    // The row leaves this list: the next one takes its place.
    ['the unread ones', /^Unread/, 'Another spot was verified'],
  ])('keeps the keyboard at the row marked as read among %s', async (_name, filter, focused) => {
    const all = makeNotifications();
    all.splice(1, 0, { ...all[0]!, id: 'n-unread-2', title: 'Another spot was verified' });
    useNotificationHandlers(all);
    renderNotifications();
    const user = userEvent.setup();
    await screen.findByText('You earned points');
    if (filter) await user.click(screen.getByRole('button', { name: filter }));

    await user.click(screen.getAllByRole('button', { name: 'Mark as read' })[0]!);

    await waitFor(() => expect(screen.getAllByRole('button', { name: 'Mark as read' })).toHaveLength(1));
    await waitFor(() => expect(screen.getByText(focused).closest('li')).toHaveFocus());
  });

  it.each(['Mark as read', 'Mark all as read'])(
    'leaves the keyboard where the user has moved it before "%s" is answered',
    async (name) => {
      const all = makeNotifications();
      useNotificationHandlers(all);
      let answer!: () => void;
      const answered = new Promise<void>((resolve) => {
        answer = resolve;
      });
      const markRead = async () => {
        await answered;
        Object.assign(all[0]!, { status: 'READ', readAt: '2026-06-11T10:30:00Z' });
        return HttpResponse.json(all[0]);
      };
      server.use(
        http.patch(`${API_BASE}/notifications/:id/read`, markRead),
        http.patch(`${API_BASE}/notifications/me/read-all`, async () => {
          await markRead();
          return HttpResponse.json({ markedRead: 1 });
        }),
      );
      renderNotifications();
      const user = userEvent.setup();
      await user.click(await screen.findByRole('button', { name }));
      const chip = screen.getByRole('button', { name: /^Unread/ });
      chip.focus();
      answer();

      await waitFor(() => expect(screen.queryByRole('button', { name })).not.toBeInTheDocument());
      await afterAnyFocusChange();
      expect(chip).toHaveFocus();
    },
  );

  // Among "Earlier" the row can stand below the screen. A click is not followed by a jump.
  it.each([
    ['shows a keyboard user where the marked row went', true, 1],
    ['does not scroll after a click', false, 0],
  ])('%s', async (_what, keyboard, scrolls) => {
    const scrollIntoView = vi.fn();
    Element.prototype.scrollIntoView = scrollIntoView;
    const matches = Element.prototype.matches;
    vi.spyOn(Element.prototype, 'matches').mockImplementation(function (this: Element, selector: string) {
      return selector === ':focus-visible' ? keyboard : matches.call(this, selector);
    });
    onTestFinished(() => {
      vi.restoreAllMocks();
      delete (Element.prototype as Partial<Element>).scrollIntoView;
    });
    useNotificationHandlers(makeNotifications());
    renderNotifications();
    await userEvent.setup().click(await screen.findByRole('button', { name: 'Mark as read' }));

    await waitFor(() => expect(screen.getByText('You earned points').closest('li')).toHaveFocus());
    expect(scrollIntoView).toHaveBeenCalledTimes(scrolls);
  });

  it.each(['Mark as read', 'Mark all as read'])('moves the keyboard once after "%s", not at a later change', async (name) => {
    const all = makeNotifications();
    useNotificationHandlers(all);
    server.use(
      http.patch(`${API_BASE}/notifications/me/read-all`, () => {
        Object.assign(all[0]!, { status: 'READ', readAt: '2026-06-11T10:30:00Z' });
        return HttpResponse.json({ markedRead: 1 });
      }),
    );
    const { queryClient } = renderNotifications();
    const user = userEvent.setup();
    await screen.findByText('You earned points');
    expect(document.body).toHaveFocus();
    await user.click(screen.getByRole('button', { name }));
    await waitFor(() => expect(screen.queryByRole('button', { name })).not.toBeInTheDocument());
    await waitFor(() => expect(document.body).not.toHaveFocus());
    act(() => (document.activeElement as HTMLElement).blur());

    // One more arrives, and is read on another device.
    for (const status of ['SENT', 'READ'] as const) {
      all.splice(0, all.length, { ...makeNotifications()[0]!, id: 'n-late', status }, ...makeNotifications().slice(1));
      await act(() => queryClient.invalidateQueries({ queryKey: notificationsKeys.all }));
      await waitFor(() =>
        expect(screen.queryAllByRole('button', { name: 'Mark all as read' })).toHaveLength(status === 'SENT' ? 1 : 0),
      );
    }

    await afterAnyFocusChange();
    expect(document.body).toHaveFocus();
  });

  it('puts the keyboard below the list when the last unread row leaves it', async () => {
    useNotificationHandlers(makeNotifications());
    renderNotifications();
    const user = userEvent.setup();
    await screen.findByText('You earned points');
    await user.click(screen.getByRole('button', { name: /^Unread/ }));

    await user.click(screen.getByRole('button', { name: 'Mark as read' }));

    await waitFor(() => expect(screen.getByText(/notifications are loaded/)).toHaveFocus());
  });

  it('opens the Smart Return today flow from a prompt CTA', async () => {
    useNotificationHandlers([
      {
        id: 'smart-prompt',
        type: 'SMART_RETURN_PROMPT',
        channel: 'IN_APP',
        title: 'Are you driving today?',
        body: 'Answer to schedule a parking check.',
        metadata: { action: 'SMART_RETURN_TODAY', deeplink: '/profile?section=smart-return' },
        status: 'SENT',
        createdAt: '2026-06-11T09:00:00Z',
        readAt: null,
      },
    ]);
    renderNotifications();
    const user = userEvent.setup();

    await user.click(await screen.findByRole('button', { name: "Set today's return" }));

    expect(screen.getByText('profile:/profile?section=smart-return')).toBeInTheDocument();
  });

  it('opens the Smart Return map view from an availability CTA', async () => {
    useNotificationHandlers([
      {
        id: 'smart-available',
        type: 'SMART_RETURN_AVAILABLE',
        channel: 'IN_APP',
        title: 'Parking near home',
        body: 'Parking near your saved home area may be available now.',
        metadata: { action: 'SMART_RETURN_MAP', deeplink: '/map?smartReturn=1' },
        status: 'SENT',
        createdAt: '2026-06-11T09:00:00Z',
        readAt: null,
      },
    ]);
    renderNotifications();
    const user = userEvent.setup();

    await user.click(await screen.findByRole('button', { name: 'Open map' }));

    expect(screen.getByText('map:/map?smartReturn=1')).toBeInTheDocument();
  });

  it('shows a rejected share in the app language and opens My spots from it', async () => {
    const rows: AppNotification[] = [
      {
        id: 'spot-rejected',
        type: 'SYSTEM',
        channel: 'IN_APP',
        title: 'Paylaşımınız reddedildi',
        body: 'Paylaştığınız park yeri bir moderatör tarafından reddedildi.',
        metadata: {
          messageKey: 'spotRejected',
          source: 'MODERATOR',
          reasonCode: 'LEGALITY_CONCERN',
          parkingSpotId: '0b8f6c3a-0000-0000-0000-000000000001',
          deeplink: '/my-spots',
        },
        status: 'SENT',
        createdAt: '2026-06-11T09:00:00Z',
        readAt: null,
      },
    ];
    useNotificationHandlers(rows);
    renderNotifications();
    const user = userEvent.setup();

    expect(await screen.findByText('Your shared spot was rejected')).toBeInTheDocument();
    expect(
      screen.getByText(/rejected by a moderator\. Reason: The spot was not published because parking there looks prohibited/),
    ).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Open My spots' }));

    expect(screen.getByText('my-spots:/my-spots')).toBeInTheDocument();
    // Following the row counts as reading it.
    await waitFor(() => expect(rows[0]?.status).toBe('READ'));
  });

  it('says nothing about a failed mark-as-read on the page that a row leads to', async () => {
    const showError = vi.spyOn(toast, 'showError').mockImplementation(() => undefined);
    useNotificationHandlers([
      {
        ...makeNotifications()[0]!,
        type: 'SYSTEM',
        metadata: { messageKey: 'spotRejected', source: 'MODERATOR', deeplink: '/my-spots' },
      },
    ]);
    server.use(
      http.patch(`${API_BASE}/notifications/:id/read`, () =>
        HttpResponse.json(apiErrorBody('INTERNAL_ERROR', 'Backend text.'), { status: 500 }),
      ),
    );
    const { queryClient } = renderNotifications();

    await userEvent.setup().click(await screen.findByRole('button', { name: 'Open My spots' }));
    expect(screen.getByText('my-spots:/my-spots')).toBeInTheDocument();

    // Set after the failure's own handler has run.
    await waitFor(() =>
      expect(queryClient.getMutationCache().getAll().map((mutation) => mutation.state.status)).toEqual(['error']),
    );
    expect(showError).not.toHaveBeenCalled();
  });

  it('says that a share is live with what it earned, and opens the spot from it', async () => {
    const spotId = '0b8f6c3a-0000-4000-8000-000000000001';
    const rows: AppNotification[] = [
      {
        id: 'spot-published',
        type: 'SYSTEM',
        channel: 'IN_APP',
        title: 'Paylaşımınız yayında',
        body: 'Paylaştığınız park yeri yayınlandı ve 5 puan kazandınız.',
        metadata: {
          messageKey: 'spotPublished',
          parkingSpotId: spotId,
          points: '5',
          totalPoints: '45',
          deeplink: `/spots/${spotId}`,
        },
        status: 'SENT',
        createdAt: '2026-06-11T09:00:00Z',
        readAt: null,
      },
    ];
    useNotificationHandlers(rows);
    renderNotifications();
    const user = userEvent.setup();

    expect(await screen.findByText('Your shared spot is live')).toBeInTheDocument();
    expect(
      screen.getByText('The parking spot you shared was published. Points earned: 5.'),
    ).toBeInTheDocument();
    const row = screen.getByText('Your shared spot is live').closest('li')!;
    expect(within(row).getByText('Moderation')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Open spot' }));

    expect(screen.getByText(`spot:/spots/${spotId}`)).toBeInTheDocument();
    // Following the row counts as reading it.
    await waitFor(() => expect(rows[0]?.status).toBe('READ'));
  });

  it('opens My spots from a published share that names no spot', async () => {
    useNotificationHandlers([
      {
        id: 'spot-published-bare',
        type: 'SYSTEM',
        channel: 'IN_APP',
        title: 'Paylaşımınız yayında',
        body: 'Paylaştığınız park yeri yayınlandı.',
        metadata: { messageKey: 'spotPublished' },
        status: 'READ',
        createdAt: '2026-06-11T09:00:00Z',
        readAt: '2026-06-11T09:05:00Z',
      },
    ]);
    renderNotifications();
    const user = userEvent.setup();

    expect(
      await screen.findByText('The parking spot you shared was published.'),
    ).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Open spot' }));

    expect(screen.getByText('my-spots:/my-spots')).toBeInTheDocument();
  });

  it('finds a rejected share under Moderation and labels it so', async () => {
    const rejected: AppNotification = {
      id: 'spot-rejected',
      type: 'SYSTEM',
      channel: 'IN_APP',
      title: 'Paylaşımınız reddedildi',
      body: 'Paylaştığınız park yeri bir moderatör tarafından reddedildi.',
      metadata: { messageKey: 'spotRejected', source: 'MODERATOR', reasonCode: 'MANUAL_MODERATOR_REJECTION' },
      status: 'SENT',
      createdAt: '2026-06-11T09:00:00Z',
      readAt: null,
    };
    useNotificationHandlers([...makeNotifications(), rejected]);
    renderNotifications();
    const user = userEvent.setup();

    expect(await screen.findByText('Your shared spot was rejected')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: /Moderation/ }));

    const row = screen.getByText('Your shared spot was rejected').closest('li')!;
    expect(within(row).getByText('Moderation')).toBeInTheDocument();
    expect(screen.queryByText('Welcome to Parkio')).not.toBeInTheDocument();
  });

  it('opens My spots from a rejection that cost points', async () => {
    useNotificationHandlers([
      {
        id: 'spot-rejected-penalty',
        type: 'WARNING',
        channel: 'IN_APP',
        title: 'Paylaşımınız reddedildi',
        body: 'Paylaştığınız park yeri bir moderatör tarafından reddedildi. Bu nedenle 10 puan düşüldü.',
        metadata: {
          messageKey: 'spotRejectedPenalty',
          source: 'MODERATOR',
          reasonCode: 'MANUAL_MODERATOR_REJECTION',
          points: '10',
          deeplink: '/my-spots',
        },
        status: 'SENT',
        createdAt: '2026-06-11T09:00:00Z',
        readAt: null,
      },
    ]);
    renderNotifications();
    const user = userEvent.setup();

    expect(
      await screen.findByText(
        'The parking spot you shared was rejected by a moderator. 10 points were deducted for it. You can see the reason in My reports and appeal the decision there.',
      ),
    ).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Open My spots' }));

    expect(screen.getByText('my-spots:/my-spots')).toBeInTheDocument();
  });

  it('opens the spot from a claim that was taken back', async () => {
    const spotId = '0b8f6c3a-0000-0000-0000-000000000001';
    useNotificationHandlers([
      {
        id: 'claim-undone',
        type: 'SYSTEM',
        channel: 'IN_APP',
        title: 'Park yeriniz yeniden listelendi',
        body: 'Park yerinizi alan sürücü vazgeçti, park yeriniz yeniden listelendi.',
        metadata: { messageKey: 'spotClaimUndone', parkingSpotId: spotId, deeplink: `/spots/${spotId}` },
        status: 'SENT',
        createdAt: '2026-06-11T09:00:00Z',
        readAt: null,
      },
    ]);
    renderNotifications();
    const user = userEvent.setup();

    expect(await screen.findByText('Your spot is listed again')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Open spot' }));

    expect(screen.getByText(`spot:/spots/${spotId}`)).toBeInTheDocument();
  });

  it.each([
    ['appealAccepted', 'Your appeal was accepted.'],
    [
      'appealAcceptedNotRestored',
      'Your appeal was accepted and the suspension decision was reversed. If a later decision has suspended your account, that suspension stays in force.',
    ],
  ])('opens My reports from an accepted appeal (%s), filed under Moderation', async (messageKey, body) => {
    useNotificationHandlers([
      ...makeNotifications(),
      {
        id: 'appeal-accepted',
        type: 'SYSTEM',
        channel: 'IN_APP',
        title: 'İtiraz güncellemesi',
        body: 'İtirazınız kabul edildi.',
        metadata: { messageKey, outcome: 'accepted', deeplink: '/reports' },
        status: 'SENT',
        createdAt: '2026-06-11T09:00:00Z',
        readAt: null,
      },
    ]);
    renderNotifications();
    const user = userEvent.setup();

    expect(await screen.findByText(body)).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: /Moderation/ }));
    const row = screen.getByText(body).closest('li')!;
    expect(within(row).getByText('Moderation')).toBeInTheDocument();
    await user.click(within(row).getByRole('button', { name: 'View the decision' }));

    expect(screen.getByText('reports:/reports')).toBeInTheDocument();
  });

  it('offers one way to the decision of a penalty, on its case when it names one', async () => {
    const caseId = '0b8f6c3a-0000-4000-8000-000000000009';
    const penalty = (id: string, metadata: Record<string, string>): AppNotification => ({
      id,
      type: 'WARNING',
      channel: 'IN_APP',
      title: 'Moderasyon kararı',
      body: 'Hesabınızla ilgili bir moderasyon vakası sonuçlandırıldı.',
      metadata: { messageKey: 'moderationPenalty', deeplink: '/reports', ...metadata },
      status: 'READ',
      createdAt: '2026-06-11T09:00:00Z',
      readAt: '2026-06-11T09:05:00Z',
    });
    useNotificationHandlers([penalty('with-case', { caseId, points: '15' }), penalty('without-case', { points: '5' })]);
    renderNotifications();
    const user = userEvent.setup();

    const withCase = (await screen.findByText(/^15 points were deducted\. You can see the decision/)).closest('li')!;
    const withoutCase = screen.getByText(/^5 points were deducted\. You can see the decision/).closest('li')!;
    expect(within(withCase).getAllByRole('button', { name: 'View the decision' })).toHaveLength(1);
    expect(within(withoutCase).getAllByRole('button', { name: 'View the decision' })).toHaveLength(1);

    await user.click(within(withCase).getByRole('button', { name: 'View the decision' }));
    expect(screen.getByText(`reports:/reports?caseId=${caseId}`)).toBeInTheDocument();
  });

  it.each([
    ['en', 'Points deducted: 5. Your point history shows why.', 'Open point history'],
    ['tr', '5 puan düşüldü. Nedeni puan geçmişinizde yazar.', 'Puan geçmişini aç'],
  ] as const)('opens the point history from points that were lost without a decision (%s)', async (locale, body, open) => {
    await withLocale(locale);
    useNotificationHandlers([
      {
        id: 'points-deducted',
        type: 'WARNING',
        channel: 'IN_APP',
        title: 'Puanınız düştü',
        body: '5 puan düşüldü.',
        // The page of the reports is the one that installed phones know.
        metadata: { messageKey: 'pointsDeducted', points: '5', deeplink: '/reports' },
        status: 'SENT',
        createdAt: '2026-06-11T09:00:00Z',
        readAt: null,
      },
    ]);
    renderNotifications();

    expect(await screen.findByText(body)).toBeInTheDocument();
    await userEvent.setup().click(screen.getByRole('button', { name: open }));

    expect(screen.getByText('gamification:/gamification')).toBeInTheDocument();
  });

  it('opens the map from a parking session reminder', async () => {
    useNotificationHandlers([
      {
        id: 'session-reminder',
        type: 'SYSTEM',
        channel: 'IN_APP',
        title: 'Aracınız hâlâ burada mı?',
        body: 'Park oturumunuz hâlâ aktif. Hâlâ park halinde misiniz?',
        metadata: {
          messageKey: 'parkingSessionReminder1',
          stage: 'FIRST',
          action: 'PARKING_SESSION_CONFIRM',
          deeplink: '/map?parkingSession=active',
        },
        status: 'SENT',
        createdAt: '2026-06-11T09:00:00Z',
        readAt: null,
      },
    ]);
    renderNotifications();
    const user = userEvent.setup();

    expect(await screen.findByText('Is your vehicle still parked here?')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Open map' }));

    expect(screen.getByText('map:/map?parkingSession=active')).toBeInTheDocument();
  });
});

/** `count` unread notifications, newest first, as `GET /notifications/me` returns them. */
function unreadNotifications(count: number): AppNotification[] {
  return Array.from({ length: count }, (_, index) => ({
    id: `n-${index}`,
    type: 'SYSTEM',
    channel: 'IN_APP',
    title: `Update ${index}`,
    body: 'Body',
    metadata: {},
    status: 'SENT',
    createdAt: new Date(Date.UTC(2026, 10, 30, 9, 0) - index * 60_000).toISOString(),
    readAt: null,
  }));
}

/**
 * The server's notifications, newest first: `GET /me` returns the 50 most recent, whatever it is
 * asked for, as a server without paging does; the count covers all of them, and the PATCHes mark
 * one, or every unread one, read. {@link usePagingServer} answers the older pages too.
 */
function useServerNotifications(all: AppNotification[]) {
  const requests = { list: 0, readOne: 0, readAll: 0 };
  const unread = () => all.filter((n) => n.status !== 'READ');
  const markRead = (notification: AppNotification) => {
    notification.status = 'READ';
    notification.readAt = '2026-11-30T10:30:00Z';
  };
  server.use(
    http.get(`${API_BASE}/notifications/me`, () => {
      requests.list += 1;
      return HttpResponse.json(all.slice(0, 50));
    }),
    http.get(`${API_BASE}/notifications/me/unread-count`, () =>
      HttpResponse.json({ count: unread().length }),
    ),
    http.patch(`${API_BASE}/notifications/me/read-all`, () => {
      requests.readAll += 1;
      const marked = unread();
      marked.forEach(markRead);
      return HttpResponse.json({ markedRead: marked.length });
    }),
    http.patch(`${API_BASE}/notifications/:id/read`, ({ params }) => {
      requests.readOne += 1;
      const target = all.find((n) => n.id === params.id);
      if (!target) return HttpResponse.json(null, { status: 404 });
      markRead(target);
      return HttpResponse.json(target);
    }),
  );
  return requests;
}

/** `read` read notifications, newest first, then `unread` older unread ones. */
function readThenUnread(read: number, unread: number): AppNotification[] {
  const all = unreadNotifications(read + unread);
  all.slice(0, read).forEach((n) => {
    n.status = 'READ';
    n.readAt = '2026-11-30T10:00:00Z';
  });
  return all;
}

/** The shell around the page; `queryClient` defaults to the tests' client, whose data is never fresh. */
function renderInShell(initialEntries: string[], queryClient?: QueryClient) {
  return renderWithProviders(
    <Routes>
      <Route element={<AppShell />}>
        <Route path="/notifications" element={<NotificationsPage />} />
        <Route path="/map" element={<div>Map page stub</div>} />
      </Route>
    </Routes>,
    {
      authRoles: ['USER'],
      initialEntries,
      runtime: queryClient ? createTestAppRuntime(queryClient, initialEntries) : undefined,
    },
  );
}

function desktopHeader(): HTMLElement {
  const header = screen.getByRole('link', { name: 'Parkio home' }).closest('header');
  expect(header).not.toBeNull();
  return header as HTMLElement;
}

describe('NotificationsPage and the nav badge', () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it('shows a notification that arrives while the page stays open', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const all = unreadNotifications(2);
    useServerNotifications(all);
    renderInShell(['/notifications'], createWebQueryClient());
    expect(await screen.findByText('Update 0')).toBeInTheDocument();
    expect(await within(desktopHeader()).findByText('2')).toBeInTheDocument();

    all.unshift({ ...unreadNotifications(1)[0]!, id: 'n-new', title: 'Update new' });
    await vi.advanceTimersByTimeAsync(61_000);

    expect(await screen.findByText('Update new')).toBeInTheDocument();
    expect(await within(desktopHeader()).findByText('3')).toBeInTheDocument();
  });

  it('counts past the 50 the list holds, and counts again after a mark-as-read', async () => {
    const requests = useServerNotifications(unreadNotifications(51));
    renderInShell(['/notifications']);
    const user = userEvent.setup();

    // 51 unread: the badge used to count the list, so it stopped at 50.
    expect(await within(desktopHeader()).findByText('51')).toBeInTheDocument();
    expect(await screen.findByText('Update 0')).toBeInTheDocument();

    const [firstMarkRead] = screen.getAllByRole('button', { name: 'Mark as read' });
    await user.click(firstMarkRead!);

    expect(await within(desktopHeader()).findByText('50')).toBeInTheDocument();
    expect(within(desktopHeader()).queryByText('51')).not.toBeInTheDocument();
    // The page updated its own list from the PATCH response, without fetching it again.
    expect(requests.list).toBe(1);
  });

  it('asks for the unread count once per minute however many parts of the page show it', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    useServerNotifications(unreadNotifications(2));
    let countRequests = 0;
    server.events.on('request:start', ({ request }) => {
      if (request.url.endsWith('/notifications/me/unread-count')) countRequests += 1;
    });
    renderInShell(['/notifications'], createWebQueryClient());
    expect(await within(desktopHeader()).findByText('2')).toBeInTheDocument();
    await vi.advanceTimersByTimeAsync(1_000);
    const afterLoad = countRequests;

    await vi.advanceTimersByTimeAsync(3 * 60_000 + 1_000);

    server.events.removeAllListeners();
    expect(countRequests - afterLoad).toBe(3);
  });

  it('polls less often after the unread count failed', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    useServerNotifications(unreadNotifications(2));
    renderInShell(['/notifications'], createWebQueryClient());
    expect(await within(desktopHeader()).findByText('2')).toBeInTheDocument();

    let countRequests = 0;
    server.use(
      http.get(`${API_BASE}/notifications/me/unread-count`, () => {
        countRequests += 1;
        return HttpResponse.json(apiErrorBody('INTERNAL_ERROR', 'boom'), { status: 500 });
      }),
    );
    await vi.advanceTimersByTimeAsync(5 * 60_000);

    // One failed poll after a minute (with its retries), then nothing for the next four minutes.
    expect(countRequests).toBeGreaterThan(0);
    expect(countRequests).toBeLessThanOrEqual(4);
  });

  it('brings the badge up to date with the list it loads', async () => {
    const all = unreadNotifications(3);
    useServerNotifications(all);
    // The app's own query client: within its 30-second stale time, only the page's refetch on
    // opening brings the badge up to date.
    renderInShell(['/map'], createWebQueryClient());
    const user = userEvent.setup();
    expect(await within(desktopHeader()).findByText('3')).toBeInTheDocument();

    // A notification arrives while the badge's count is still fresh.
    all.unshift({ ...unreadNotifications(1)[0]!, id: 'n-new', title: 'Update new' });
    await user.click(within(desktopHeader()).getByRole('link', { name: /Notifications/ }));

    expect(await screen.findByText('Update new')).toBeInTheDocument();
    expect(await within(desktopHeader()).findByText('4')).toBeInTheDocument();
  });

  it('marks every notification read on the server, past the 50 the list holds', async () => {
    const requests = useServerNotifications(unreadNotifications(120));
    renderInShell(['/notifications']);
    const user = userEvent.setup();
    // Above 99 the pill reads "99+"; screen readers get the exact count.
    expect(await within(desktopHeader()).findByText('99+')).toBeInTheDocument();
    expect(within(desktopHeader()).getByText('120')).toHaveClass('sr-only');
    expect(await screen.findByText('Update 0')).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: 'Mark all as read' }));

    // One request for all 120, not one per notification shown; then the list and count again.
    await waitFor(() => expect(within(desktopHeader()).queryByText('99+')).not.toBeInTheDocument());
    expect(screen.queryByRole('button', { name: 'Mark all as read' })).not.toBeInTheDocument();
    // The button is gone, so the keyboard goes on from the page's heading beside it.
    expect(screen.getByRole('heading', { level: 1, name: 'Notifications' })).toHaveFocus();
    expect(screen.queryByRole('button', { name: 'Mark as read' })).not.toBeInTheDocument();
    expect(requests).toEqual({ list: 2, readOne: 0, readAll: 1 });
  });

  it('offers mark all read while only notifications older than the list are unread', async () => {
    const requests = useServerNotifications(readThenUnread(50, 70));
    renderInShell(['/notifications']);
    const user = userEvent.setup();
    expect(await within(desktopHeader()).findByText('70')).toBeInTheDocument();
    expect(await screen.findByText('Update 0')).toBeInTheDocument();
    // Every notification shown is read, but 70 older ones still count.
    expect(screen.queryByRole('button', { name: 'Mark as read' })).not.toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: 'Mark all as read' }));

    await waitFor(() => expect(within(desktopHeader()).queryByText('70')).not.toBeInTheDocument());
    expect(screen.queryByRole('button', { name: 'Mark all as read' })).not.toBeInTheDocument();
    expect(requests.readAll).toBe(1);
  });

  it('keeps the action and says so when mark all read fails', async () => {
    useServerNotifications(unreadNotifications(2));
    server.use(
      http.patch(`${API_BASE}/notifications/me/read-all`, () =>
        HttpResponse.json(apiErrorBody('INTERNAL_ERROR', 'boom'), { status: 500 }),
      ),
    );
    renderInShell(['/notifications']);
    const user = userEvent.setup();
    expect(await within(desktopHeader()).findByText('2')).toBeInTheDocument();

    await user.click(await screen.findByRole('button', { name: 'Mark all as read' }));

    expect(await screen.findByText(/An unexpected error occurred/)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Mark all as read' })).not.toHaveAttribute('aria-disabled');
    expect(within(desktopHeader()).getByText('2')).toBeInTheDocument();
  });
});

/** {@link useServerNotifications} with the older pages: `limit`, and `before` with `beforeId`. */
function usePagingServer(all: AppNotification[]) {
  const requests = useServerNotifications(all);
  const pages: string[] = [];
  /** Set to hold back the answer to the next request for an older page. */
  const older: { wait: Promise<void> | null } = { wait: null };
  server.use(
    http.get(`${API_BASE}/notifications/me`, async ({ request }) => {
      requests.list += 1;
      const params = new URL(request.url).searchParams;
      const last = params.get('beforeId');
      const start = last ? all.findIndex((n) => n.id === last) + 1 : 0;
      if (last) expect(params.get('before')).toBe(all[start - 1]?.createdAt);
      pages.push(last ?? 'newest');
      const rows = structuredClone(all.slice(start, start + Number(params.get('limit') ?? 50)));
      if (last) await older.wait;
      return HttpResponse.json(rows);
    }),
  );
  return { requests, pages, older };
}

describe('older notifications (E2E-WC-19)', () => {
  const showOlder = () => screen.findByRole('button', { name: 'Show older notifications' });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('loads them page by page to the last one, each once, and the badge stays as it is', async () => {
    const { pages } = usePagingServer(unreadNotifications(120));
    renderInShell(['/notifications']);
    const user = userEvent.setup();
    expect(await screen.findByText('Your 50 most recent notifications are loaded.')).toBeInTheDocument();
    expect(screen.queryByText('Update 50')).not.toBeInTheDocument();

    await user.click(await showOlder());
    expect(await screen.findByText('Your 100 most recent notifications are loaded.')).toBeInTheDocument();
    expect(within(desktopHeader()).getByText('120')).toBeInTheDocument();

    await user.click(await showOlder());
    expect(await screen.findByText('Your 120 most recent notifications are loaded.')).toBeInTheDocument();
    expect(screen.getAllByText(/^Update \d+$/).map((title) => title.textContent)).toEqual(
      Array.from({ length: 120 }, (_, index) => `Update ${index}`),
    );
    expect(pages).toEqual(['newest', 'n-49', 'n-99']);
    expect(within(desktopHeader()).getByText('120')).toBeInTheDocument();
    // Nothing older is left: the button is gone, and the keyboard keeps its place.
    expect(screen.queryByRole('button', { name: 'Show older notifications' })).not.toBeInTheDocument();
    expect(screen.getByRole('status')).toHaveFocus();
  });

  it('offers none when the list ends exactly with the page', async () => {
    usePagingServer(unreadNotifications(50));
    renderInShell(['/notifications']);

    expect(await screen.findByText('Your 50 most recent notifications are loaded.')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Show older notifications' })).not.toBeInTheDocument();
  });

  it('offers none against a server without paging', async () => {
    useServerNotifications(unreadNotifications(120));
    renderInShell(['/notifications']);

    expect(await screen.findByText('Update 49')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Show older notifications' })).not.toBeInTheDocument();
  });

  it('marks an older one as read in place, and the badge counts one fewer', async () => {
    const { requests } = usePagingServer(readThenUnread(50, 2));
    renderInShell(['/notifications']);
    const user = userEvent.setup();
    await user.click(await showOlder());
    const row = (await screen.findByText('Update 51')).closest('li')!;

    await user.click(within(row).getByRole('button', { name: 'Mark as read' }));

    await waitFor(() => expect(screen.getAllByRole('button', { name: 'Mark as read' })).toHaveLength(1));
    expect(await within(desktopHeader()).findByText('1')).toBeInTheDocument();
    expect(screen.getByText('Update 51')).toBeInTheDocument();
    expect(requests).toEqual({ list: 2, readOne: 1, readAll: 0 });
  });

  it('marks all of them read, the loaded older ones too', async () => {
    const { requests } = usePagingServer(unreadNotifications(60));
    renderInShell(['/notifications']);
    const user = userEvent.setup();
    await user.click(await showOlder());
    expect(await screen.findByText('Update 59')).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: 'Mark all as read' }));

    await waitFor(() => expect(screen.queryByRole('button', { name: 'Mark as read' })).not.toBeInTheDocument());
    expect(screen.getByText('Update 59')).toBeInTheDocument();
    expect(within(desktopHeader()).queryByText('60')).not.toBeInTheDocument();
    expect(requests.readAll).toBe(1);
  });

  it('leaves nothing unread when older ones are asked for right after marking all read', async () => {
    const { pages } = usePagingServer(unreadNotifications(60));
    renderInShell(['/notifications']);
    const user = userEvent.setup();
    await showOlder();
    let refetched = () => {};
    const refetch = new Promise<void>((resolve) => {
      refetched = resolve;
    });
    let answer = () => {};
    const wait = new Promise<void>((resolve) => {
      answer = resolve;
    });
    // Holds the refetch after the PATCH back, then lets the paging server answer it.
    server.use(
      http.get(`${API_BASE}/notifications/me`, async () => {
        refetched();
        await wait;
      }),
    );

    await user.click(screen.getByRole('button', { name: 'Mark all as read' }));
    await refetch;
    // Loading older ones now would take the refetch's place and keep the rows unread.
    await user.click(await showOlder());
    expect(pages).toEqual(['newest']);
    answer();
    await waitFor(async () => expect(await showOlder()).toHaveAttribute('aria-disabled', 'false'));
    await user.click(await showOlder());

    expect(await screen.findByText('Update 59')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Mark as read' })).not.toBeInTheDocument();
  });

  it('leaves the focus where the user went while the last older ones were on their way', async () => {
    const { older } = usePagingServer(readThenUnread(60, 0));
    renderInShell(['/notifications']);
    const user = userEvent.setup();
    let answer = () => {};
    older.wait = new Promise((resolve) => {
      answer = resolve;
    });

    await user.click(await showOlder());
    await user.click(screen.getByRole('button', { name: /^All/ }));
    answer();

    expect(await screen.findByText('Update 59')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /^All/ })).toHaveFocus();
  });

  it('keeps the place of a user who was in another window while the last older ones arrived', async () => {
    const { older } = usePagingServer(readThenUnread(60, 0));
    renderInShell(['/notifications']);
    const user = userEvent.setup();
    let answer = () => {};
    older.wait = new Promise((resolve) => {
      answer = resolve;
    });

    const button = await showOlder();
    await user.click(button);
    fireEvent.blur(button); // the window's, the button stays the active element
    answer();

    const line = await screen.findByText('Your 60 most recent notifications are loaded.');
    await waitFor(() => expect(line).toHaveFocus());
  });

  it('does not take the focus when the row marked as read meanwhile gave its own up', async () => {
    const all = readThenUnread(60, 0);
    Object.assign(all[0]!, { status: 'SENT', readAt: null });
    const { older } = usePagingServer(all);
    renderInShell(['/notifications']);
    const user = userEvent.setup();
    let answer = () => {};
    older.wait = new Promise((resolve) => {
      answer = resolve;
    });

    await user.click(await showOlder());
    await user.click(screen.getByRole('button', { name: 'Mark as read' }));
    await waitFor(() => expect(screen.queryByRole('button', { name: 'Mark as read' })).not.toBeInTheDocument());
    answer();

    const line = await screen.findByText('Your 60 most recent notifications are loaded.');
    expect(line).not.toHaveFocus();
  });

  it('keeps a notification read that was marked while older ones were on their way', async () => {
    const all = readThenUnread(60, 0);
    Object.assign(all[0]!, { status: 'SENT', readAt: null });
    const { older } = usePagingServer(all);
    renderInShell(['/notifications']);
    const user = userEvent.setup();
    let answer = () => {};
    older.wait = new Promise((resolve) => {
      answer = resolve;
    });

    await user.click(await showOlder());
    expect(await screen.findByRole('button', { name: 'Loading…' })).toHaveAttribute('aria-disabled', 'true');
    await user.click(screen.getByRole('button', { name: 'Mark as read' }));
    await waitFor(() => expect(screen.queryByRole('button', { name: 'Mark as read' })).not.toBeInTheDocument());
    answer();

    expect(await screen.findByText('Update 59')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Mark as read' })).not.toBeInTheDocument();
  });

  it('keeps the list and offers them again when they fail to load', async () => {
    usePagingServer(unreadNotifications(60));
    renderInShell(['/notifications']);
    const user = userEvent.setup();
    await showOlder();
    failNextRead('/notifications/me');

    await user.click(await showOlder());

    expect(await screen.findByText(/An unexpected error occurred/)).toBeInTheDocument();
    expect(screen.getByText('Update 0')).toBeInTheDocument();

    await user.click(await showOlder());

    expect(await screen.findByText('Update 59')).toBeInTheDocument();
    expect(screen.queryByText(/An unexpected error occurred/)).not.toBeInTheDocument();
  });

  it('polls every loaded page, so an arrival leaves no gap between them', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const all = unreadNotifications(60);
    const { pages } = usePagingServer(all);
    renderInShell(['/notifications'], createWebQueryClient());
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    await user.click(await showOlder());
    expect(await screen.findByText('Update 59')).toBeInTheDocument();

    all.unshift({ ...unreadNotifications(1)[0]!, id: 'n-new', title: 'Update new' });
    await vi.advanceTimersByTimeAsync(61_000);

    expect(await screen.findByText('Update new')).toBeInTheDocument();
    expect(screen.getAllByText(/^Update \d+$/)).toHaveLength(60);
    // The older page now starts one earlier: what the arrival pushed off the first page is on it.
    expect(pages).toEqual(['newest', 'n-49', 'newest', 'n-48']);
  });

  it('offers them while the filter shows none of the loaded ones', async () => {
    usePagingServer(readThenUnread(50, 3));
    renderInShell(['/notifications']);
    const user = userEvent.setup();
    await screen.findByText('Update 0');
    await user.click(screen.getByRole('button', { name: /^Unread/ }));
    expect(screen.getByText('Nothing in this filter')).toBeInTheDocument();
    expect(screen.getByText(/Older ones are not loaded yet/)).toBeInTheDocument();

    await user.click(await showOlder());

    expect(await screen.findByText('Update 52')).toBeInTheDocument();
    expect(screen.getAllByRole('button', { name: 'Mark as read' })).toHaveLength(3);
  });
});

describe('NotificationsPage after a failed read (E2E-WE-41)', () => {
  it('offers a retry that refetches the list', async () => {
    useNotificationHandlers(makeNotifications());
    failNextRead('/notifications/me');
    renderNotifications();

    await pressRetry();
    expect(await screen.findByText('Welcome to Parkio')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Try again' })).not.toBeInTheDocument();
  });
});
