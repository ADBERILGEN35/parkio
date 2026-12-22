import type { AppNotification } from '@parkio/types';
import { describe, expect, it } from 'vitest';
import {
  NOTIFICATIONS_PAGE_LIMIT,
  NOTIFICATIONS_PAGE_SIZE,
  joinNotificationPages,
  keepNotificationsRead,
  markNotificationsRead,
  nextNotificationCursor,
  replaceNotification,
} from './notification-pages';

function row(index: number, read = false): AppNotification {
  return {
    id: `n-${index}`,
    type: 'SYSTEM',
    channel: 'IN_APP',
    title: `Notification ${index}`,
    body: 'Parkio',
    metadata: {},
    status: read ? 'READ' : 'SENT',
    createdAt: '2026-11-30T09:00:00.123456Z',
    readAt: read ? '2026-11-30T10:00:00Z' : null,
  };
}

const rows = (from: number, count: number) => Array.from({ length: count }, (_, index) => row(from + index));

describe('nextNotificationCursor', () => {
  it('continues after the last notification shown when the answer holds one more', () => {
    expect(nextNotificationCursor(rows(0, NOTIFICATIONS_PAGE_LIMIT))).toMatchObject({
      id: `n-${NOTIFICATIONS_PAGE_SIZE - 1}`,
      createdAt: '2026-11-30T09:00:00.123456Z',
    });
  });

  it('ends at a page that is exactly full, which is also all a server without paging answers', () => {
    expect(nextNotificationCursor(rows(0, NOTIFICATIONS_PAGE_SIZE))).toBeUndefined();
    expect(nextNotificationCursor([])).toBeUndefined();
  });
});

describe('joinNotificationPages', () => {
  it('shows the notification that only announced the next page once, in its place', () => {
    const joined = joinNotificationPages([rows(0, NOTIFICATIONS_PAGE_LIMIT), rows(NOTIFICATIONS_PAGE_SIZE, 20)]);

    expect(joined.map((item) => item.id)).toEqual(rows(0, 70).map((item) => item.id));
  });

  it('shows a page a server repeated once', () => {
    expect(joinNotificationPages([rows(0, 50), rows(0, 50)])).toHaveLength(50);
  });
});

describe('replaceNotification', () => {
  it('reaches a notification on any page', () => {
    const pages = replaceNotification([rows(0, 3), rows(3, 3)], row(4, true));

    expect(pages.flat().filter((item) => item.status === 'READ').map((item) => item.id)).toEqual(['n-4']);
  });
});

describe('markNotificationsRead', () => {
  it('marks what the list showed when it was asked for, on any page, and not what arrived since', () => {
    const shown = [[row(1), row(2, true)], [row(3)]];

    const marked = markNotificationsRead([[row(0), row(1), row(2, true)], [row(3)]], shown, '2026-11-30T11:00:00Z');

    expect(marked.flat().map((item) => item.readAt)).toEqual([
      null,
      '2026-11-30T11:00:00Z',
      '2026-11-30T10:00:00Z',
      '2026-11-30T11:00:00Z',
    ]);
    expect(marked[0]?.[0]).toEqual(row(0));
  });
});

describe('keepNotificationsRead', () => {
  it('keeps what was read while the answer was on its way, and takes everything else from the answer', () => {
    const answer = [[{ ...row(0), title: 'Rewritten' }, row(1)], [row(2)]];

    const kept = keepNotificationsRead([[row(0, true), row(1)]], answer);

    expect(kept[0]?.[0]).toEqual({ ...row(0, true), title: 'Rewritten' });
    expect(kept[0]?.[1]).toBe(answer[0]?.[1]);
    expect(kept[1]).toEqual([row(2)]);
  });

  it('takes the first answer as it is', () => {
    expect(keepNotificationsRead(undefined, [[row(0)]])).toEqual([[row(0)]]);
  });
});
