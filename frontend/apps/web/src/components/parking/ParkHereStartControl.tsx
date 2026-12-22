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
import { useSearchParams } from 'react-router-dom';
import { useParkioSdk } from '@/app/AppRuntimeContext';
import { useAuthStoreApi } from '@/auth/store';
import { isUsableParkedCoordinate } from '@/components/map/parkedCarCoords';
import { useStartParkingSessionMutation } from '@/data/hooks/useParkingSessionMutations';
import { isActiveParkingSessionConflict } from '@/data/parking/sessionErrors';
import { refetchActiveParkingSession } from '@/data/parking/sessionCache';
import { describeLocalizedApiError } from '@/i18n/map-api-error';
import { parseMapSearchUrlState } from '@/lib/mapSearchUrlState';
import { formatDistance } from '@/lib/spotDiscovery';
import { showError, showInfo, showSuccess } from '@/lib/toast';
import { trackParkHereFailed, trackParkingSessionStarted } from '@/services/spaTelemetry';
import {
  acquireBrowserPosition,
  type BrowserGeolocationFailure,
} from './acquireBrowserPosition';
import { ParkHerePinDialog } from './ParkHerePinDialog';

export type ParkHerePhase = 'idle' | 'locating' | 'saving';

/**
 * Above this the car could be shown in another street: a desktop without GPS is often located by its
 * network, kilometres off.
 */
const MAX_ACCURACY_METERS = 100;

/** Why the driver is asked for the car's place: no location, or one that is only roughly right. */
type PinQuestion = { reason: BrowserGeolocationFailure } | { found: LatLng; accuracy: number };

export interface ParkHereStartControlProps {
  className?: string;
  /**
   * One row: icon, title and button, with the lead line for screen readers only. The phone map
   * uses it while a place's card stands below, so both fit under a toast at 360x740 (WEBX-07).
   */
  compact?: boolean;
}

/**
 * Map chrome "Park Here" entry for manual Parking Session start (PR3).
 * Hidden by the parent while ACTIVE exists or the active query is still pending.
 */
export function ParkHereStartControl({ className, compact = false }: ParkHereStartControlProps) {
  const { t } = useTranslation(['map', 'common', 'errors']);
  const sdk = useParkioSdk();
  const authStore = useAuthStoreApi();
  const queryClient = useQueryClient();
  const startMutation = useStartParkingSessionMutation();
  const [phase, setPhase] = useState<ParkHerePhase>('idle');
  const [question, setQuestion] = useState<PinQuestion | null>(null);
  const [searchParams] = useSearchParams();
  const inFlightRef = useRef(false);

  const busy = phase === 'locating' || phase === 'saving';

  const geoMessage = useCallback(
    (reason: BrowserGeolocationFailure): string => {
      switch (reason) {
        case 'unsupported':
          return t('parkingSession.start.geoUnsupported');
        case 'denied':
          return t('parkingSession.start.pinDenied');
        case 'timeout':
          return t('parkingSession.start.geoTimeout');
        case 'unavailable':
        default:
          return t('parkingSession.start.geoUnavailable');
      }
    },
    [t],
  );

  const start = useCallback(async (marked?: LatLng) => {
    if (inFlightRef.current) return;
    inFlightRef.current = true;

    try {
      let place = marked;
      if (!place) {
        setPhase('locating');
        const position = await acquireBrowserPosition();
        // Geolocation can resolve after logout — never write private session data then.
        if (!authStore.getState().isAuthenticated) {
          setPhase('idle');
          return;
        }
        if (!position.ok) {
          setQuestion({ reason: position.reason });
          setPhase('idle');
          return;
        }
        place = { lat: position.latitude, lng: position.longitude };
        if (isUsableParkedCoordinate(place.lat, place.lng) && position.accuracy > MAX_ACCURACY_METERS) {
          setQuestion({ found: place, accuracy: position.accuracy });
          setPhase('idle');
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
        trackParkingSessionStarted('map_location');
        showSuccess(t('parkingSession.start.success'));
        setPhase('idle');
      } catch (error) {
        if (isActiveParkingSessionConflict(error)) {
          try {
            await refetchActiveParkingSession(queryClient, sdk);
          } catch {
            // Cache may still be empty; toast still explains the conflict.
          }
          setQuestion(null);
          trackParkHereFailed('conflict', 'map_location');
          showInfo(t('parkingSession.start.alreadyActive'));
          setPhase('idle');
          return;
        }

        if (error instanceof UnauthorizedError) {
          trackParkHereFailed('error', 'map_location');
          showError(t('parkingSession.start.unauthorized'));
          setPhase('idle');
          return;
        }

        if (error instanceof NetworkError || error instanceof TimeoutError) {
          trackParkHereFailed('error', 'map_location');
          showError(t('parkingSession.start.networkError'));
          setPhase('idle');
          return;
        }

        if (isParkioApiError(error) && error.status >= 500) {
          showError(t('parkingSession.start.serverError'));
          setPhase('idle');
          return;
        }

        // The shared catalogue's message for the code (#674), never the backend's English text.
        showError(
          isParkioApiError(error)
            ? describeLocalizedApiError(error, t).message
            : t('parkingSession.start.networkError'),
        );
        setPhase('idle');
      }
    } finally {
      inFlightRef.current = false;
    }
  }, [authStore, queryClient, sdk, startMutation, t]);

  const label =
    phase === 'locating'
      ? t('parkingSession.start.locating')
      : phase === 'saving'
        ? t('parkingSession.start.saving')
        : t('parkingSession.start.cta');

  const button = (
    <Button
      type="button"
      className={cn('aria-disabled:opacity-60', compact ? 'shrink-0' : 'mt-md w-full')}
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
        className={cn('text-[18px] leading-none', busy && 'animate-spin')}
      />
      {label}
    </Button>
  );

  return (
    <div
      role="region"
      aria-label={t('parkingSession.start.regionAria')}
      data-testid="park-here-start"
      data-compact={compact || undefined}
      className={cn(
        'pointer-events-auto animate-fade-in-up rounded-3xl glass-panel p-md shadow-deep ring-1 ring-primary/10',
        compact && 'flex items-center gap-md',
        className,
      )}
    >
      {/* The button stays the region's second child in both forms, so a change of form keeps it, and
          its focus. */}
      <div className={cn('flex gap-md', compact ? 'min-w-0 flex-1 items-center' : 'items-start')}>
        <span
          aria-hidden
          className={cn(
            'relative flex shrink-0 items-center justify-center rounded-2xl bg-primary/10 text-primary shadow-sm',
            compact ? 'h-10 w-10' : 'h-14 w-14',
          )}
        >
          <Icon name="directions_car" className={cn('leading-none', compact ? 'text-[20px]' : 'text-[28px]')} />
        </span>
        <div className="min-w-0 flex-1">
          <p className="m-0 text-body-md font-semibold text-on-surface">
            {t('parkingSession.start.title')}
          </p>
          <p className={cn('m-0 mt-xs text-label-sm text-on-surface-variant', compact && 'sr-only')}>
            {t('parkingSession.start.lead')}
          </p>
        </div>
      </div>

      {button}
      {question ? (
        <ParkHerePinDialog
          found={'found' in question ? question.found : null}
          center={parseMapSearchUrlState(searchParams).center ?? undefined}
          saving={phase === 'saving'}
          onSave={(place) => void start(place)}
          onClose={() => setQuestion(null)}
        >
          {'found' in question
            ? t('parkingSession.start.pinInaccurate', { accuracy: formatDistance(question.accuracy) })
            : `${geoMessage(question.reason)} ${t('parkingSession.start.pinHint')}`}
        </ParkHerePinDialog>
      ) : null}
    </div>
  );
}