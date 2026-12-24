import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { clearUserSessionQueries } from '@/data/sessionQueryCache';
import { createTestQueryClient } from '@/test/utils';
import { forgetPlaceJustLeft, leftLongAgo, placeForShare, rememberPlaceJustLeft } from './placeJustLeft';

const NOW = Date.parse('2026-07-25T22:00:00.000Z');
const MINUTE = 60_000;
const place = (minutesAgo: number) => ({
  latitude: 38.4237,
  longitude: 27.1428,
  leftAt: NOW - minutesAgo * MINUTE,
});

describe('the place just left', () => {
  let client: ReturnType<typeof createTestQueryClient>;

  beforeEach(() => {
    vi.setSystemTime(NOW);
    client = createTestQueryClient();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it('is there for a share until its photo would come too late', () => {
    expect(placeForShare(client)).toBeNull();
    rememberPlaceJustLeft(client, place(0));

    vi.setSystemTime(NOW + 30 * MINUTE - 1);
    expect(placeForShare(client)).toEqual(place(0));
    expect(leftLongAgo(NOW)).toBe(false);
    vi.setSystemTime(NOW + 30 * MINUTE);
    expect(placeForShare(client)).toBeNull();
    expect(leftLongAgo(NOW)).toBe(true);
  });

  it('is not remembered when the parking ended five minutes after the press', () => {
    rememberPlaceJustLeft(client, place(5));
    expect(placeForShare(client)).toBeNull();

    rememberPlaceJustLeft(client, place(4.9));
    expect(placeForShare(client)).toEqual(place(4.9));
  });

  it('is forgotten when the offer is over', () => {
    rememberPlaceJustLeft(client, place(0));
    forgetPlaceJustLeft(client);
    expect(placeForShare(client)).toBeNull();
  });

  it('goes with the other data of the account at its sign-out', async () => {
    rememberPlaceJustLeft(client, place(0));
    await clearUserSessionQueries(client);
    expect(placeForShare(client)).toBeNull();
  });
});
