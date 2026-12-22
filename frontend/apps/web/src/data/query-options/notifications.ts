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
import type { ParkioSdk } from '@/app/sdk';
import { notificationsKeys } from '@/data/keys';

/**
 * The web has no push, so open pages ask for new notifications at this interval (as mobile does).
 * TanStack Query pauses it while the tab is hidden and refetches when the tab is shown again.
 */
export const NOTIFICATIONS_POLL_MS = 60_000;

/** After a failed poll the next one waits this long; a success returns to the normal interval. */
export const NOTIFICATIONS_POLL_AFTER_ERROR_MS = 5 * 60_000;

function notificationsPollInterval(query: { state: { status: string } }): number {
  return query.state.status === 'error' ? NOTIFICATIONS_POLL_AFTER_ERROR_MS : NOTIFICATIONS_POLL_MS;
}

/** The notifications page's list, as its cache holds it: one entry per loaded page. */
export type NotificationPages = InfiniteData<AppNotification[], NotificationCursor | undefined>;

/**
 * The notifications page's list: the most recent page, and the older ones the user loaded. A poll
 * asks for all of them again, each from where the one before now ends, so an arrival leaves no gap.
 */
export function myNotificationsQueryOptions(sdk: ParkioSdk) {
  return infiniteQueryOptions({
    queryKey: notificationsKeys.all,
    queryFn: ({ pageParam, signal }) =>
      sdk.notificationsApi.getMyNotifications({ signal, limit: NOTIFICATIONS_PAGE_LIMIT, before: pageParam }),
    initialPageParam: undefined as NotificationCursor | undefined,
    getNextPageParam: nextNotificationCursor,
    refetchInterval: notificationsPollInterval,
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

/**
 * How many of the caller's notifications are unread, all of them, counted by notification-service:
 * the nav badge's number, and whether "Mark all as read" has anything to do.
 */
export function unreadNotificationCountQueryOptions(sdk: ParkioSdk) {
  return queryOptions({
    queryKey: notificationsKeys.unreadCount(),
    queryFn: ({ signal }) => sdk.notificationsApi.getMyUnreadCount({ signal }),
    select: (response) => response.count,
    refetchInterval: notificationsPollInterval,
  });
}
