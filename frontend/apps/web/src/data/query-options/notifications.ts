import { queryOptions } from '@tanstack/react-query';
import type { ParkioSdk } from '@/app/sdk';
import { notificationsKeys } from '@/data/keys';

/** The notifications page's list: the 50 most recent. */
export function myNotificationsQueryOptions(sdk: ParkioSdk) {
  return queryOptions({
    queryKey: notificationsKeys.all,
    queryFn: ({ signal }) => sdk.notificationsApi.getMyNotifications({ signal }),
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
  });
}
