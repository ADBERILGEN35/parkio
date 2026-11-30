import type { AppNotification } from '@parkio/types';
import { http, HttpResponse } from 'msw';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { Route, Routes, useLocation } from 'react-router-dom';
import { describe, expect, it } from 'vitest';
import { AppShell } from '@/components/shell/AppShell';
import { API_BASE, server } from '@/test/server';
import { renderWithProviders } from '@/test/utils';
import { NotificationsPage } from './NotificationsPage';

function makeNotifications(): AppNotification[] {
  return [
    {
      id: 'n-unread',
      type: 'POINT_EARNED',
      channel: 'IN_APP',
      title: 'You earned points',
      body: 'Your spot was verified.',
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
      status: 'READ',
      createdAt: '2026-06-10T09:00:00Z',
      readAt: '2026-06-10T10:00:00Z',
    },
  ];
}

/** Stateful handlers: PATCH mutates the list the next GET returns. */
function useNotificationHandlers(notifications: AppNotification[]) {
  let getCount = 0;
  server.use(
    http.get(`${API_BASE}/notifications/me`, () => {
      getCount += 1;
      return HttpResponse.json(notifications);
    }),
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
    </Routes>,
    { authRoles: ['USER'], initialEntries },
  );
}

function LocationProbe({ label }: { label: string }) {
  const location = useLocation();
  return <div>{`${label}:${location.pathname}${location.search}`}</div>;
}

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
    server.use(http.get(`${API_BASE}/notifications/me`, () => HttpResponse.json([])));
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
 * The server keeps the unread count: `unread` notifications, while the list returns its 50 most
 * recent. A mark-as-read lowers both.
 */
function useCountedNotificationHandlers(listed: AppNotification[], unread: number) {
  const state = { unread, listRequests: 0 };
  server.use(
    http.get(`${API_BASE}/notifications/me`, () => {
      state.listRequests += 1;
      return HttpResponse.json(listed.slice(0, 50));
    }),
    http.get(`${API_BASE}/notifications/me/unread-count`, () =>
      HttpResponse.json({ count: state.unread }),
    ),
    http.patch(`${API_BASE}/notifications/:id/read`, ({ params }) => {
      const target = listed.find((n) => n.id === params.id);
      if (!target) return HttpResponse.json(null, { status: 404 });
      if (target.status !== 'READ') state.unread -= 1;
      target.status = 'READ';
      target.readAt = '2026-11-30T10:30:00Z';
      return HttpResponse.json(target);
    }),
  );
  return state;
}

function renderInShell(initialEntries: string[]) {
  return renderWithProviders(
    <Routes>
      <Route element={<AppShell />}>
        <Route path="/notifications" element={<NotificationsPage />} />
        <Route path="/map" element={<div>Map page stub</div>} />
      </Route>
    </Routes>,
    { authRoles: ['USER'], initialEntries },
  );
}

function desktopHeader(): HTMLElement {
  const header = screen.getByRole('link', { name: 'Parkio home' }).closest('header');
  expect(header).not.toBeNull();
  return header as HTMLElement;
}

describe('NotificationsPage and the nav badge', () => {
  it('counts past the 50 the list holds, and counts again after a mark-as-read', async () => {
    const backend = useCountedNotificationHandlers(unreadNotifications(50), 51);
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
    expect(backend.listRequests).toBe(1);
  });

  it('brings the badge up to date with the list it loads', async () => {
    const listed = unreadNotifications(3);
    const backend = useCountedNotificationHandlers(listed, 3);
    renderInShell(['/map']);
    const user = userEvent.setup();
    expect(await within(desktopHeader()).findByText('3')).toBeInTheDocument();

    // A notification arrives while the badge's count is still fresh.
    listed.unshift({ ...unreadNotifications(1)[0]!, id: 'n-new', title: 'Update new' });
    backend.unread = 4;
    await user.click(within(desktopHeader()).getByRole('link', { name: /Notifications/ }));

    expect(await screen.findByText('Update new')).toBeInTheDocument();
    expect(await within(desktopHeader()).findByText('4')).toBeInTheDocument();
  });
});
