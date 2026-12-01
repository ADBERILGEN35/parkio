import { queryOptions } from '@tanstack/react-query';
import { notificationsApi } from '@/services/api';
import { notificationsKeys } from '../keys';

/** How often the notifications screen fetches its list, and the unread count with it, while it is open. */
export const NOTIFICATIONS_REFRESH_MS = 60_000;

/** The notifications screen's list: the 50 most recent. */
export function myNotificationsQueryOptions() {
  return queryOptions({
    queryKey: notificationsKeys.all,
    queryFn: ({ signal }) => notificationsApi.getMyNotifications({ signal }),
  });
}

/** All of the user's unread notifications, counted by notification-service, past the list's 50. */
export function unreadNotificationCountQueryOptions() {
  return queryOptions({
    queryKey: notificationsKeys.unreadCount(),
    queryFn: ({ signal }) => notificationsApi.getMyUnreadCount({ signal }),
  });
}
