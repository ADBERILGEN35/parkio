import { queryOptions } from '@tanstack/react-query';
import type { ParkioSdk } from '@/app/sdk';
import { notificationsKeys } from '@/data/keys';

/**
 * The web has no push, so open pages ask for new notifications at this interval (as mobile does).
 * TanStack Query pauses it while the tab is hidden and refetches when the tab is shown again.
 */
export const NOTIFICATIONS_POLL_MS = 60_000;

/** The notifications page's list: the 50 most recent. */
export function myNotificationsQueryOptions(sdk: ParkioSdk) {
  return queryOptions({
    queryKey: notificationsKeys.all,
    queryFn: ({ signal }) => sdk.notificationsApi.getMyNotifications({ signal }),
    refetchInterval: NOTIFICATIONS_POLL_MS,
  });
}

/**
 * How many of the caller's notifications are unread, all of them, counted by notification-service:
 * the nav badge's number, and whether "Mark all as read" has anything to do.
 */
export function unreadNotificationCountQueryOptions(sdk: ParkioSdk) {
  return queryOptions({
    queryKey: notificationsKeys.unreadCount(),
    queryFn: ({ signal }) => sdk.notificationsApi.getMyUnreadCount({ signal }),
    select: (response) => response.count,
    refetchInterval: NOTIFICATIONS_POLL_MS,
  });
}
