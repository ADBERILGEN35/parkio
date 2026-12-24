import { Button, Icon, cn } from '@parkio/ui';
import { useQueryClient } from '@tanstack/react-query';
import { useCallback, useEffect, useId, useLayoutEffect, useRef, useState, type RefObject } from 'react';
import { useTranslation } from 'react-i18next';
import { useNavigate } from 'react-router-dom';
import { PLACE_JUST_LEFT_MS, forgetPlaceJustLeft, usePlaceJustLeft } from '@/data/parking/placeJustLeft';
import '@/i18n/onDemandTexts';

const LOOK_AT_CLOCK_MS = 15_000;

export interface PlaceJustLeftProps {
  /** A place's card is open and takes the room. */
  placeOpen: boolean;
  /** Where the keyboard goes on once the offer is gone. */
  next: RefObject<HTMLElement | null>;
  /** Whether there is an offer now. */
  onOffer: (offered: boolean) => void;
}

/**
 * Offers to share the place that the driver has just left: nobody knows better that it is free. It stands
 * where the record's card was. The record does not say what kind of place it was, and it can be the driver's
 * own, so this only waits: no dialog, and it goes away by itself.
 */
export function PlaceJustLeft({ placeOpen, next, onOffer }: PlaceJustLeftProps) {
  const { t } = useTranslation('common');
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const place = usePlaceJustLeft();
  // One that was over before this came to the page is not shown, not even for a moment.
  const [since] = useState(() => Date.now());
  const offered = place !== null && since - place.leftAt < PLACE_JUST_LEFT_MS;
  const card = useRef<HTMLDivElement>(null);
  const titleId = useId();
  const textId = useId();

  // Before the browser paints: "I parked" has the size it keeps beside the offer from the start.
  useLayoutEffect(() => onOffer(offered), [offered, onOffer]);

  const end = useCallback(() => {
    // The focus would go with the card.
    if (card.current?.contains(document.activeElement)) next.current?.focus();
    forgetPlaceJustLeft(queryClient);
  }, [next, queryClient]);

  useEffect(() => {
    if (!place) return undefined;
    // By the clock: a timer for the whole time would stand still while the device sleeps.
    const look = () => {
      if (Date.now() - place.leftAt >= PLACE_JUST_LEFT_MS) end();
    };
    look();
    const timer = window.setInterval(look, LOOK_AT_CLOCK_MS);
    return () => window.clearInterval(timer);
  }, [end, place]);

  return (
    <div
      ref={card}
      role={offered ? 'group' : undefined}
      aria-labelledby={offered ? titleId : undefined}
      aria-describedby={offered ? textId : undefined}
      // The keyboard goes on here from the record's card, as at "I parked" when nothing is offered.
      data-after-parking={(offered && !placeOpen) || undefined}
      tabIndex={offered ? -1 : undefined}
      data-testid="place-just-left"
      className={
        offered
          ? cn(
              'pointer-events-auto animate-fade-in-up rounded-3xl glass-panel p-md shadow-deep ring-1 ring-primary/10',
              'focus:outline-none focus-visible:ring-2 focus-visible:ring-primary',
              placeOpen && 'hidden',
            )
          : 'sr-only'
      }
    >
      {/* Always on the page, for an offer that comes when the keyboard has gone on already: after a lost answer,
          once the history tells how the parking ended. A screen reader says what changes in it. */}
      <div role="status" className="flex items-start gap-md">
        {offered ? (
          <>
            <span
              aria-hidden
              className="relative flex h-10 w-10 shrink-0 items-center justify-center tight:hidden rounded-2xl bg-primary/10 text-primary shadow-sm"
            >
              <Icon name="add_a_photo" className="text-[1.25rem] leading-none" />
            </span>
            <div className="min-w-0 flex-1">
              <p id={titleId} className="m-0 text-body-md font-semibold text-on-surface">
                {t('onDemand:justLeft.title')}
              </p>
              <p id={textId} className="m-0 mt-xs text-label-sm text-on-surface-variant">
                {t('onDemand:justLeft.text')}
              </p>
            </div>
          </>
        ) : null}
      </div>
      {offered ? (
        <div className="mt-md flex flex-wrap gap-sm">
          <Button
            type="button"
            variant="secondary"
            className="min-w-0 flex-1 tight:basis-full"
            // The page reads the place itself: the browser's history would keep it.
            onClick={() => navigate('/upload', { state: { justLeft: true } })}
          >
            {t('onDemand:justLeft.share')}
          </Button>
          <Button type="button" variant="ghost" className="min-w-0 flex-1 tight:basis-full" onClick={end}>
            {t('actions.close')}
          </Button>
        </div>
      ) : null}
    </div>
  );
}
