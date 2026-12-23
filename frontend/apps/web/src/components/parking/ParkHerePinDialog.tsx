import type { LatLng } from '@parkio/geo';
import { Button, Icon } from '@parkio/ui';
import { useId, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { useTranslation } from 'react-i18next';
import { useSearchParams } from 'react-router-dom';
import { LazyMapPicker } from '@/components/map/lazyMaps';
import { PlaceSearch } from '@/components/map/PlaceSearch';
import { parseMapSearchUrlState } from '@/lib/mapSearchUrlState';
import { formatDistance } from '@/lib/spotDiscovery';
import type { BrowserGeolocationFailure } from './acquireBrowserPosition';
import { InlineConfirmPanel } from './InlineConfirmPanel';

/** Why the driver is asked for the car's place: no location, or one that is only roughly right. */
export type PinQuestion = { reason: BrowserGeolocationFailure } | { found: LatLng; accuracy: number };

const REASONS = {
  unsupported: 'parkingSession.start.geoUnsupported',
  denied: 'parkingSession.start.pinDenied',
  timeout: 'parkingSession.start.geoTimeout',
  unavailable: 'parkingSession.start.geoUnavailable',
} as const satisfies Record<BrowserGeolocationFailure, string>;

interface ParkHerePinDialogProps {
  question: PinQuestion;
  saving: boolean;
  onSave: (place: LatLng) => void;
  onClose: () => void;
}

/** Asks the driver where the car is when the browser cannot say it well enough (D-P18, WMAP-24). */
export function ParkHerePinDialog({ question, saving, onSave, onClose }: ParkHerePinDialogProps) {
  const { t } = useTranslation(['map', 'common']);
  const [searchParams] = useSearchParams();
  // Where the map opens without a mark: where the driver was looking.
  const center = parseMapSearchUrlState(searchParams).center ?? undefined;
  // A rough location is marked from the start.
  const found = 'found' in question ? question.found : null;
  const [place, setPlace] = useState(found);
  const titleId = useId();
  const reasonId = useId();
  const titleRef = useRef<HTMLHeadingElement>(null);

  // In the page's body: the map's blurred card around the button would hold a fixed box inside it.
  return createPortal(
    <div
      role="presentation"
      className="fixed inset-0 z-[2000] flex items-end justify-center bg-inverse-surface/40 p-sm sm:items-center"
    >
      <InlineConfirmPanel
        className="max-h-full w-full max-w-md overflow-y-auto rounded-2xl bg-surface-container-lowest p-md shadow-deep"
        testId="park-here-pin"
        labelledBy={titleId}
        describedBy={reasonId}
        onDismiss={onClose}
        dismissDisabled={saving}
        initialFocusRef={titleRef}
      >
        <h2 id={titleId} ref={titleRef} tabIndex={-1} className="m-0 text-headline-sm text-on-surface outline-none">
          {t('parkingSession.start.pinTitle')}
        </h2>
        <p id={reasonId} className="m-0 mb-md mt-xs text-body-md text-on-surface-variant">
          {'found' in question
            ? t('parkingSession.start.pinInaccurate', { accuracy: formatDistance(question.accuracy) })
            : `${t(REASONS[question.reason])} ${t('parkingSession.start.pinHint')}`}
        </p>
        <PlaceSearch
          near={place ?? center}
          onSelect={({ lat, lng }) => setPlace({ lat, lng })}
        />
        <div className="mt-md">
          <LazyMapPicker
            height={220}
            latitude={place?.lat ?? null}
            longitude={place?.lng ?? null}
            fallbackCenter={center}
            failedMessage={t('parkingSession.start.pinMapFailed')}
            onPick={(lat, lng) => setPlace({ lat, lng })}
          />
        </div>
        <p role="status" className="m-0 mt-sm min-h-5 text-label-sm text-on-surface-variant">
          {place && place !== found ? t('parkingSession.start.pinSet') : null}
        </p>
        <div className="mt-sm flex flex-wrap gap-sm">
          <Button
            type="button"
            className="min-w-0 flex-1 aria-disabled:opacity-60"
            disabled={!place}
            // Stays focusable while it saves, so that the keyboard is still here when saving fails.
            aria-disabled={saving}
            aria-busy={saving}
            onClick={() => place && !saving && onSave(place)}
          >
            <Icon name="local_parking" className="text-[1.125rem] leading-none" />
            {saving ? t('parkingSession.start.saving') : t('parkingSession.start.pinSave')}
          </Button>
          <Button type="button" variant="ghost" className="min-w-0 flex-1" disabled={saving} onClick={onClose}>
            {t('actions.cancel', { ns: 'common' })}
          </Button>
        </div>
      </InlineConfirmPanel>
    </div>,
    document.body,
  );
}
