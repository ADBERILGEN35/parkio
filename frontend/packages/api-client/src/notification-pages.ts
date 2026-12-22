import { isUnreadNotification, type AppNotification } from '@parkio/types';

/** A position in the caller's notifications, newest first: `createdAt` exactly as the server wrote it, and the id. */
export type NotificationCursor = Pick<AppNotification, 'createdAt' | 'id'>;

/** How many notifications one page of the apps' lists shows. */
export const NOTIFICATIONS_PAGE_SIZE = 50;

/**
 * How many the lists ask for: one more than a page shows, which says whether there are older ones. A server
 * without paging answers at most 50, so against it a list offers no older ones.
 */
export const NOTIFICATIONS_PAGE_LIMIT = NOTIFICATIONS_PAGE_SIZE + 1;

/** Where the page after `page` starts; undefined when there is none. */
export function nextNotificationCursor(page: AppNotification[]): NotificationCursor | undefined {
  return page.length > NOTIFICATIONS_PAGE_SIZE ? page[NOTIFICATIONS_PAGE_SIZE - 1] : undefined;
}

/** The loaded pages as one list, each notification once. */
export function joinNotificationPages(pages: AppNotification[][]): AppNotification[] {
  const rows = pages.flatMap((page) => page.slice(0, NOTIFICATIONS_PAGE_SIZE));
  return [...new Map(rows.map((row) => [row.id, row])).values()];
}

/** The pages with `updated` in place of the notification it is, whichever page holds it. */
export function replaceNotification(pages: AppNotification[][], updated: AppNotification): AppNotification[][] {
  return pages.map((page) => page.map((row) => (row.id === updated.id ? updated : row)));
}

/**
 * `pages` after a "mark all read" that was asked for while the list held `shown`: those are read now. One that
 * arrived since may have missed it, so it stays as it is.
 */
export function markNotificationsRead(
  pages: AppNotification[][],
  shown: AppNotification[][],
  readAt: string,
): AppNotification[][] {
  const read = shown.map((page) =>
    page.map((row) => (isUnreadNotification(row) ? { ...row, status: 'READ' as const, readAt } : row)),
  );
  return keepNotificationsRead(read, pages);
}

/**
 * `next` with every notification that is read in `shown` kept read. An answer asked for before a mark-as-read
 * still calls it unread, and so do the pages a list held when it began to load an older one. A read notification
 * never becomes unread again, so the read one is always the newer truth.
 */
export function keepNotificationsRead(
  shown: AppNotification[][] | undefined,
  next: AppNotification[][],
): AppNotification[][] {
  const read = new Map<string, AppNotification>();
  for (const row of shown?.flat() ?? []) {
    if (!isUnreadNotification(row)) read.set(row.id, row);
  }
  return next.map((page) =>
    page.map((row) => {
      const known = isUnreadNotification(row) ? read.get(row.id) : undefined;
      return known ? { ...row, status: known.status, readAt: known.readAt } : row;
    }),
  );
}
