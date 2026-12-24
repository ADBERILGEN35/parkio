import { useCallback, useRef, useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import {
  CancellationError,
  NetworkError,
  TimeoutError,
  UnauthorizedError,
  ValidationError,
  createIdempotencyKey,
  isParkioApiError,
} from '@parkio/api-client';
import type { ParkedCarTargetRef, ParkingSessionResponse, SpaParkHereOriginSurface } from '@parkio/types';
import { isUsableParkedCarCoordinate } from '@parkio/validation';
import { parkingKeys } from '@/data/keys';
import { activeParkingSessionQueryOptions } from '@/data/query-options/parking';
import { useOnlineStatus } from '@/hooks/useOnlineStatus';
import { parkingApi } from '@/services/api';
import { recordOutcomeForSelectedCandidate } from '@/services/rankingEvaluationCorrelation';
import { serverNowMs } from '@/services/serverClock';
import {
  trackParkHereFailed,
  trackParkingSessionStarted,
  trackRecentParkingRecordFailed,
} from '@/services/spaTelemetry';
import { useAuthStore } from '@/state/authStore';
import { nameParkedCarPlace } from './parkedCarCopy';
import {
  recentParkingAttemptKey,
  recordRecentParkingAfterPark,
} from './recordRecentParkingAfterPark';
import { UNCLEAR_ATTEMPT_RESEND_MS } from './useStartParkingSession';

export const ACTIVE_PARKING_SESSION_EXISTS = 'ACTIVE_PARKING_SESSION_EXISTS';

export type ParkHereAtTargetPhase = 'idle' | 'starting' | 'success' | 'conflict' | 'error';

export type ParkHereAtTargetOutcome =
  | { status: 'success'; session: ParkingSessionResponse }
  | { status: 'conflict' }
  | { status: 'error' }
  /** Nothing to say: another start is running, or the account has changed since this one. */
  | { status: 'busy' }
  | { status: 'offline' };

export interface ParkHereAtTargetInput {
  latitude: number;
  longitude: number;
  target?: ParkedCarTargetRef | null;
  /** What the driver called the place, without a target. Kept on this phone only, never sent. */
  placeName?: string | null;
  originSurface?: SpaParkHereOriginSurface;
}

/** Same place as the attempt: the server keeps the coordinates it was sent. */
function samePlace(session: ParkingSessionResponse, input: ParkHereAtTargetInput): boolean {
  return (
    Math.abs(session.latitude - input.latitude) < 1e-6 &&
    Math.abs(session.longitude - input.longitude) < 1e-6
  );
}

/**
 * Whether the attempt, or one just before it whose answer was lost, started this session. The user
 * can also tap at a place where a session of theirs has long been running: that is no new start.
 */
function startedJustNow(session: ParkingSessionResponse): boolean {
  const startedAt = Date.parse(session.startedAt);
  return (serverNowMs() ?? Date.now()) - startedAt <= UNCLEAR_ATTEMPT_RESEND_MS;
}

/**
 * Explicit Park Here at known coordinates (municipal / recommendation).
 *
 * MSHARE-10: when the answer is lost (network, timeout) the server may have started the session.
 * The hook then reads the active session: one at these coordinates is this start. Otherwise the
 * attempt keeps its key, so tapping again at the same place cannot start a second session.
 */
export function useParkHereAtTarget() {
  const queryClient = useQueryClient();
  const online = useOnlineStatus();
  const userId = useAuthStore((s) => s.user?.id ?? null);
  const sessionEpoch = useAuthStore((s) => s.sessionEpoch);
  const [phase, setPhase] = useState<ParkHereAtTargetPhase>('idle');
  const inFlightRef = useRef(false);
  const recentAttemptsRef = useRef(new Set<string>());
  const unclearAttemptRef = useRef<{
    key: string;
    latitude: number;
    longitude: number;
    identity: string;
  } | null>(null);

  const reset = useCallback(() => {
    setPhase('idle');
    inFlightRef.current = false;
  }, []);

  const start = useCallback(
    async (input: ParkHereAtTargetInput): Promise<ParkHereAtTargetOutcome> => {
      if (inFlightRef.current) return { status: 'busy' };
      if (!online) {
        setPhase('error');
        trackParkHereFailed('offline', input.originSurface ?? 'unknown');
        return { status: 'offline' };
      }
      if (!isUsableParkedCarCoordinate(input.latitude, input.longitude)) {
        setPhase('error');
        trackParkHereFailed('error', input.originSurface ?? 'unknown');
        return { status: 'error' };
      }

      const startedUserId = userId;
      const startedEpoch = sessionEpoch;
      const originSurface = input.originSurface ?? 'unknown';
      const identity = `${startedUserId ?? 'anon'}:${startedEpoch}`;
      inFlightRef.current = true;
      setPhase('starting');

      const sameUser = () => {
        const state = useAuthStore.getState();
        return (state.user?.id ?? null) === startedUserId && state.sessionEpoch === startedEpoch;
      };

      const running = (session: ParkingSessionResponse): ParkHereAtTargetOutcome => {
        unclearAttemptRef.current = null;
        nameParkedCarPlace(session.id, input.target?.displayLabel ?? input.placeName);
        queryClient.setQueryData(parkingKeys.activeSession(), session);
        setPhase('success');
        return { status: 'success', session };
      };

      const started = (session: ParkingSessionResponse): ParkHereAtTargetOutcome => {
        trackParkingSessionStarted(originSurface, input.target?.kind ?? null);
        if (originSurface === 'recommendation') {
          recordOutcomeForSelectedCandidate('PARKING_SESSION_STARTED', 'MOBILE_V2');
        }

        if (input.target) {
          const key = recentParkingAttemptKey(session, input.target);
          if (!recentAttemptsRef.current.has(key)) {
            recentAttemptsRef.current.add(key);
            void recordRecentParkingAfterPark(queryClient, input.target).then((result) => {
              if (result === 'failed') {
                recentAttemptsRef.current.delete(key);
                trackRecentParkingRecordFailed();
              }
            });
          }
        }

        return running(session);
      };

      // A retry at the place of an unclear attempt resends its key; anything else is a new attempt.
      const unclear = unclearAttemptRef.current;
      const idempotencyKey =
        unclear &&
        unclear.identity === identity &&
        unclear.latitude === input.latitude &&
        unclear.longitude === input.longitude
          ? unclear.key
          : createIdempotencyKey();

      try {
        const session = await parkingApi.startParkingSession(
          { latitude: input.latitude, longitude: input.longitude },
          idempotencyKey,
        );
        if (!sameUser()) {
          return { status: 'busy' };
        }
        return started(session);
      } catch (error) {
        if (!sameUser()) {
          return { status: 'busy' };
        }

        if (
          error instanceof NetworkError ||
          error instanceof TimeoutError ||
          error instanceof CancellationError
        ) {
          unclearAttemptRef.current = {
            key: idempotencyKey,
            latitude: input.latitude,
            longitude: input.longitude,
            identity,
          };
          let existing: ParkingSessionResponse | null = null;
          try {
            existing = await queryClient.fetchQuery({
              ...activeParkingSessionQueryOptions(),
              networkMode: 'always',
            });
          } catch {
            // Still unclear: the kept key makes the next tap safe.
          }
          if (!sameUser()) {
            return { status: 'busy' };
          }
          if (existing && samePlace(existing, input)) {
            return startedJustNow(existing) ? started(existing) : running(existing);
          }
          if (existing) {
            // A session elsewhere was already running: the server would refuse this start.
            unclearAttemptRef.current = null;
            queryClient.setQueryData(parkingKeys.activeSession(), existing);
            trackParkHereFailed('conflict', originSurface);
            setPhase('conflict');
            return { status: 'conflict' };
          }
          trackParkHereFailed('error', originSurface);
          setPhase('error');
          return { status: 'error' };
        }

        unclearAttemptRef.current = null;
        if (isParkioApiError(error) && error.code === ACTIVE_PARKING_SESSION_EXISTS) {
          let existing: ParkingSessionResponse | null = null;
          try {
            existing = await queryClient.fetchQuery(activeParkingSessionQueryOptions());
          } catch {
            // ignore
          }
          if (!sameUser()) {
            return { status: 'busy' };
          }
          // The running session is at this very place: an earlier start whose answer was lost
          // (another surface, or this one remounted) started it. It is the user's, not a conflict.
          if (existing && samePlace(existing, input)) {
            return startedJustNow(existing) ? started(existing) : running(existing);
          }
          if (existing) {
            queryClient.setQueryData(parkingKeys.activeSession(), existing);
          }
          trackParkHereFailed('conflict', originSurface);
          setPhase('conflict');
          return { status: 'conflict' };
        }

        if (
          error instanceof ValidationError ||
          error instanceof UnauthorizedError ||
          isParkioApiError(error)
        ) {
          trackParkHereFailed('error', originSurface);
          setPhase('error');
          return { status: 'error' };
        }

        trackParkHereFailed('error', originSurface);
        setPhase('error');
        return { status: 'error' };
      } finally {
        inFlightRef.current = false;
      }
    },
    [online, queryClient, sessionEpoch, userId],
  );

  return {
    phase,
    busy: phase === 'starting',
    start,
    reset,
  };
}
