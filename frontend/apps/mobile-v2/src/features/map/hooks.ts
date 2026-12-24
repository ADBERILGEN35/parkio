import { useQuery } from '@tanstack/react-query';
import { useCallback, useEffect, useRef, useState } from 'react';
import { AppState } from 'react-native';
import * as Location from 'expo-location';
import { DEFAULT_NEARBY_RADIUS_M, haversineMeters, type LatLng } from '@parkio/geo';
import type { GeocodeResult } from '@parkio/types';
import { appConfig } from '@/config/env';
import { accessPolicyQueryOptions } from '@/data/query-options/gamification';
import { placeSearchQueryOptions } from '@/data/query-options/geocoding';
import {
  nearbyMunicipalFacilitiesQueryOptions,
  nearbySpotsQueryOptions,
} from '@/data/query-options/parking';
import { readJson, writeJson } from '@/services/jsonStore';
import { RECENT_SEARCHES_KEY } from './recentSearchesStorage';
import { useDebouncedPlaceQuery } from '@/features/places/useDebouncedPlaceQuery';
import { placeSearchStaleTime } from '@/features/places/placeSearchStaleTime';

export type LocationError = 'denied' | 'unavailable';

/** Foreground location permission + one-shot position. */
export interface LocationState {
  status: 'unknown' | 'granted' | 'denied';
  /** False only after the OS reports permission cannot be requested again. */
  canAskAgain: boolean;
  /** Sync read after await request() — React state may still be stale. */
  getCanAskAgain: () => boolean;
  position: LatLng | null;
  accuracy: number | null;
  /** Sync read after await request()/refresh(): the accuracy of the fix they returned. */
  getAccuracy: () => number | null;
  /** Device time of the fix behind {@link position}; a failed background re-read keeps an older one. */
  fixedAt?: number | null;
  /**
   * Why the last attempt gave no position (#683): `denied` when permission was refused,
   * `unavailable` when it was granted but no fix came. Null after a fix. Always set by
   * {@link useLocation}; optional so hand-built states in tests stay valid.
   */
  error?: LocationError | null;
  /**
   * The user allowed only an approximate location (Android "Approximate", iOS "Precise" off),
   * or the fix is too coarse to search a street-level radius around it.
   */
  approximate?: boolean;
  /**
   * Asks for the permission alone and says whether it is granted; the position then follows in the
   * background. For a caller that takes its own fix (the parking start): "allowed" and "no position
   * yet" are different answers, which the null of {@link request} cannot tell apart.
   */
  requestPermission: () => Promise<boolean>;
  request: () => Promise<LatLng | null>;
  refresh: () => Promise<LatLng | null>;
  /** Read the permission again and, when granted, a recent enough position. */
  recheck?: () => void;
}

export interface UseLocationOptions {
  /**
   * Read the permission and the position again when the app comes back to the foreground
   * (and on {@link LocationState.recheck}). Such a background re-read keeps the current position
   * for moves under {@link LOCATION_MOVE_THRESHOLD_M}, so screens do not redo work for GPS jitter.
   * Explicit `request()` and `refresh()` calls always take the new fix.
   */
  refreshOnResume?: boolean;
  /**
   * Stop waiting for the first fix on mount, and for background re-reads, after this long: the
   * position is reported `unavailable` instead of staying unknown without an end. A fix that
   * arrives later is still used. Explicit `request()` and `refresh()` calls wait for their fix.
   */
  fixTimeoutMs?: number;
}

/** Fixes coarser than this are treated as approximate. */
export const APPROXIMATE_ACCURACY_M = 500;
export const LOCATION_MOVE_THRESHOLD_M = 30;
const RECHECK_MIN_INTERVAL_MS = 15_000;

function isApproximatePermission(permission: Location.LocationPermissionResponse): boolean {
  return permission.android?.accuracy === 'coarse' || permission.ios?.accuracy === 'reduced';
}

export function useLocation({ refreshOnResume = false, fixTimeoutMs }: UseLocationOptions = {}): LocationState {
  const [status, setStatus] = useState<LocationState['status']>('unknown');
  const [canAskAgain, setCanAskAgain] = useState(true);
  const canAskAgainRef = useRef(true);
  const [position, setPosition] = useState<LatLng | null>(null);
  const positionRef = useRef<LatLng | null>(null);
  const [accuracy, setAccuracy] = useState<number | null>(null);
  const accuracyRef = useRef<number | null>(null);
  const [fixedAt, setFixedAt] = useState<number | null>(null);
  const [error, setError] = useState<LocationError | null>(null);
  const [coarsePermission, setCoarsePermission] = useState(false);
  const lastReadAtRef = useRef(0);
  // Reads are numbered; the state holds the number of the read (or clear) it came from. A slow
  // read that ends after a newer fix or after a revoke must not put back an older position.
  const readCountRef = useRef(0);
  const stateReadRef = useRef(0);

  /** `keepIfClose`: a background re-read keeps the current position for a small move. */
  const applyFix = useCallback((
    location: Location.LocationObject,
    keepIfClose: boolean,
    read: number,
  ): LatLng | null => {
    if (read < stateReadRef.current) {
      return positionRef.current;
    }
    stateReadRef.current = read;
    const next = { lat: location.coords.latitude, lng: location.coords.longitude };
    const previous = positionRef.current;
    setError(null);
    accuracyRef.current = location.coords.accuracy ?? null;
    setAccuracy(accuracyRef.current);
    setFixedAt(Date.now());
    if (keepIfClose && previous && haversineMeters(previous, next) < LOCATION_MOVE_THRESHOLD_M) {
      return previous;
    }
    positionRef.current = next;
    setPosition(next);
    return next;
  }, []);

  /**
   * `quiet`: a background re-read; its failure keeps an earlier position without an error.
   * `bounded`: stop waiting after `fixTimeoutMs` (mount and background reads only).
   */
  const readPosition = useCallback(async (
    { quiet = false, bounded = false }: { quiet?: boolean; bounded?: boolean } = {},
  ): Promise<LatLng | null> => {
    lastReadAtRef.current = Date.now();
    readCountRef.current += 1;
    const read = readCountRef.current;
    const fix = Location.getCurrentPositionAsync({
      accuracy: Location.Accuracy.Balanced,
      // Repeated by the clock: with location switched off, the dialog would come back every time.
      mayShowUserSettingsDialog: !quiet,
    });
    const apply = (location: Location.LocationObject) => applyFix(location, quiet, read);
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      const location =
        fixTimeoutMs === undefined || !bounded
          ? await fix
          : await Promise.race([
              fix,
              new Promise<null>((resolve) => {
                timer = setTimeout(() => resolve(null), fixTimeoutMs);
              }),
            ]);
      if (location) {
        return apply(location);
      }
      fix.then(apply).catch(() => undefined);
    } catch {
      // No fix: reported below.
    } finally {
      if (timer) clearTimeout(timer);
    }
    if (read >= stateReadRef.current && (!quiet || positionRef.current === null)) {
      setError('unavailable');
    }
    return null;
  }, [applyFix, fixTimeoutMs]);

  const readPermission = useCallback(
    async (initial: boolean) => {
      const current = await Location.getForegroundPermissionsAsync();
      canAskAgainRef.current = current.canAskAgain;
      setCanAskAgain(current.canAskAgain);
      setCoarsePermission(current.granted && isApproximatePermission(current));
      if (current.granted) {
        setStatus('granted');
        if (initial) {
          void readPosition({ bounded: true });
        } else if (Date.now() - lastReadAtRef.current >= RECHECK_MIN_INTERVAL_MS) {
          void readPosition({ quiet: true, bounded: true });
        }
      } else if (initial) {
        setStatus(current.canAskAgain ? 'unknown' : 'denied');
      } else {
        // Revoked in Settings, or an "Allow once" grant expired: the last fix is no longer the
        // user's position to show. Reads started before this cannot bring it back.
        readCountRef.current += 1;
        stateReadRef.current = readCountRef.current;
        // A grant given back soon after must read a new position, not wait out the throttle.
        lastReadAtRef.current = 0;
        positionRef.current = null;
        setPosition(null);
        accuracyRef.current = null;
        setAccuracy(null);
        setFixedAt(null);
        // A refusal already shown stays `denied`.
        setStatus((previous) =>
          !current.canAskAgain ? 'denied' : previous === 'granted' ? 'unknown' : previous,
        );
      }
    },
    [readPosition],
  );

  useEffect(() => {
    // Deferred like the AppState listener below: the read settles after this effect.
    void Promise.resolve().then(() => readPermission(true));
  }, [readPermission]);

  const recheck = useCallback(() => {
    if (refreshOnResume) void readPermission(false);
  }, [readPermission, refreshOnResume]);

  useEffect(() => {
    if (!refreshOnResume) return undefined;
    const subscription = AppState.addEventListener('change', (state) => {
      if (state === 'active') void readPermission(false);
    });
    return () => subscription.remove();
  }, [readPermission, refreshOnResume]);

  const askPermission = useCallback(async (): Promise<boolean> => {
    const result = await Location.requestForegroundPermissionsAsync();
    canAskAgainRef.current = result.canAskAgain;
    setCanAskAgain(result.canAskAgain);
    if (result.granted) {
      setCoarsePermission(isApproximatePermission(result));
      setStatus('granted');
      return true;
    }
    setStatus('denied');
    setError('denied');
    return false;
  }, []);

  const requestPermission = useCallback(async (): Promise<boolean> => {
    const granted = await askPermission();
    // Quiet: the caller's own fix may ask to switch location on, and one dialog is enough.
    if (granted) void readPosition({ quiet: true, bounded: true });
    return granted;
  }, [askPermission, readPosition]);

  const request = useCallback(
    async (): Promise<LatLng | null> => ((await askPermission()) ? readPosition() : null),
    [askPermission, readPosition],
  );

  const refresh = useCallback(() => readPosition(), [readPosition]);

  return {
    status,
    canAskAgain,
    getCanAskAgain: () => canAskAgainRef.current,
    position,
    accuracy,
    getAccuracy: () => accuracyRef.current,
    fixedAt,
    error,
    approximate:
      position !== null &&
      (coarsePermission || (accuracy !== null && accuracy > APPROXIMATE_ACCURACY_M)),
    requestPermission,
    request,
    refresh,
    recheck,
  };
}

/** Level-driven access policy (radius, result limit, daily views). */
export function useAccessPolicy() {
  return useQuery(accessPolicyQueryOptions());
}

/**
 * `active: false` while the screen that shows the results is not on screen (another tab or a
 * pushed screen): no requests and no polling then, and a stale answer is fetched again on return.
 */
export interface NearbyQueryActivity {
  active?: boolean;
}

/**
 * Nearby spots around a search center. Spots die in minutes — poll every 30s
 * while the screen is focused, and drop non-discoverable statuses client-side.
 */
export function useNearbySpots(
  center: LatLng | null,
  radius: number | undefined,
  limit: number | undefined,
  { active = true }: NearbyQueryActivity = {},
) {
  return useQuery({
    ...nearbySpotsQueryOptions({
      lat: center?.lat ?? 0,
      lng: center?.lng ?? 0,
      ...(radius !== undefined ? { radius } : {}),
      ...(limit !== undefined ? { limit } : {}),
    }),
    enabled: center !== null && active,
    refetchInterval: active ? 30_000 : false,
  });
}

/**
 * Nearby municipal facilities for the map layer (MOBILE-MUNI-V2-02 / V2-04).
 * Radius is caller-owned (municipal filter store) and independent of community nearby radius.
 * Flag-off / missing center / layer-off (null center) → query disabled (no request).
 */
export function useNearbyMunicipalFacilities(
  center: LatLng | null,
  radiusMeters: number | undefined,
  limit: number | undefined,
  { active = true }: NearbyQueryActivity = {},
) {
  const resolvedRadius = radiusMeters ?? DEFAULT_NEARBY_RADIUS_M;
  return useQuery({
    ...nearbyMunicipalFacilitiesQueryOptions({
      lat: center?.lat ?? 0,
      lng: center?.lng ?? 0,
      radiusMeters: resolvedRadius,
      ...(limit !== undefined ? { limit } : {}),
    }),
    // Foundation queryOptions already gates on the feature flag; center is map-owned.
    enabled: appConfig.features.municipalDiscovery && center !== null && active,
    refetchInterval: appConfig.features.municipalDiscovery && active ? 30_000 : false,
  });
}

/** Debounced forward-geocoding typeahead (≥3 chars per backend contract). */
export function usePlaceSearch(query: string, near?: LatLng | null) {
  const search = useDebouncedPlaceQuery(query, near, 300);
  return useQuery({
    ...placeSearchQueryOptions(search.text, search.near),
    retry: false,
    staleTime: placeSearchStaleTime,
  });
}

/** Recent place searches, persisted (max 6). */
export function useRecentSearches() {
  const [recent, setRecent] = useState<GeocodeResult[]>([]);
  const loaded = useRef(false);

  useEffect(() => {
    void readJson<GeocodeResult[]>(RECENT_SEARCHES_KEY).then((stored) => {
      loaded.current = true;
      if (Array.isArray(stored)) {
        setRecent(stored);
      }
    });
  }, []);

  const push = useCallback((result: GeocodeResult) => {
    setRecent((current) => {
      const next = [result, ...current.filter((item) => item.id !== result.id)].slice(0, 6);
      void writeJson(RECENT_SEARCHES_KEY, next);
      return next;
    });
  }, []);

  return { recent, push };
}