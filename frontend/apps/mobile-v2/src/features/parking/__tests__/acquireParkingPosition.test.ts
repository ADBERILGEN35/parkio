import type { LocationObject } from 'expo-location';
import {
  PARKING_FIX_MAX_ACCURACY_M,
  PARKING_FIX_MAX_AGE_MS,
  PARKING_FIX_TIMEOUT_MS,
  acquireParkingPosition,
  isFreshParkingFix,
} from '../acquireParkingPosition';

jest.mock('expo-location', () => ({
  Accuracy: { Lowest: 1, Low: 2, Balanced: 3, High: 4, Highest: 5, BestForNavigation: 6 },
  getLastKnownPositionAsync: jest.fn(),
  getCurrentPositionAsync: jest.fn(),
  getForegroundPermissionsAsync: jest.fn(),
}));

const Location = jest.requireMock('expo-location') as {
  getLastKnownPositionAsync: jest.Mock;
  getCurrentPositionAsync: jest.Mock;
  getForegroundPermissionsAsync: jest.Mock;
};

const NOW = Date.parse('2026-11-30T09:00:00Z');
const CACHED = { latitude: 41.01, longitude: 29.01 };
const FRESH = { latitude: 41.05, longitude: 29.05 };

function fix(
  coords: { latitude: number; longitude: number },
  accuracy: number | null,
  ageMs: number,
): LocationObject {
  return {
    coords: { ...coords, accuracy, altitude: null, altitudeAccuracy: null, heading: null, speed: null },
    timestamp: NOW - ageMs,
  };
}

function codedError(code: string) {
  return Object.assign(new Error(code), { code });
}

describe('acquireParkingPosition (#668)', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    jest.useFakeTimers({ now: NOW });
    Location.getForegroundPermissionsAsync.mockResolvedValue({ granted: false, canAskAgain: false });
  });

  afterEach(() => {
    jest.useRealTimers();
  });

  it('states the bounds: 10 s age, 100 m accuracy, 15 s timeout', () => {
    expect(PARKING_FIX_MAX_AGE_MS).toBe(10_000);
    expect(PARKING_FIX_MAX_ACCURACY_M).toBe(100);
    expect(PARKING_FIX_TIMEOUT_MS).toBe(15_000);
  });

  it('accepts a cached fix only inside both bounds', () => {
    expect(isFreshParkingFix(fix(CACHED, 100, 10_000), NOW)).toBe(true);
    expect(isFreshParkingFix(fix(CACHED, 100, 10_001), NOW)).toBe(false);
    expect(isFreshParkingFix(fix(CACHED, 101, 0), NOW)).toBe(false);
    expect(isFreshParkingFix(fix(CACHED, null, 0), NOW)).toBe(false);
    expect(isFreshParkingFix(fix(CACHED, -1, 0), NOW)).toBe(false);
    // A fix stamped in the future means the clock is off; it is not trusted.
    expect(isFreshParkingFix(fix(CACHED, 10, -60_000), NOW)).toBe(false);
  });

  it('uses a fresh, accurate cached fix without taking a new one', async () => {
    Location.getLastKnownPositionAsync.mockResolvedValue(fix(CACHED, 12, 3_000));

    await expect(acquireParkingPosition()).resolves.toEqual({ ok: true, ...CACHED });
    expect(Location.getLastKnownPositionAsync).toHaveBeenCalledWith({
      maxAge: PARKING_FIX_MAX_AGE_MS,
      requiredAccuracy: PARKING_FIX_MAX_ACCURACY_M,
    });
    expect(Location.getCurrentPositionAsync).not.toHaveBeenCalled();
  });

  it.each([
    ['older than the age bound', fix(CACHED, 12, 600_000)],
    ['less accurate than the bound', fix(CACHED, 450, 1_000)],
    ['missing', null],
  ])('takes a new high-accuracy fix when the cached fix is %s', async (_label, cached) => {
    Location.getLastKnownPositionAsync.mockResolvedValue(cached);
    Location.getCurrentPositionAsync.mockResolvedValue(fix(FRESH, 8, 0));

    await expect(acquireParkingPosition()).resolves.toEqual({ ok: true, ...FRESH });
    expect(Location.getCurrentPositionAsync).toHaveBeenCalledWith({ accuracy: 4 });
  });

  it('takes a new fix when reading the cache fails for a reason other than permission', async () => {
    Location.getLastKnownPositionAsync.mockRejectedValue(codedError('ERR_LOCATION_UNAVAILABLE'));
    Location.getCurrentPositionAsync.mockResolvedValue(fix(FRESH, 8, 0));

    await expect(acquireParkingPosition()).resolves.toEqual({ ok: true, ...FRESH });
  });

  it('times out after the bound and returns no position', async () => {
    Location.getLastKnownPositionAsync.mockResolvedValue(fix(CACHED, 12, 600_000));
    Location.getCurrentPositionAsync.mockReturnValue(new Promise(() => {}));

    const result = acquireParkingPosition();
    await jest.advanceTimersByTimeAsync(PARKING_FIX_TIMEOUT_MS - 1);
    let settled = false;
    void result.then(() => {
      settled = true;
    });
    await Promise.resolve();
    expect(settled).toBe(false);

    await jest.advanceTimersByTimeAsync(1);
    await expect(result).resolves.toEqual({ ok: false, reason: 'timeout' });
  });

  it('the timeout also covers a cache read that never answers', async () => {
    Location.getLastKnownPositionAsync.mockReturnValue(new Promise(() => {}));

    const result = acquireParkingPosition();
    await jest.advanceTimersByTimeAsync(PARKING_FIX_TIMEOUT_MS);
    await expect(result).resolves.toEqual({ ok: false, reason: 'timeout' });
    expect(Location.getCurrentPositionAsync).not.toHaveBeenCalled();
  });

  it('refuses a new fix that is not accurate enough, and hands it back for the driver to judge', async () => {
    Location.getLastKnownPositionAsync.mockResolvedValue(null);
    Location.getCurrentPositionAsync.mockResolvedValue(fix(FRESH, 1_500, 0));

    await expect(acquireParkingPosition()).resolves.toEqual({
      ok: false,
      reason: 'inaccurate',
      rough: { ...FRESH, accuracy: 1_500 },
    });
  });

  it.each([null, -1, Number.NaN])('hands back nothing of a new fix with the accuracy %s', async (accuracy) => {
    Location.getLastKnownPositionAsync.mockResolvedValue(null);
    Location.getCurrentPositionAsync.mockResolvedValue(fix(FRESH, accuracy as number, 0));

    await expect(acquireParkingPosition()).resolves.toEqual({ ok: false, reason: 'inaccurate', rough: null });
  });

  it.each(['ERR_LOCATION_UNAUTHORIZED', 'ERR_DENIED_FOREGROUND_LOCATION_PERMISSION'])(
    'reports %s as a permission error with the current ask-again state',
    async (code) => {
      Location.getLastKnownPositionAsync.mockRejectedValue(codedError(code));
      Location.getForegroundPermissionsAsync.mockResolvedValue({ granted: false, canAskAgain: true });

      await expect(acquireParkingPosition()).resolves.toEqual({
        ok: false,
        reason: 'denied',
        canAskAgain: true,
      });
      expect(Location.getCurrentPositionAsync).not.toHaveBeenCalled();
    },
  );

  it.each([
    ['iOS precise location off', { granted: true, canAskAgain: true, ios: { scope: 'whenInUse', accuracy: 'reduced' } }],
    ['Android approximate location', { granted: true, canAskAgain: true, android: { accuracy: 'coarse' } }],
  ])('reports %s as approximate without taking a fix', async (_label, permission) => {
    Location.getForegroundPermissionsAsync.mockResolvedValue(permission);

    await expect(acquireParkingPosition()).resolves.toEqual({ ok: false, reason: 'approximate' });
    expect(Location.getLastKnownPositionAsync).not.toHaveBeenCalled();
    expect(Location.getCurrentPositionAsync).not.toHaveBeenCalled();
  });

  it('takes a fix as usual with precise permission', async () => {
    Location.getForegroundPermissionsAsync.mockResolvedValue({
      granted: true,
      canAskAgain: true,
      ios: { scope: 'whenInUse', accuracy: 'full' },
      android: { accuracy: 'fine' },
    });
    Location.getLastKnownPositionAsync.mockResolvedValue(null);
    Location.getCurrentPositionAsync.mockResolvedValue(fix(FRESH, 8, 0));

    await expect(acquireParkingPosition()).resolves.toEqual({ ok: true, ...FRESH });
  });

  it('reports a permission error from the new fix', async () => {
    Location.getLastKnownPositionAsync.mockResolvedValue(null);
    Location.getCurrentPositionAsync.mockRejectedValue(codedError('ERR_LOCATION_UNAUTHORIZED'));

    await expect(acquireParkingPosition()).resolves.toEqual({
      ok: false,
      reason: 'denied',
      canAskAgain: false,
    });
  });

  it('reports other failures as unavailable', async () => {
    Location.getLastKnownPositionAsync.mockResolvedValue(null);
    Location.getCurrentPositionAsync.mockRejectedValue(
      codedError('ERR_CURRENT_LOCATION_IS_UNAVAILABLE'),
    );

    await expect(acquireParkingPosition()).resolves.toEqual({ ok: false, reason: 'unavailable' });
  });
});
