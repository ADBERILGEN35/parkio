import * as Location from 'expo-location';
import { isValidParkingDestination } from './parkingLocationLinks';

/**
 * Device position for a manual parking start (#668). Mirrors web `acquireBrowserPosition`.
 *
 * The map reads the position once, at Balanced accuracy, when it mounts, so that position can be
 * far from where the car stopped. A parking start never uses it. It submits only a fix that is at
 * most PARKING_FIX_MAX_AGE_MS old and at most PARKING_FIX_MAX_ACCURACY_M accurate: the OS
 * last-known fix when it meets both bounds, otherwise a new high-accuracy fix. A timeout or a
 * permission error fails the start; it never falls back to an older position. Approximate
 * permission (iOS "Precise: Off", Android "Approximate") can never meet the accuracy bound, so it
 * is reported before any fix is taken: the user has to change it in Settings, not retry.
 */

/** A cached fix older than this is not submitted; a new fix is taken instead. */
export const PARKING_FIX_MAX_AGE_MS = 10_000;
/** A fix whose accuracy radius is larger than this, in metres, is not submitted. */
export const PARKING_FIX_MAX_ACCURACY_M = 100;
/** How long a new fix may take. Same bound as web Park Here. */
export const PARKING_FIX_TIMEOUT_MS = 15_000;

export type ParkingFixFailure = 'denied' | 'approximate' | 'timeout' | 'inaccurate' | 'unavailable';

/** A position too rough to save by itself: the driver can confirm or correct it on the map. */
export interface RoughParkingFix {
  latitude: number;
  longitude: number;
  accuracy: number;
}

export type ParkingFixResult =
  | { ok: true; latitude: number; longitude: number }
  | { ok: false; reason: 'denied'; canAskAgain: boolean }
  /** `rough` is null when the position says nothing about how wrong it can be. */
  | { ok: false; reason: 'inaccurate'; rough: RoughParkingFix | null }
  | { ok: false; reason: Exclude<ParkingFixFailure, 'denied' | 'inaccurate'> };

// Android LocationUnauthorizedException, iOS DeniedForegroundLocationPermission.
const PERMISSION_ERROR_CODES: ReadonlySet<string> = new Set([
  'ERR_LOCATION_UNAUTHORIZED',
  'ERR_DENIED_FOREGROUND_LOCATION_PERMISSION',
]);

const TIMED_OUT = Symbol('parking-fix-timeout');

function isPermissionError(error: unknown): boolean {
  const code = (error as { code?: unknown } | null)?.code;
  return typeof code === 'string' && PERMISSION_ERROR_CODES.has(code);
}

function isAccurateEnough(fix: Location.LocationObject): boolean {
  const accuracy = fix.coords?.accuracy;
  return (
    typeof accuracy === 'number' &&
    Number.isFinite(accuracy) &&
    accuracy >= 0 &&
    accuracy <= PARKING_FIX_MAX_ACCURACY_M
  );
}

function roughFix(fix: Location.LocationObject): RoughParkingFix | null {
  const { latitude, longitude, accuracy } = fix.coords;
  return isValidParkingDestination(latitude, longitude) &&
    typeof accuracy === 'number' &&
    accuracy > PARKING_FIX_MAX_ACCURACY_M
    ? { latitude, longitude, accuracy }
    : null;
}

/** True when a cached fix may be submitted without taking a new one. */
export function isFreshParkingFix(fix: Location.LocationObject, now: number): boolean {
  const age = now - fix.timestamp;
  return Number.isFinite(age) && age >= 0 && age <= PARKING_FIX_MAX_AGE_MS && isAccurateEnough(fix);
}

async function readFreshCachedFix(): Promise<Location.LocationObject | null> {
  try {
    const cached = await Location.getLastKnownPositionAsync({
      maxAge: PARKING_FIX_MAX_AGE_MS,
      requiredAccuracy: PARKING_FIX_MAX_ACCURACY_M,
    });
    // The native filter is checked again here: it accepts a negative (invalid) iOS accuracy.
    return cached && isFreshParkingFix(cached, Date.now()) ? cached : null;
  } catch (error) {
    if (isPermissionError(error)) {
      throw error;
    }
    // The cache is only a shortcut; a new fix is taken instead.
    return null;
  }
}

function withTimeout<T>(promise: Promise<T>, ms: number): Promise<T | typeof TIMED_OUT> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<typeof TIMED_OUT>((resolve) => {
    timer = setTimeout(() => resolve(TIMED_OUT), ms);
  });
  return Promise.race([promise, timeout]).finally(() => clearTimeout(timer));
}

async function hasApproximatePermission(): Promise<boolean> {
  try {
    const permission = await Location.getForegroundPermissionsAsync();
    return permission?.ios?.accuracy === 'reduced' || permission?.android?.accuracy === 'coarse';
  } catch {
    return false;
  }
}

async function readCanAskAgain(): Promise<boolean> {
  try {
    return (await Location.getForegroundPermissionsAsync()).canAskAgain;
  } catch {
    return false;
  }
}

async function readFix(): Promise<Location.LocationObject> {
  // A new fix is new by construction, so only a cached fix is checked against the device clock.
  return (
    (await readFreshCachedFix()) ??
    Location.getCurrentPositionAsync({ accuracy: Location.Accuracy.High })
  );
}

export async function acquireParkingPosition(): Promise<ParkingFixResult> {
  if (await hasApproximatePermission()) {
    return { ok: false, reason: 'approximate' };
  }
  try {
    const fix = await withTimeout(readFix(), PARKING_FIX_TIMEOUT_MS);
    if (fix === TIMED_OUT) {
      return { ok: false, reason: 'timeout' };
    }
    if (!isAccurateEnough(fix)) {
      return { ok: false, reason: 'inaccurate', rough: roughFix(fix) };
    }
    return { ok: true, latitude: fix.coords.latitude, longitude: fix.coords.longitude };
  } catch (error) {
    if (isPermissionError(error)) {
      return { ok: false, reason: 'denied', canAskAgain: await readCanAskAgain() };
    }
    return { ok: false, reason: 'unavailable' };
  }
}
