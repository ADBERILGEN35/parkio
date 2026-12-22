import {
  NOTIFICATIONS_PAGE_LIMIT,
  keepNotificationsRead,
  nextNotificationCursor,
  type NotificationCursor,
} from '@parkio/api-client';
import type { AppNotification } from '@parkio/types';
import {
  infiniteQueryOptions,
  queryOptions,
  replaceEqualDeep,
  type InfiniteData,
} from '@tanstack/react-query';
import { notificationsApi } from '@/services/api';
import { notificationsKeys } from '../keys';

/** How often the notifications screen fetches its list, and the unread count with it, while it is open. */
export const NOTIFICATIONS_REFRESH_MS = 60_000;

/** The notifications screen's list, as its cache holds it: one entry per loaded page. */
export type NotificationPages = InfiniteData<AppNotification[], NotificationCursor | undefined>;

/**
 * The notifications screen's list: the most recent page, and the older ones the user loaded. A
 * refresh asks for all of them again, each from where the one before now ends, so an arrival leaves
 * no gap.
 */
export function myNotificationsQueryOptions() {
  return infiniteQueryOptions({
    queryKey: notificationsKeys.all,
    queryFn: ({ pageParam, signal }) =>
      notificationsApi.getMyNotifications({ signal, limit: NOTIFICATIONS_PAGE_LIMIT, before: pageParam }),
    initialPageParam: undefined as NotificationCursor | undefined,
    getNextPageParam: nextNotificationCursor,
    // A row marked as read while the list or an older page is on its way stays read.
    structuralSharing: (shown, next) => {
      const pages = next as NotificationPages;
      return replaceEqualDeep(shown, {
        ...pages,
        pages: keepNotificationsRead((shown as NotificationPages | undefined)?.pages, pages.pages),
      });
    },
  });
}

/** All of the user's unread notifications, counted by notification-service, not only the loaded ones. */
export function unreadNotificationCountQueryOptions() {
  return queryOptions({
    queryKey: notificationsKeys.unreadCount(),
    queryFn: ({ signal }) => notificationsApi.getMyUnreadCount({ signal }),
  });
}
