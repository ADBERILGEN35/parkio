import { queryOptions } from '@tanstack/react-query';
import { notificationsApi } from '@/services/api';
import { notificationsKeys } from '../keys';

/** The notifications screen's list: the 50 most recent. */
export function myNotificationsQueryOptions() {
  return queryOptions({
    queryKey: notificationsKeys.all,
    queryFn: async ({ signal, client }) => {
      const notifications = await notificationsApi.getMyNotifications({ signal });
      // A fresh list can hold notifications the unread count has not counted yet.
      void client.invalidateQueries({ queryKey: notificationsKeys.unreadCount() });
      return notifications;
    },
  });
}

/** All of the user's unread notifications, counted by notification-service, past the list's 50. */
export function unreadNotificationCountQueryOptions() {
  return queryOptions({
    queryKey: notificationsKeys.unreadCount(),
    queryFn: ({ signal }) => notificationsApi.getMyUnreadCount({ signal }),
  });
}
