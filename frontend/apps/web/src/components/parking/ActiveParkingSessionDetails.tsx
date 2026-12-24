import type { ParkingSessionResponse, ParkingSource } from '@parkio/types';
import { Button, Icon, cn } from '@parkio/ui';
import { useEffect, useId, useRef } from 'react';
import { useTranslation } from 'react-i18next';
import { Link } from 'react-router-dom';
import { isFocusLost } from '@/components/routeFocus';
import { claimUndoTime } from '@/data/parking/claimUndo';
import '@/i18n/onDemandTexts';
import { elapsedText } from '@/lib/parkingSessionElapsed';
import { InlineConfirmPanel } from './InlineConfirmPanel';
import { useActiveParkingSessionActions } from './useActiveParkingSessionActions';
import { useNowTicker } from './useNowTicker';

export interface ActiveParkingSessionDetailsProps {
  session: ParkingSessionResponse;
  onFocusCar: () => void;
  className?: string;
}

function sourceLabelKey(source: ParkingSource): string | null {
  switch (source) {
    case 'MANUAL':
      return 'parkingSession.sourceManual';
    case 'COMMUNITY':
      return 'parkingSession.sourceCommunity';
    case 'FACILITY':
      return 'parkingSession.sourceFacility';
    case 'CURB':
      return 'parkingSession.sourceCurb';
    case 'AUTO':
      return 'parkingSession.sourceAuto';
    default:
      return null;
  }
}

/**
 * The content of ActiveParkingSessionCard, in a file that only a driver with a running record downloads.
 * Persistent Active Parking Session map chrome (PR2 + PR4).
 * Find my car (in-app focus), Open in Maps, Share, complete, and cancel.
 */
export function ActiveParkingSessionDetails({
  session,
  onFocusCar,
  className,
}: ActiveParkingSessionDetailsProps) {
  const { t } = useTranslation('map');
  const now = useNowTicker(session.status === 'ACTIVE');
  const elapsed = elapsedText(session.startedAt, now, t);
  const sourceKey = sourceLabelKey(session.parkingSource);
  // Shown and asked by this device's clock; what a cancel or a leave does is the server's answer.
  const undoTime = claimUndoTime(session.claimUndoableUntil, now);
  const actions = useActiveParkingSessionActions({ session, onFocusCar });
  const stalePromptId = useId();
  const staleLeaveBodyId = useId();
  const completeBodyId = useId();
  const cancelBodyId = useId();
  const keepStaleLeaveRef = useRef<HTMLButtonElement>(null);
  const keepCompleteRef = useRef<HTMLButtonElement>(null);
  const keepCancelRef = useRef<HTMLButtonElement>(null);
  const alreadyLeftRef = useRef<HTMLButtonElement>(null);
  const leaveRef = useRef<HTMLButtonElement>(null);
  const cancelRef = useRef<HTMLButtonElement>(null);

  // While the confirmed leave completes, the leave panel stays (busy) instead of the first question.
  const showStaleConfirm =
    actions.requiresActiveConfirmation &&
    actions.phase !== 'confirming-stale-leave' &&
    actions.phase !== 'completing';
  const showStaleLeaveConfirm =
    actions.phase === 'confirming-stale-leave' ||
    (actions.requiresActiveConfirmation && actions.phase === 'completing');
  const showCompleteConfirm =
    !showStaleConfirm &&
    !showStaleLeaveConfirm &&
    (actions.phase === 'confirming-complete' || actions.phase === 'completing');
  const showCancelConfirm =
    !showStaleConfirm &&
    !showStaleLeaveConfirm &&
    (actions.phase === 'confirming-cancel' || actions.phase === 'cancelling');
  const busy = actions.terminalBusy;
  const staleConfirmBusy =
    actions.phase === 'confirming-active' ||
    actions.phase === 'confirming-stale-leave' ||
    actions.phase === 'completing';

  // "Still parked" goes away with its question: the keyboard goes on from the action below it.
  const findMyCarRef = useRef<HTMLButtonElement>(null);
  const pressedStillParked = useRef(false);
  useEffect(() => {
    if (!pressedStillParked.current) return;
    pressedStillParked.current = false;
    if (isFocusLost()) findMyCarRef.current?.focus();
  }, [showStaleConfirm]);

  return (
    <div
      role="region"
      aria-label={t('parkingSession.activeAria', { duration: elapsed })}
      aria-busy={busy}
      data-testid="active-parking-session-card"
      className={cn(
        'pointer-events-auto animate-fade-in-up rounded-3xl glass-panel p-md shadow-deep ring-1 ring-primary/10',
        className,
      )}
    >
      <div className="flex items-start gap-md">
        <span
          aria-hidden
          className="relative flex h-14 w-14 shrink-0 items-center justify-center tight:hidden rounded-2xl bg-primary text-on-primary shadow-md"
        >
          <Icon name="directions_car" className="text-[1.75rem] leading-none" filled />
        </span>

        <div className="min-w-0 flex-1">
          <div className="flex items-start justify-between gap-sm">
            <p className="m-0 text-body-md font-semibold text-on-surface">
              {t('parkingSession.activeTitle')}
            </p>
            <span className="inline-flex shrink-0 items-center rounded-full bg-primary/10 px-sm py-xs text-label-sm font-semibold text-primary">
              {t('parkingSession.activeStatus')}
            </span>
          </div>

          <p
            className="m-0 mt-xs text-label-sm font-medium tabular-nums text-on-surface-variant"
            data-testid="active-parking-elapsed"
          >
            {t('parkingSession.elapsed', { duration: elapsed })}
          </p>

          {sourceKey ? (
            <p
              className="m-0 mt-xs text-label-sm text-on-surface-variant"
              data-testid="active-parking-source"
            >
              {t(sourceKey)}
            </p>
          ) : null}
        </div>
      </div>

      <div className="mt-md flex flex-col gap-sm">
        {showStaleConfirm ? (
          // A question beside the actions, not a dialog over them: it can wait while the driver
          // finds the car (D-P17). Leaving and cancelling wait for its answer.
          <div
            role="group"
            aria-labelledby={stalePromptId}
            data-testid="active-parking-stale-confirm"
            className="flex flex-col gap-sm rounded-2xl bg-surface-container-low p-md"
          >
            <p
              id={stalePromptId}
              className="m-0 flex items-start gap-xs text-label-sm font-medium text-on-surface"
            >
              <Icon
                name="warning"
                className="mt-px shrink-0 text-[1rem] leading-none text-tertiary"
              />
              {t('parkingSession.stale.prompt')}
            </p>
            <div className="flex flex-wrap gap-sm">
              <Button
                type="button"
                className="min-w-0 flex-1 tight:basis-full"
                onClick={() => {
                  pressedStillParked.current = true;
                  void actions.confirmStillParked();
                }}
                busy={actions.phase === 'confirming-active'}
                data-testid="active-parking-still-parked"
              >
                {actions.phase === 'confirming-active'
                  ? t('parkingSession.stale.confirmBusy')
                  : t('parkingSession.stale.stillParked')}
              </Button>
              <Button
                ref={alreadyLeftRef}
                type="button"
                variant="secondary"
                className="min-w-0 flex-1 tight:basis-full"
                onClick={() => actions.confirmAlreadyLeft()}
                disabled={staleConfirmBusy}
                data-testid="active-parking-already-left"
              >
                {t('parkingSession.stale.alreadyLeft')}
              </Button>
            </div>
          </div>
        ) : null}

        {showStaleLeaveConfirm ? (
          <InlineConfirmPanel
            className="flex flex-col gap-sm rounded-2xl bg-surface-container-low p-md"
            testId="active-parking-stale-leave-confirm"
            title={t('parkingSession.stale.leaveTitle')}
            describedBy={staleLeaveBodyId}
            onDismiss={actions.keepSession}
            dismissDisabled={busy}
            initialFocusRef={keepStaleLeaveRef}
            returnFocusRef={alreadyLeftRef}
          >
            <p id={staleLeaveBodyId} className="m-0 text-label-sm font-medium text-on-surface-variant">
              {t('parkingSession.stale.leaveBody')}
            </p>
            <div className="flex flex-wrap gap-sm">
              <Button
                type="button"
                className="min-w-0 flex-1 tight:basis-full"
                onClick={() => void actions.confirmComplete()}
                busy={busy}
                data-testid="active-parking-confirm-stale-leave"
              >
                {busy
                  ? t('parkingSession.complete.busy')
                  : t('parkingSession.stale.leaveConfirmCta')}
              </Button>
              <Button
                ref={keepStaleLeaveRef}
                type="button"
                variant="ghost"
                className="min-w-0 flex-1 tight:basis-full"
                onClick={actions.keepSession}
                disabled={busy}
                data-testid="active-parking-cancel-stale-leave"
              >
                {t('parkingSession.stale.leaveCancel')}
              </Button>
            </div>
          </InlineConfirmPanel>
        ) : (
          <Button
            ref={findMyCarRef}
            type="button"
            className="w-full"
            onClick={actions.findMyCar}
            disabled={busy || !actions.destinationValid}
            aria-label={t('parkingSession.findMyCarAria')}
            data-testid="active-parking-find-my-car"
          >
            <Icon name="near_me" className="text-[1.125rem] leading-none" />
            {t('parkingSession.findMyCar')}
          </Button>
        )}

        {!showStaleLeaveConfirm && !showCompleteConfirm && !showCancelConfirm ? (
          <div className="flex flex-wrap gap-sm">
            <Button
              type="button"
              variant="secondary"
              className="min-w-0 flex-1 tight:basis-full"
              onClick={actions.openInMaps}
              disabled={actions.mapsDisabled}
              aria-label={t('parkingSession.maps.a11y')}
              data-testid="active-parking-open-maps"
            >
              <Icon name="map" className="text-[1.125rem] leading-none" />
              {t('parkingSession.maps.cta')}
            </Button>
            <Button
              type="button"
              variant="secondary"
              className="min-w-0 flex-1 tight:basis-full"
              onClick={() => void actions.share()}
              disabled={actions.shareDisabled}
              aria-label={t('parkingSession.share.a11y')}
              data-testid="active-parking-share"
            >
              <Icon name="share" className="text-[1.125rem] leading-none" />
              {t('parkingSession.share.cta')}
            </Button>
          </div>
        ) : null}

        {showCompleteConfirm ? (
          <InlineConfirmPanel
            className="flex flex-col gap-sm rounded-2xl bg-surface-container-low p-md"
            testId="active-parking-complete-confirm"
            labelledBy={completeBodyId}
            onDismiss={actions.keepSession}
            dismissDisabled={busy}
            initialFocusRef={keepCompleteRef}
            returnFocusRef={leaveRef}
          >
            <p id={completeBodyId} className="m-0 text-label-sm font-medium text-on-surface">
              {t(undoTime ? 'onDemand:claimUndo.leaveBody' : 'parkingSession.complete.confirmBody')}
            </p>
            <div className="flex flex-wrap gap-sm">
              <Button
                type="button"
                className="min-w-0 flex-1 tight:basis-full"
                onClick={() => void actions.confirmComplete()}
                busy={busy}
                data-testid="active-parking-confirm-leave"
              >
                {busy ? t('parkingSession.complete.busy') : t('parkingSession.complete.confirmCta')}
              </Button>
              <Button
                ref={keepCompleteRef}
                type="button"
                variant="ghost"
                className="min-w-0 flex-1 tight:basis-full"
                onClick={actions.keepSession}
                disabled={busy}
                data-testid="active-parking-keep-session"
              >
                {t('parkingSession.keepSession')}
              </Button>
            </div>
          </InlineConfirmPanel>
        ) : showStaleConfirm || showStaleLeaveConfirm || showCancelConfirm ? null : (
          <Button
            ref={leaveRef}
            type="button"
            variant="outline"
            className="w-full"
            onClick={actions.beginComplete}
            disabled={busy}
            aria-expanded={false}
            aria-label={t('parkingSession.complete.a11y')}
            data-testid="active-parking-leave"
          >
            {t('parkingSession.complete.cta')}
          </Button>
        )}

        {showCancelConfirm ? (
          <InlineConfirmPanel
            className="flex flex-col gap-sm rounded-2xl bg-surface-container-low p-md"
            testId="active-parking-cancel-confirm"
            labelledBy={cancelBodyId}
            onDismiss={actions.keepSession}
            dismissDisabled={busy}
            initialFocusRef={keepCancelRef}
            returnFocusRef={cancelRef}
          >
            <p
              id={cancelBodyId}
              className="m-0 flex items-start gap-xs text-label-sm font-medium text-on-surface"
            >
              <Icon
                name="warning"
                className="mt-px shrink-0 text-[1rem] leading-none text-tertiary"
              />
              {t(
                undoTime
                  ? 'onDemand:claimUndo.confirmBodyUndo'
                  : session.spotId
                    ? 'onDemand:claimUndo.confirmBodyStaysTaken'
                    : 'parkingSession.cancel.confirmBody',
              )}
            </p>
            <div className="flex flex-wrap gap-sm">
              <Button
                type="button"
                variant="secondary"
                className="min-w-0 flex-1 tight:basis-full"
                onClick={() => void actions.confirmCancel()}
                busy={busy}
                data-testid="active-parking-confirm-cancel"
              >
                {busy ? t('parkingSession.cancel.busy') : t('parkingSession.cancel.confirmCta')}
              </Button>
              <Button
                ref={keepCancelRef}
                type="button"
                variant="ghost"
                className="min-w-0 flex-1 tight:basis-full"
                onClick={actions.keepSession}
                disabled={busy}
                data-testid="active-parking-keep-session"
              >
                {t('parkingSession.keepSession')}
              </Button>
            </div>
          </InlineConfirmPanel>
        ) : showStaleConfirm || showStaleLeaveConfirm || showCompleteConfirm ? null : (
          <>
            {undoTime ? (
              <p className="m-0 text-center text-label-sm text-on-surface-variant">
                {t('onDemand:claimUndo.undoUntil', { time: undoTime })}
              </p>
            ) : null}
            <Button
              ref={cancelRef}
              type="button"
              variant="ghost"
              className="w-full text-on-surface-variant"
              onClick={actions.beginCancel}
              disabled={busy}
              aria-expanded={false}
              aria-label={t('parkingSession.cancel.a11y')}
              data-testid="active-parking-cancel"
            >
              {t('parkingSession.cancel.cta')}
            </Button>
          </>
        )}
      </div>
    </div>
  );
}

/** The running record on every page but the map: how long, and the way back to the car (D-P18). */
export function ActiveParkingBar({ session }: { session: ParkingSessionResponse }) {
  const { t } = useTranslation('map');
  const now = useNowTicker(true);
  return (
    <Link
      to="/map"
      data-testid="active-parking-bar"
      className="mx-md mt-md flex shrink-0 items-center gap-sm tight:flex-wrap rounded-2xl bg-primary/10 px-md py-sm text-label-md text-on-surface no-underline focus:outline-none focus-visible:ring-2 focus-visible:ring-primary"
    >
      <Icon name="directions_car" className="text-[1.25rem] leading-none text-primary" filled />
      <span className="min-w-0 flex-1 tabular-nums">
        {t('parkingSession.elapsed', { duration: elapsedText(session.startedAt, now, t) })}
      </span>{' '}
      <span className="shrink-0 font-semibold text-primary tight:basis-full">{t('preview.showOnMap')}</span>
    </Link>
  );
}
