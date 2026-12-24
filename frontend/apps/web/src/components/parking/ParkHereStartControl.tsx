import type { LatLng } from '@parkio/geo';
import {
  NetworkError,
  TimeoutError,
  UnauthorizedError,
  isParkioApiError,
} from '@parkio/api-client';
import { Button, Icon, cn } from '@parkio/ui';
import { useQueryClient } from '@tanstack/react-query';
import { useCallback, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useParkioSdk } from '@/app/AppRuntimeContext';
import { newVersionOffered } from '@/app/onDemandFile';
import { useAuthStoreApi } from '@/auth/store';
import { isUsableParkedCoordinate } from '@/components/map/parkedCarCoords';
import { useSignedInAccount } from '@/data/hooks/useAccountMutation';
import { useStartParkingSessionMutation } from '@/data/hooks/useStartParkingSessionMutation';
import { isActiveParkingSessionConflict } from '@/data/parking/sessionErrors';
import { refetchActiveParkingSession } from '@/data/parking/sessionCache';
import { describeLocalizedApiError } from '@/i18n/map-api-error';
import { showError, showInfo, showSuccess } from '@/lib/toast';
import { trackParkHereFailed, trackParkingSessionStarted } from '@/services/spaTelemetry';
import { acquireBrowserPosition } from './acquireBrowserPosition';
import type { PinQuestion } from './ParkHerePinDialog';
import { loadParkingParts, loadedParkingParts, offerReloadAfterRetry, preloadParkingParts } from './parkingParts';

export type ParkHerePhase = 'idle' | 'locating' | 'loading' | 'saving';

/**
 * Above this the car could be shown in another street: a desktop without GPS is often located by its
 * network, kilometres off.
 */
const MAX_ACCURACY_METERS = 100;

export interface ParkHereStartControlProps {
  className?: string;
  /**
   * One row: the icon and the button, which says what the title would (LK-35), with the lead line for
   * screen readers only. The map uses it on a phone too low for the full card.
   */
  compact?: boolean;
  /**
   * A place's card stands below: one row here as well, so both fit under a toast at 360x740 (WEBX-07), and
   * no offer above.
   */
  placeOpen?: boolean;
}

/**
 * Map chrome "Park Here" entry for manual Parking Session start (PR3), below the offer to share the place
 * just left. Hidden by the parent while ACTIVE exists or the active query is still pending.
 */
export function ParkHereStartControl({
  className,
  compact: oneRow = false,
  placeOpen = false,
}: ParkHereStartControlProps) {
  const { t } = useTranslation(['map', 'common', 'errors']);
  const sdk = useParkioSdk();
  const authStore = useAuthStoreApi();
  const queryClient = useQueryClient();
  const startMutation = useStartParkingSessionMutation();
  const { isStillSignedIn, isAnotherSignedIn } = useSignedInAccount();
  const [phase, setPhase] = useState<ParkHerePhase>('idle');
  const [question, setQuestion] = useState<PinQuestion | null>(null);
  const [offered, setOffered] = useState(false);
  const compact = oneRow || placeOpen || offered;
  const inFlightRef = useRef(false);
  const missedDialogRef = useRef(false);
  const regionRef = useRef<HTMLDivElement>(null);

  const busy = phase !== 'idle';

  const start = useCallback(async (marked?: LatLng) => {
    if (inFlightRef.current) return;
    inFlightRef.current = true;
    // Every wait below can outlive a sign-out, and another account's sign-in after it.
    const isTheirs = () => authStore.getState().isAuthenticated && isStillSignedIn();

    // The button stays busy until the dialog is there, so the dialog takes the focus from the button.
    const ask = async (next: PinQuestion) => {
      if (!loadedParkingParts()) setPhase('loading');
      const failure = await loadParkingParts().then(
        () => null,
        async (error: unknown) => ({ newVersion: await newVersionOffered(error) }),
      );
      setPhase('idle');
      // Signed out, or on another page by now.
      if (!isTheirs() || !regionRef.current) return;
      if (!failure) {
        setQuestion(next);
        return;
      }
      if (failure.newVersion) return;
      showError(t('parkingSession.start.pinFailed'));
      if (missedDialogRef.current) offerReloadAfterRetry();
      missedDialogRef.current = true;
    };

    try {
      let place = marked;
      if (!place) {
        setPhase('locating');
        // What the press may need next, asked for now: a car park under ground may have no connection later.
        preloadParkingParts();
        const position = await acquireBrowserPosition();
        // Geolocation can resolve after logout — never write private session data then.
        if (!isTheirs()) {
          setPhase('idle');
          return;
        }
        if (!position.ok) {
          await ask({ reason: position.reason });
          return;
        }
        place = { lat: position.latitude, lng: position.longitude };
        if (isUsableParkedCoordinate(place.lat, place.lng) && position.accuracy > MAX_ACCURACY_METERS) {
          await ask({ found: place, accuracy: position.accuracy });
          return;
        }
      }

      if (!isUsableParkedCoordinate(place.lat, place.lng)) {
        showError(t('parkingSession.start.invalidCoordinates'));
        setPhase('idle');
        return;
      }

      if (!authStore.getState().isAuthenticated) {
        setPhase('idle');
        return;
      }

      setPhase('saving');
      try {
        await startMutation.mutateAsync({ latitude: place.lat, longitude: place.lng });
        setQuestion(null);
        if (isTheirs()) {
          trackParkingSessionStarted('map_location');
          showSuccess(t('parkingSession.start.success'));
        }
        setPhase('idle');
      } catch (error) {
        const conflict = isActiveParkingSessionConflict(error);
        if (conflict && isTheirs()) {
          // Cache may still be empty; toast still explains the conflict.
          await refetchActiveParkingSession(queryClient, sdk).catch(() => undefined);
        }
        if (isAnotherSignedIn()) {
          setQuestion(null);
        } else if (conflict) {
          setQuestion(null);
          trackParkHereFailed('conflict', 'map_location');
          showInfo(t('parkingSession.start.alreadyActive'));
        } else if (error instanceof UnauthorizedError) {
          trackParkHereFailed('error', 'map_location');
          showError(t('parkingSession.start.unauthorized'));
        } else if (error instanceof NetworkError || error instanceof TimeoutError) {
          trackParkHereFailed('error', 'map_location');
          showError(t('parkingSession.start.networkError'));
        } else if (isParkioApiError(error) && error.status >= 500) {
          showError(t('parkingSession.start.serverError'));
        } else {
          // The shared catalogue's message for the code (#674), never the backend's English text.
          showError(
            isParkioApiError(error)
              ? describeLocalizedApiError(error, t).message
              : t('parkingSession.start.networkError'),
          );
        }
        setPhase('idle');
      }
    } finally {
      inFlightRef.current = false;
    }
  }, [authStore, isAnotherSignedIn, isStillSignedIn, queryClient, sdk, startMutation, t]);

  const label =
    phase === 'locating'
      ? t('parkingSession.start.locating')
      : phase === 'loading'
        ? t('common:actions.loading')
        : phase === 'saving'
          ? t('parkingSession.start.saving')
          : t('parkingSession.start.cta');

  const parts = loadedParkingParts();
  const PinDialog = parts?.ParkHerePinDialog;
  const button = (
    <Button
      type="button"
      className={cn('aria-disabled:opacity-60', compact ? 'min-w-0 flex-1' : 'mt-md w-full')}
      // Not `disabled`: a focused button that becomes disabled drops the focus, and the dialog could not
      // give it back. A press while it is busy does nothing (`inFlightRef`).
      aria-disabled={busy}
      aria-busy={busy}
      aria-label={t('parkingSession.start.a11y')}
      data-testid="park-here-cta"
      onClick={() => void start()}
    >
      <Icon
        name={busy ? 'progress_activity' : 'local_parking'}
        className={cn('text-[1.125rem] leading-none', busy && 'animate-spin')}
      />
      {label}
    </Button>
  );

  const control = (
    <div
      ref={regionRef}
      role="region"
      aria-label={t('parkingSession.start.regionAria')}
      // The keyboard goes on here from the card of a record that has ended. Not on the button: a second
      // Enter would start a new record.
      data-after-parking
      tabIndex={-1}
      data-testid="park-here-start"
      data-compact={compact || undefined}
      className={cn(
        'pointer-events-auto animate-fade-in-up rounded-3xl glass-panel p-md shadow-deep ring-1 ring-primary/10',
        'focus:outline-none focus-visible:ring-2 focus-visible:ring-primary',
        compact && 'flex items-center gap-md',
        className,
      )}
    >
      {/* The button stays the region's second child in both forms, so a change of form keeps it, and
          its focus. */}
      <div className={cn('flex', compact ? 'shrink-0' : 'items-start gap-md')}>
        <span
          aria-hidden
          className={cn(
            'relative flex shrink-0 items-center justify-center tight:hidden rounded-2xl bg-primary/10 text-primary shadow-sm',
            compact ? 'h-10 w-10' : 'h-14 w-14',
          )}
        >
          <Icon name="directions_car" className={cn('leading-none', compact ? 'text-[1.25rem]' : 'text-[1.75rem]')} />
        </span>
        <div className="min-w-0 flex-1">
          {compact ? null : (
            <p className="m-0 text-body-md font-semibold text-on-surface">{t('parkingSession.start.title')}</p>
          )}
          <p className={cn('m-0 mt-xs text-label-sm text-on-surface-variant', compact && 'sr-only')}>
            {t('parkingSession.start.lead')}
          </p>
        </div>
      </div>

      {button}
      {question && PinDialog ? (
        <PinDialog
          question={question}
          saving={phase === 'saving'}
          onSave={(place) => void start(place)}
          onClose={() => setQuestion(null)}
        />
      ) : null}
    </div>
  );
  return (
    <>
      {/* The parts are there: a place is left from a record's card, which has loaded them. */}
      {parts ? <parts.PlaceJustLeft placeOpen={placeOpen} next={regionRef} onOffer={setOffered} /> : null}
      {control}
    </>
  );
}