import { describe, expect, it } from 'vitest';
import { unreadNotificationCountResponseSchema } from './notification';

/** `GET /notifications/me/unread-count`: the badges' count, uncapped (unlike the list's 50). */
describe('unread notification count contract', () => {
  it.each([0, 1, 50, 51, 120, 10_000])('accepts a count of %i', (count) => {
    expect(unreadNotificationCountResponseSchema.parse({ count })).toEqual({ count });
  });

  it.each([
    ['a negative count', { count: -1 }],
    ['a fraction', { count: 2.5 }],
    ['a numeric string', { count: '3' }],
    ['null', { count: null }],
    ['no count', {}],
    ['a list instead of a count', [{ count: 3 }]],
  ])('rejects %s', (_kind, payload) => {
    expect(unreadNotificationCountResponseSchema.safeParse(payload).success).toBe(false);
  });

  it('drops fields it does not know', () => {
    expect(unreadNotificationCountResponseSchema.parse({ count: 3, latestAt: '2026-11-30T09:00:00Z' })).toEqual(
      { count: 3 },
    );
  });
});
