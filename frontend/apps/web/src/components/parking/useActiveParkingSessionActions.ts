import { UnauthorizedError, isParkioApiError } from '@parkio/api-client';
import type { ParkingSessionResponse } from '@parkio/types';
import { useQueryClient } from '@tanstack/react-query';
import { useCallback, useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useParkioSdk } from '@/app/AppRuntimeContext';
import { isUsableParkedCoordinate } from '@/components/map/parkedCarCoords';
import { useSignedInAccount } from '@/data/hooks/useAccountMutation';
import {
  useCancelParkingSessionMutation,
  useCompleteParkingSessionMutation,
  useConfirmActiveParkingSessionMutation,
} from '@/data/hooks/useParkingSessionMutations';
import { forgetClaimIntent } from '@/data/mutation-options/parking';
import { rememberGivenBack } from '@/data/parking/givenBackSpot';
import { claimUndoTime } from '@/data/parking/claimUndo';
import { forgetPlaceJustLeft, rememberPlaceJustLeft } from '@/data/parking/placeJustLeft';
import {
  readEndedParkingSession,
  refetchActiveParkingSession,
  refreshClaimedSpot,
  setActiveParkingSession,
} from '@/data/parking/sessionCache';
import {
  isAmbiguousParkingTransport,
  isStaleParkingSessionConflict,
} from '@/data/parking/sessionErrors';
import { describeLocalizedApiError } from '@/i18n/map-api-error';
import { useParkingSessionLifecycleConfigQuery } from '@/data/hooks/useParkingSessionQueries';
import { needsActiveConfirmation } from '@/lib/parkingSessionStale';
import { showError, showErrorWithCopyableText, showInfo, showSuccess } from '@/lib/toast';
import { focusWhenReady } from '@/pages/profile/focusWhenReady';
import { trackParkingSessionEnded, trackReturnToCarStarted } from '@/services/spaTelemetry';
import { openParkingLocationInMaps } from './openParkingMaps';
import { shareParkingLocation } from './shareParkingLocation';
import { useNowTicker } from './useNowTicker';

/**
 * Local Active-card action phase. Mutation pending is also reflected here so the
 * UI can disable terminal controls without scattered booleans.
 */
export type ActiveParkingActionPhase =
  | 'idle'
  | 'confirming-complete'
  | 'confirming-cancel'
  | 'confirming-stale-leave'
  | 'completing'
  | 'cancelling'
  | 'confirming-active';

export interface ActiveParkingSessionActions {
  phase: ActiveParkingActionPhase;
  terminalBusy: boolean;
  destinationValid: boolean;
  mapsDisabled: boolean;
  shareDisabled: boolean;
  /** True when the configured confirm-after window requires still-parked confirmation. */
  requiresActiveConfirmation: boolean;
  findMyCar: () => void;
  openInMaps: () => void;
  share: () => Promise<void>;
  beginComplete: () => void;
  beginCancel: () => void;
  keepSession: () => void;
  confirmComplete: () => Promise<void>;
  confirmCancel: () => Promise<void>;
  confirmStillParked: () => Promise<void>;
  confirmAlreadyLeft: () => void;
}

/** A leave as the driver confirmed it. */
interface Leaving {
  /** When the driver said that the car drives away now; undefined when it may have been any time before. */
  at?: number;
  /** The question said that the spot opens again. */
  reopeningAsked: boolean;
}

/**
 * What a request that ended the record did, as the server says; `ended` is null when its answer was lost.
 * Leaving a claimed spot inside its undo window (`undoable`) cancels the record, so the pressed button
 * alone does not tell.
 */
function endedMessageKey(
  op: 'complete' | 'cancel',
  ended: ParkingSessionResponse | null,
  undoable: boolean,
  reopeningAsked = false,
): string {
  if (!ended && op === 'complete' && undoable) return 'onDemand:claimUndo.ended';
  const cancelled = ended ? ended.status === 'CANCELLED' : op === 'cancel';
  // This device's clock is behind the server's, for which the time to undo was over.
  if (!cancelled) return reopeningAsked ? 'onDemand:claimUndo.leftTooLate' : 'parkingSession.complete.success';
  if (ended?.claimUndoResult === 'SPOT_REOPENED') return 'onDemand:claimUndo.spotReopened';
  if (ended?.claimUndoResult === 'SPOT_STAYS_TAKEN') return 'onDemand:claimUndo.spotStaysTaken';
  return 'parkingSession.cancel.success';
}

/**
 * The record's card goes away with the button that was pressed: the keyboard goes on with what stands in
 * its place, not at the start of the page.
 */
function goOnAfterCard(): void {
  focusWhenReady(() => document.querySelector<HTMLElement>('[data-after-parking]'), { onlyIfLost: true });
}

/**
 * Find / Open in Maps / Share / Complete / Cancel / stale confirm for an ACTIVE
 * Parking Session. Uses PR1 mutation hooks only — never calls the SDK from UI.
 */
export function useActiveParkingSessionActions(options: {
  session: ParkingSessionResponse;
  onFocusCar: () => void;
}): ActiveParkingSessionActions {
  const { session, onFocusCar } = options;
  const { t } = useTranslation('map');
  const sdk = useParkioSdk();
  const queryClient = useQueryClient();
  const completeMutation = useCompleteParkingSessionMutation();
  const cancelMutation = useCancelParkingSessionMutation();
  const confirmActiveMutation = useConfirmActiveParkingSessionMutation();
  const { isStillSignedIn } = useSignedInAccount();
  const lifecycleConfigQuery = useParkingSessionLifecycleConfigQuery();
  const nowMs = useNowTicker(session.status === 'ACTIVE');

  const [phase, setPhase] = useState<ActiveParkingActionPhase>('idle');
  const phaseRef = useRef(phase);
  const inFlightRef = useRef(false);
  const sessionIdRef = useRef(session.id);
  /** Whether an answer about the record still has somebody to tell: its card, and its account. */
  const isCurrent = useCallback(
    (id: string) => sessionIdRef.current === id && isStillSignedIn(),
    [isStillSignedIn],
  );

  useEffect(() => {
    phaseRef.current = phase;
  }, [phase]);

  // Reset confirmation when the active session identity changes or disappears.
  useEffect(() => {
    if (sessionIdRef.current !== session.id) {
      sessionIdRef.current = session.id;
      setPhase('idle');
      inFlightRef.current = false;
    }
  }, [session.id]);

  // The car stands somewhere again: the place before that is not offered for sharing any more.
  useEffect(() => forgetPlaceJustLeft(queryClient), [queryClient, session.id]);

  const confirmAfterMs = lifecycleConfigQuery.data?.confirmAfterMs;
  const requiresActiveConfirmation =
    confirmAfterMs != null && needsActiveConfirmation(session, confirmAfterMs, nowMs);
  const destinationValid = isUsableParkedCoordinate(session.latitude, session.longitude);
  const terminalBusy =
    phase === 'completing' ||
    phase === 'cancelling' ||
    phase === 'confirming-active';
  // The 24 h question never stands between the driver and the car (D-P17).
  const mapsDisabled = terminalBusy || !destinationValid;
  const shareDisabled = terminalBusy || !destinationValid;

  const keepSession = useCallback(() => {
    if (
      phaseRef.current === 'completing' ||
      phaseRef.current === 'cancelling' ||
      phaseRef.current === 'confirming-active'
    ) {
      return;
    }
    setPhase('idle');
  }, []);

  const beginComplete = useCallback(() => {
    if (inFlightRef.current) return;
    if (
      phaseRef.current === 'completing' ||
      phaseRef.current === 'cancelling' ||
      phaseRef.current === 'confirming-active' ||
      phaseRef.current === 'confirming-stale-leave'
    ) {
      return;
    }
    setPhase('confirming-complete');
  }, []);

  const beginCancel = useCallback(() => {
    if (inFlightRef.current) return;
    if (
      phaseRef.current === 'completing' ||
      phaseRef.current === 'cancelling' ||
      phaseRef.current === 'confirming-active'
    ) {
      return;
    }
    setPhase('confirming-cancel');
  }, []);

  const findMyCar = useCallback(() => {
    if (terminalBusy) return;
    trackReturnToCarStarted();
    onFocusCar();
  }, [onFocusCar, terminalBusy]);

  const openInMaps = useCallback(() => {
    if (mapsDisabled) {
      if (!destinationValid) {
        showError(t('parkingSession.maps.invalidCoordinates'));
      }
      return;
    }
    trackReturnToCarStarted();
    const opened = openParkingLocationInMaps(session.latitude, session.longitude);
    if (!opened) {
      showError(t('parkingSession.maps.failed'));
    }
  }, [destinationValid, mapsDisabled, session.latitude, session.longitude, t]);

  const share = useCallback(async () => {
    if (shareDisabled) {
      if (!destinationValid) {
        showError(t('parkingSession.share.invalidCoordinates'));
      }
      return;
    }
    const result = await shareParkingLocation({
      latitude: session.latitude,
      longitude: session.longitude,
      title: t('parkingSession.share.title'),
      lead: t('parkingSession.share.messageLead'),
    });
    // The share sheet can outlast the session, and the link tells where this account's car is.
    if (!isStillSignedIn()) return;
    if (result.ok) {
      if (result.method === 'clipboard') {
        showSuccess(t('parkingSession.share.copied'));
      }
      return;
    }
    if (result.reason === 'cancelled') return;
    if (result.reason === 'invalid_destination') {
      showError(t('parkingSession.share.invalidCoordinates'));
      return;
    }
    showErrorWithCopyableText(t('parkingSession.share.copyByHand'), result.url);
  }, [destinationValid, isStillSignedIn, session.latitude, session.longitude, shareDisabled, t]);

  const reconcileAfterTerminal = useCallback(
    async (
      targetSessionId: string,
      kind: 'stale' | 'ambiguous',
    ): Promise<'cleared' | 'still-active' | 'unknown'> => {
      try {
        const active = await refetchActiveParkingSession(queryClient, sdk);
        if (!active) {
          setActiveParkingSession(queryClient, null);
          goOnAfterCard();
          return 'cleared';
        }
        if (active.id !== targetSessionId) {
          // A different ACTIVE session won — leave server truth alone.
          return 'cleared';
        }
        return 'still-active';
      } catch {
        if (kind === 'ambiguous' || !isStillSignedIn()) {
          return 'unknown';
        }
        // Stale conflict but refetch failed — drop local active to avoid zombie UI.
        setActiveParkingSession(queryClient, null);
        goOnAfterCard();
        return 'cleared';
      }
    },
    [isStillSignedIn, queryClient, sdk],
  );

  const tellEnded = useCallback(
    (op: 'complete' | 'cancel', ended: ParkingSessionResponse | null, leaving?: Leaving) => {
      if (session.spotId && ended?.claimUndoResult === 'SPOT_REOPENED') {
        rememberGivenBack(queryClient, session.spotId);
      }
      // Not by the pressed button alone: leaving can give a claimed spot back, which is open again then.
      if (leaving?.at && ended?.status === 'COMPLETED') {
        const { latitude, longitude } = session;
        rememberPlaceJustLeft(queryClient, { latitude, longitude, leftAt: leaving.at });
      }
      showSuccess(t(endedMessageKey(op, ended, Boolean(session.claimUndoableUntil), leaving?.reopeningAsked)));
    },
    [queryClient, session, t],
  );

  const runTerminal = useCallback(
    async (op: 'complete' | 'cancel', leaving?: Leaving) => {
      if (inFlightRef.current) return;
      if (sessionIdRef.current !== session.id) return;

      inFlightRef.current = true;
      setPhase(op === 'complete' ? 'completing' : 'cancelling');
      const targetId = session.id;
      // Before the request: whatever becomes of its answer, this record shows that the claim ran.
      if (session.spotId) forgetClaimIntent(session.spotId);

      try {
        const result =
          op === 'complete'
            ? await completeMutation.mutateAsync(targetId)
            : await cancelMutation.mutateAsync(targetId);

        if (!isCurrent(targetId)) {
          return;
        }

        if (result.status === 'ACTIVE') {
          // PR1 safety: unexpected ACTIVE payload preserves active UI.
          showInfo(t('parkingSession.terminal.stillActive'));
          setPhase('idle');
          return;
        }

        tellEnded(op, result, leaving);
        goOnAfterCard();
        trackParkingSessionEnded(result.status === 'CANCELLED' ? 'cancelled' : 'completed');
        setPhase('idle');
      } catch (error) {
        if (!isCurrent(targetId)) {
          return;
        }

        if (error instanceof UnauthorizedError) {
          setPhase('idle');
          return;
        }

        if (isStaleParkingSessionConflict(error)) {
          const outcome = await reconcileAfterTerminal(targetId, 'stale');
          if (!isCurrent(targetId)) return;
          if (outcome === 'cleared') {
            refreshClaimedSpot(queryClient, session.spotId);
            showInfo(t('parkingSession.terminal.alreadyEnded'));
            setPhase('idle');
            return;
          }
          showInfo(t('parkingSession.terminal.stillActive'));
          setPhase('idle');
          return;
        }

        if (isAmbiguousParkingTransport(error)) {
          const outcome = await reconcileAfterTerminal(targetId, 'ambiguous');
          if (!isCurrent(targetId)) return;
          if (outcome === 'cleared') {
            refreshClaimedSpot(queryClient, session.spotId);
            // Only a claim has more to tell than that the record ended.
            const ended = session.spotId ? await readEndedParkingSession(sdk, targetId) : null;
            if (!isCurrent(targetId)) return;
            tellEnded(op, ended, leaving);
            setPhase('idle');
            return;
          }
          if (outcome === 'still-active') {
            showInfo(t('parkingSession.terminal.ambiguousStillActive'));
            setPhase('idle');
            return;
          }
          showInfo(t('parkingSession.terminal.ambiguousUnknown'));
          setPhase('idle');
          return;
        }

        if (isParkioApiError(error) && error.status >= 500) {
          showError(t('parkingSession.terminal.serverError'));
          setPhase('idle');
          return;
        }

        // The shared catalogue's message for the code (#674), never the backend's English text.
        showError(
          isParkioApiError(error)
            ? describeLocalizedApiError(error, t).message
            : t('parkingSession.terminal.networkError'),
        );
        setPhase('idle');
      } finally {
        inFlightRef.current = false;
        if (!isStillSignedIn()) setPhase('idle');
      }
    },
    [cancelMutation, completeMutation, isCurrent, isStillSignedIn, queryClient, reconcileAfterTerminal, sdk, session.id, session.spotId, t, tellEnded],
  );

  const confirmComplete = useCallback(async () => {
    if (
      phaseRef.current !== 'confirming-complete' &&
      phaseRef.current !== 'confirming-stale-leave'
    ) {
      return;
    }
    await runTerminal('complete', {
      // "I already left" may be about yesterday.
      at: phaseRef.current === 'confirming-complete' ? Date.now() : undefined,
      reopeningAsked: claimUndoTime(session.claimUndoableUntil, nowMs) !== null,
    });
  }, [nowMs, runTerminal, session.claimUndoableUntil]);

  const confirmCancel = useCallback(async () => {
    if (phaseRef.current !== 'confirming-cancel') return;
    await runTerminal('cancel');
  }, [runTerminal]);

  const confirmStillParked = useCallback(async () => {
    if (inFlightRef.current) return;
    if (sessionIdRef.current !== session.id) return;
    if (phaseRef.current === 'confirming-stale-leave') return;

    inFlightRef.current = true;
    setPhase('confirming-active');
    const targetId = session.id;

    try {
      const result = await confirmActiveMutation.mutateAsync(targetId);
      if (!isCurrent(targetId)) return;

      if (result.status !== 'ACTIVE') {
        showInfo(t('parkingSession.terminal.alreadyEnded'));
        goOnAfterCard();
        setPhase('idle');
        return;
      }

      showSuccess(t('parkingSession.stale.confirmSuccess'));
      setPhase('idle');
    } catch (error) {
      if (!isCurrent(targetId)) return;

      if (error instanceof UnauthorizedError) {
        setPhase('idle');
        return;
      }

      if (isStaleParkingSessionConflict(error)) {
        const outcome = await reconcileAfterTerminal(targetId, 'stale');
        if (!isCurrent(targetId)) return;
        if (outcome === 'cleared') {
          showInfo(t('parkingSession.terminal.alreadyEnded'));
          setPhase('idle');
          return;
        }
        showInfo(t('parkingSession.terminal.stillActive'));
        setPhase('idle');
        return;
      }

      if (isParkioApiError(error) && error.status >= 500) {
        showError(t('parkingSession.terminal.serverError'));
        setPhase('idle');
        return;
      }

      showError(
        isParkioApiError(error)
          ? describeLocalizedApiError(error, t).message
          : t('parkingSession.terminal.networkError'),
      );
      setPhase('idle');
    } finally {
      inFlightRef.current = false;
      if (!isStillSignedIn()) setPhase('idle');
    }
  }, [confirmActiveMutation, isCurrent, isStillSignedIn, reconcileAfterTerminal, session.id, t]);

  const confirmAlreadyLeft = useCallback(() => {
    if (inFlightRef.current) return;
    if (
      phaseRef.current === 'completing' ||
      phaseRef.current === 'cancelling' ||
      phaseRef.current === 'confirming-active'
    ) {
      return;
    }
    setPhase('confirming-stale-leave');
  }, []);

  return {
    phase,
    terminalBusy,
    destinationValid,
    mapsDisabled,
    shareDisabled,
    requiresActiveConfirmation,
    findMyCar,
    openInMaps,
    share,
    beginComplete,
    beginCancel,
    keepSession,
    confirmComplete,
    confirmCancel,
    confirmStillParked,
    confirmAlreadyLeft,
  };
}
