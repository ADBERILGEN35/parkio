import { useCallback, useRef, useState } from 'react';
import { onlineManager, useQueryClient } from '@tanstack/react-query';
import {
  CancellationError,
  NetworkError,
  TimeoutError,
  UnauthorizedError,
  ValidationError,
  createIdempotencyKey,
  isParkioApiError,
} from '@parkio/api-client';
import type { ParkingSessionResponse, StartParkingSessionRequest } from '@parkio/types';
import { parkingKeys } from '@/data/keys';
import { activeParkingSessionQueryOptions } from '@/data/query-options/parking';
import type { LocationState } from '@/features/map/hooks';
import { useOnlineStatus } from '@/hooks/useOnlineStatus';
import { parkingApi } from '@/services/api';
import { trackParkHereFailed, trackParkingSessionStarted } from '@/services/spaTelemetry';
import { useAuthStore } from '@/state/authStore';
import { acquireParkingPosition, type RoughParkingFix } from './acquireParkingPosition';

/** Stable domain conflict when the user already has an ACTIVE session. */
export const ACTIVE_PARKING_SESSION_EXISTS = 'ACTIVE_PARKING_SESSION_EXISTS';

/**
 * MSHARE-09: an unclear attempt is resent as it was (same key, same place) only for this long.
 * After that the user may have driven on: a retry first checks for the session the attempt may have
 * started, and without one takes a new fix under a new key.
 */
export const UNCLEAR_ATTEMPT_RESEND_MS = 2 * 60_000;

export type StartParkingPhase =
  | 'idle'
  | 'requestingPermission'
  | 'acquiringLocation'
  | 'submitting'
  | 'reconciling'
  | 'permissionDeniedAsk'
  | 'permissionDeniedSettings'
  | 'preciseLocationOff'
  | 'locationFailed'
  | 'locationTimeout'
  | 'locationInaccurate'
  | 'offline'
  | 'ambiguous'
  | 'reconcileFailed'
  | 'rejected';

export interface StartParkingSessionControls {
  phase: StartParkingPhase;
  /** True while a start or reconcile is in flight (blocks double-submit). */
  busy: boolean;
  /** Bounded in-memory key for the current submitted attempt (null until submit). */
  attemptKey: string | null;
  /** `locationInaccurate`: the position that was too rough, and when it was read. */
  roughPlace: (RoughParkingFix & { readAt: number }) | null;
  start: () => Promise<void>;
  retry: () => Promise<void>;
  reset: () => void;
}

function isValidCoordinate(latitude: number, longitude: number): boolean {
  return (
    Number.isFinite(latitude) &&
    Number.isFinite(longitude) &&
    latitude >= -90 &&
    latitude <= 90 &&
    longitude >= -180 &&
    longitude <= 180
  );
}

function isAmbiguousTransport(error: unknown): boolean {
  return error instanceof NetworkError || error instanceof TimeoutError;
}

function isActiveConflict(error: unknown): boolean {
  return isParkioApiError(error) && error.code === ACTIVE_PARKING_SESSION_EXISTS;
}

function isConclusivePreCommitRejection(error: unknown): boolean {
  return (
    error instanceof ValidationError ||
    error instanceof UnauthorizedError ||
    (isParkioApiError(error) && error.status >= 400 && error.status < 500 && !isActiveConflict(error))
  );
}

/**
 * Manual ParkingSession start (S1-P0-03).
 * One caller-owned idempotency key per submitted attempt; reused on ambiguous transport.
 * ACTIVE_PARKING_SESSION_EXISTS reconciles via active-session refetch.
 * Each attempt takes a fresh, accurate fix (#668); a retry under the same key resends that
 * attempt's body unchanged, because the server rejects a reused key with a different body.
 */
export function useStartParkingSession(location: LocationState): StartParkingSessionControls {
  const queryClient = useQueryClient();
  const online = useOnlineStatus();
  const userId = useAuthStore((s) => s.user?.id ?? null);
  const sessionEpoch = useAuthStore((s) => s.sessionEpoch);

  const [phase, setPhase] = useState<StartParkingPhase>('idle');
  const [attemptKey, setAttemptKey] = useState<string | null>(null);
  const [roughPlace, setRoughPlace] = useState<StartParkingSessionControls['roughPlace']>(null);
  const [boundIdentity, setBoundIdentity] = useState(`${userId ?? 'anon'}:${sessionEpoch}`);

  const keyRef = useRef<string | null>(null);
  const submittedRef = useRef<{
    key: string;
    body: StartParkingSessionRequest;
    identity: string;
    submittedAt: number;
  } | null>(null);
  const recheckPermissionRef = useRef(false);
  const inFlightRef = useRef(false);

  const identityKey = `${userId ?? 'anon'}:${sessionEpoch}`;
  if (boundIdentity !== identityKey) {
    // Auth identity changed — drop visible attempt state for the next user.
    setBoundIdentity(identityKey);
    setAttemptKey(null);
    setPhase('idle');
  }

  const clearAttempt = useCallback(() => {
    keyRef.current = null;
    submittedRef.current = null;
    setAttemptKey(null);
    setPhase('idle');
    inFlightRef.current = false;
  }, []);

  // A permission granted later (in Settings, read again when the app is back) ends the refusal
  // the control shows; it would otherwise keep offering Settings until the app restarts.
  // A key of a refused attempt is dropped by the next start; a later start asks the system again,
  // which answers at once for a granted permission.
  const [seenStatus, setSeenStatus] = useState(location.status);
  if (seenStatus !== location.status) {
    setSeenStatus(location.status);
    if (
      location.status === 'granted' &&
      (phase === 'permissionDeniedAsk' || phase === 'permissionDeniedSettings')
    ) {
      setAttemptKey(null);
      setPhase('idle');
    }
  }

  const stillSameUser = useCallback((startedUserId: string | null, startedEpoch: number) => {
    const state = useAuthStore.getState();
    return (state.user?.id ?? null) === startedUserId && state.sessionEpoch === startedEpoch;
  }, []);

  const applyActiveSession = useCallback(
    (session: ParkingSessionResponse) => {
      queryClient.setQueryData(parkingKeys.activeSession(), session);
    },
    [queryClient],
  );

  const reconcileActive = useCallback(async (): Promise<ParkingSessionResponse | null> => {
    // A paused check would hold the control in "checking" for as long as the phone is offline.
    const session = await queryClient.fetchQuery({
      ...activeParkingSessionQueryOptions(),
      networkMode: 'always',
    });
    if (session) {
      applyActiveSession(session);
    } else {
      queryClient.setQueryData(parkingKeys.activeSession(), null);
    }
    return session;
  }, [applyActiveSession, queryClient]);

  const syncAttemptBoundary = useCallback(() => {
    const state = useAuthStore.getState();
    const nextIdentity = `${state.user?.id ?? 'anon'}:${state.sessionEpoch}`;
    if (nextIdentity !== boundIdentity) {
      keyRef.current = null;
      submittedRef.current = null;
      inFlightRef.current = false;
    }
  }, [boundIdentity]);

  const runStart = useCallback(async () => {
    syncAttemptBoundary();
    if (inFlightRef.current) {
      return;
    }

    const startedUserId = userId;
    const startedEpoch = sessionEpoch;
    inFlightRef.current = true;

    try {
      if (!online) {
        setPhase('offline');
        return;
      }

      if (location.status !== 'granted' || recheckPermissionRef.current) {
        if (location.status === 'denied' && !location.canAskAgain) {
          setPhase('permissionDeniedSettings');
          return;
        }
        setPhase('requestingPermission');
        const granted = await location.requestPermission();
        if (!stillSameUser(startedUserId, startedEpoch)) {
          return;
        }
        if (!granted) {
          setPhase(location.getCanAskAgain() ? 'permissionDeniedAsk' : 'permissionDeniedSettings');
          return;
        }
        recheckPermissionRef.current = false;
      }

      const attemptIdentity = `${startedUserId ?? 'anon'}:${startedEpoch}`;
      if (submittedRef.current && submittedRef.current.identity !== attemptIdentity) {
        // Another identity's attempt: never resend its key or its coordinates.
        keyRef.current = null;
        submittedRef.current = null;
      }
      const submitted = submittedRef.current;
      let body: StartParkingSessionRequest;
      if (submitted && submitted.key === keyRef.current) {
        body = submitted.body;
      } else {
        setPhase('acquiringLocation');
        const fix = await acquireParkingPosition();
        if (!stillSameUser(startedUserId, startedEpoch)) {
          return;
        }
        if (!fix.ok) {
          if (fix.reason === 'denied') {
            recheckPermissionRef.current = true;
            setPhase(fix.canAskAgain ? 'permissionDeniedAsk' : 'permissionDeniedSettings');
          } else if (fix.reason === 'approximate') {
            setPhase('preciseLocationOff');
          } else if (fix.reason === 'timeout') {
            setPhase('locationTimeout');
          } else if (fix.reason === 'inaccurate') {
            setRoughPlace(fix.rough && { ...fix.rough, readAt: Date.now() });
            setPhase('locationInaccurate');
          } else {
            setPhase('locationFailed');
          }
          return;
        }
        if (!isValidCoordinate(fix.latitude, fix.longitude)) {
          setPhase('locationFailed');
          return;
        }
        // The fix can take up to 15 s; `online` was read before it.
        if (!onlineManager.isOnline()) {
          setPhase('offline');
          return;
        }
        body = { latitude: fix.latitude, longitude: fix.longitude };
      }

      const idempotencyKey = (keyRef.current ??= createIdempotencyKey());
      // A resend keeps the first send's time, so the bound counts from when the place was read.
      const submittedAt =
        submitted && submitted.key === idempotencyKey ? submitted.submittedAt : Date.now();
      submittedRef.current = { key: idempotencyKey, body, identity: attemptIdentity, submittedAt };
      setAttemptKey(idempotencyKey);

      setPhase('submitting');
      try {
        const session = await parkingApi.startParkingSession(body, idempotencyKey);
        if (!stillSameUser(startedUserId, startedEpoch)) {
          return;
        }
        applyActiveSession(session);
        trackParkingSessionStarted('map_location');
        keyRef.current = null;
        submittedRef.current = null;
        setAttemptKey(null);
        setPhase('idle');
      } catch (error) {
        if (!stillSameUser(startedUserId, startedEpoch)) {
          return;
        }

        if (error instanceof CancellationError) {
          setPhase('ambiguous');
          return;
        }

        if (isActiveConflict(error)) {
          trackParkHereFailed('conflict', 'map_location');
          setPhase('reconciling');
          try {
            const existing = await reconcileActive();
            if (!stillSameUser(startedUserId, startedEpoch)) {
              return;
            }
            if (existing) {
              keyRef.current = null;
              submittedRef.current = null;
              setAttemptKey(null);
              setPhase('idle');
              return;
            }
            setPhase('reconcileFailed');
          } catch {
            if (!stillSameUser(startedUserId, startedEpoch)) {
              return;
            }
            setPhase('reconcileFailed');
          }
          return;
        }

        if (isAmbiguousTransport(error)) {
          setPhase('reconciling');
          try {
            const existing = await reconcileActive();
            if (!stillSameUser(startedUserId, startedEpoch)) {
              return;
            }
            if (existing) {
              keyRef.current = null;
              submittedRef.current = null;
              setAttemptKey(null);
              setPhase('idle');
              return;
            }
          } catch {
            // Fall through to ambiguous retry.
          }
          if (!stillSameUser(startedUserId, startedEpoch)) {
            return;
          }
          setPhase('ambiguous');
          return;
        }

        if (isConclusivePreCommitRejection(error)) {
          keyRef.current = null;
          submittedRef.current = null;
          setAttemptKey(null);
          setPhase('rejected');
          return;
        }

        setPhase('ambiguous');
      }
    } finally {
      if (stillSameUser(startedUserId, startedEpoch)) {
        inFlightRef.current = false;
      }
    }
  }, [
    applyActiveSession,
    location,
    online,
    reconcileActive,
    sessionEpoch,
    stillSameUser,
    syncAttemptBoundary,
    userId,
  ]);

  const clearKeyIfNotSubmitted = useCallback(() => {
    keyRef.current = null;
    submittedRef.current = null;
    setAttemptKey(null);
  }, []);

  const start = useCallback(async () => {
    syncAttemptBoundary();
    if (
      phase === 'permissionDeniedAsk' ||
      phase === 'permissionDeniedSettings' ||
      phase === 'preciseLocationOff' ||
      phase === 'locationFailed' ||
      phase === 'locationTimeout' ||
      phase === 'locationInaccurate' ||
      phase === 'offline' ||
      phase === 'rejected'
    ) {
      clearKeyIfNotSubmitted();
    }
    await runStart();
  }, [clearKeyIfNotSubmitted, phase, runStart, syncAttemptBoundary]);

  const retry = useCallback(async () => {
    syncAttemptBoundary();
    if (phase === 'ambiguous' || phase === 'reconcileFailed') {
      const submitted = submittedRef.current;
      if (submitted && Date.now() - submitted.submittedAt > UNCLEAR_ATTEMPT_RESEND_MS) {
        if (inFlightRef.current) return;
        const startedUserId = userId;
        const startedEpoch = sessionEpoch;
        inFlightRef.current = true;
        setPhase('reconciling');
        let existing: ParkingSessionResponse | null;
        try {
          existing = await reconcileActive();
        } catch {
          if (stillSameUser(startedUserId, startedEpoch)) {
            inFlightRef.current = false;
            setPhase('reconcileFailed');
          }
          return;
        }
        if (!stillSameUser(startedUserId, startedEpoch)) return;
        inFlightRef.current = false;
        clearKeyIfNotSubmitted();
        if (existing) {
          // The old attempt did start the session.
          setPhase('idle');
          return;
        }
        // Nothing was started: this is a new attempt at the place the phone is now.
        await runStart();
        return;
      }
      await runStart();
      return;
    }
    clearKeyIfNotSubmitted();
    await runStart();
  }, [
    clearKeyIfNotSubmitted,
    phase,
    reconcileActive,
    runStart,
    sessionEpoch,
    stillSameUser,
    syncAttemptBoundary,
    userId,
  ]);

  const reset = useCallback(() => {
    syncAttemptBoundary();
    clearAttempt();
  }, [clearAttempt, syncAttemptBoundary]);

  const busy =
    phase === 'requestingPermission' ||
    phase === 'acquiringLocation' ||
    phase === 'submitting' ||
    phase === 'reconciling';

  return {
    phase,
    busy,
    attemptKey,
    // Not after a change of phase: another person may be signed in, or the driver has moved on.
    roughPlace: phase === 'locationInaccurate' ? roughPlace : null,
    start,
    retry,
    reset,
  };
}