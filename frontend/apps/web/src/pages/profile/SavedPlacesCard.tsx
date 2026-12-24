import type { SavedPlace } from '@parkio/types';
import { Button } from '@parkio/ui';
import { useQueries, useQuery, type UseMutationResult } from '@tanstack/react-query';
import { resolveHomePlace, resolveWorkPlace, savedPlaceTitle } from '@parkio/validation';
import { useRef, useState, type ReactNode, type Ref, type RefObject } from 'react';
import { useTranslation } from 'react-i18next';
import { useParkioSdk } from '@/app/AppRuntimeContext';
import { ConfirmDialog } from '@/components/ConfirmDialog';
import { SettingsSectionCard } from '@/components/product/SettingsSectionCard';
import { frontendConfig } from '@/config/env';
import { savedPlaceFailure } from '@/data/hooks/savedPlaceFailure';
import { useSavedPlaceActions } from '@/data/hooks/useSavedPlaceActions';
import { municipalFacilityDetailQueryOptions } from '@/data/query-options/parking';
import {
  favouriteDestinationsQueryOptions,
  favouriteParkingQueryOptions,
  recentDestinationsQueryOptions,
  recentParkingQueryOptions,
  savedPlacesQueryOptions,
} from '@/data/query-options/places';
import { DestinationSearchPanel } from '@/features/smart-parking-assistant/DestinationSearchPanel';
import { focusWhenReady } from './focusWhenReady';

type Picker = 'HOME' | 'WORK' | 'FAVOURITE' | null;
type Confirm =
  | { kind: 'removeHome'; place: SavedPlace }
  | { kind: 'removeWork'; place: SavedPlace }
  | { kind: 'clearRecentDestinations' }
  | { kind: 'clearRecentParking' }
  | null;
type Feedback = { tone: 'success' | 'error'; message: string } | null;

/** Facility detail reads in flight at once: the gateway allows bursts of 20 (#684 review). */
export const FACILITY_LOOKUPS_AT_ONCE = 4;

const FAILURE_COPY = {
  favouriteLimit: 'savedPlaces.favouriteLimit',
  alreadyGone: 'savedPlaces.alreadyGone',
  failed: 'savedPlaces.failed',
} as const;

function Row({ title, subtitle, actions }: { title: string; subtitle?: string | null; actions: ReactNode }) {
  return (
    <li className="flex flex-wrap items-center justify-between gap-sm py-sm">
      <div className="min-w-0">
        <p className="m-0 break-words text-body-md font-medium text-on-surface">{title}</p>
        {subtitle ? <p className="m-0 text-label-sm text-on-surface-variant">{subtitle}</p> : null}
      </div>
      <div className="flex flex-wrap gap-xs">{actions}</div>
    </li>
  );
}

function Heading({ children, ref }: { children: ReactNode; ref?: Ref<HTMLHeadingElement> }) {
  return (
    <h3 ref={ref} className="m-0 mt-md text-label-md font-semibold text-on-surface-variant">
      {children}
    </h3>
  );
}

/** A list that did not load says so and can be loaded again, instead of looking empty. */
function LoadFailed({ onRetry, retrying }: { onRetry: () => void; retrying: boolean }) {
  const { t } = useTranslation('settings');
  return (
    <div className="flex flex-wrap items-center gap-sm">
      <p className="m-0 text-label-sm text-error">{t('savedPlaces.loadFailed')}</p>
      <Button type="button" variant="outline" busy={retrying} onClick={onRetry}>
        {t('savedPlaces.retry')}
      </Button>
    </div>
  );
}

/**
 * Saved places (#684): set or remove home and work, add and remove favourite places, remove
 * favourite parking, and clear recent places, on the endpoints the assistant reads. Removals and
 * clearing ask first, as parking history does.
 */
export function SavedPlacesCard({
  smartReturnEnabled = frontendConfig.features.smartReturn,
}: {
  smartReturnEnabled?: boolean;
}) {
  const { t } = useTranslation('settings');
  const sdk = useParkioSdk();
  const actions = useSavedPlaceActions();
  const saved = useQuery(savedPlacesQueryOptions(sdk.placesApi));
  const favourites = useQuery(favouriteDestinationsQueryOptions(sdk.placesApi));
  const favouriteParking = useQuery(favouriteParkingQueryOptions(sdk.placesApi));
  const recentDestinations = useQuery(recentDestinationsQueryOptions(sdk.placesApi));
  const recentParking = useQuery(recentParkingQueryOptions(sdk.placesApi));
  // Only the reads within FACILITY_LOOKUPS_AT_ONCE of the first unfinished one run, so at most
  // that many are in flight.
  const [firstUnfinished, setFirstUnfinished] = useState(0);
  const facilities = useQueries({
    queries: (favouriteParking.data ?? []).map((favourite, index) => ({
      ...municipalFacilityDetailQueryOptions(sdk, favourite.targetId),
      retry: false,
      enabled: index < firstUnfinished + FACILITY_LOOKUPS_AT_ONCE,
    })),
  });
  const pendingAt = facilities.findIndex((query) => query.isPending);
  const nextFirstUnfinished = pendingAt === -1 ? facilities.length : pendingAt;
  // Moves the window as reads finish; React re-renders before committing (no effect needed).
  if (nextFirstUnfinished !== firstUnfinished) setFirstUnfinished(nextFirstUnfinished);
  const [picker, setPicker] = useState<Picker>(null);
  const [confirm, setConfirm] = useState<Confirm>(null);
  // One message at a time: a new action clears the last one, success and failure never show together.
  const [feedback, setFeedback] = useState<Feedback>(null);
  const setHomeRef = useRef<HTMLButtonElement>(null);
  const setWorkRef = useRef<HTMLButtonElement>(null);
  const addFavouriteRef = useRef<HTMLButtonElement>(null);
  const favouriteParkingRef = useRef<HTMLHeadingElement>(null);

  /** `next` takes the keyboard when the pressed button goes with what it removed. */
  function run<TVariables>(
    mutation: UseMutationResult<unknown, unknown, TVariables>,
    variables: TVariables,
    successKey: string,
    next?: () => HTMLElement | null,
  ) {
    setFeedback(null);
    mutation.mutate(variables, {
      onSuccess: () => setFeedback({ tone: 'success', message: t(successKey) }),
      onError: (error) => setFeedback({ tone: 'error', message: t(FAILURE_COPY[savedPlaceFailure(error)]) }),
      onSettled: () => {
        if (next) focusWhenReady(next, { onlyIfLost: true });
      },
    });
  }

  /** The keyboard goes on with the row that moves up, else with the one before it, and with `rest` after the last. */
  function removeFavourite(
    pressed: HTMLButtonElement,
    mutation: UseMutationResult<unknown, unknown, string>,
    id: string,
    rest: RefObject<HTMLElement | null>,
  ) {
    const row = pressed.closest('li');
    const neighbour = (row?.nextElementSibling ?? row?.previousElementSibling)?.querySelector('button');
    run(mutation, id, 'savedPlaces.favouriteRemoved', () => (neighbour?.isConnected ? neighbour : rest.current));
  }

  // The search goes away with its answer, and the keyboard goes back to the button that opened it.
  const openerRef = useRef<HTMLButtonElement>(null);
  const openPicker = (kind: Picker, opener: HTMLButtonElement) => {
    openerRef.current = opener;
    setPicker(kind);
  };
  const closePicker = () => {
    setPicker(null);
    focusWhenReady(() => openerRef.current, { onlyIfLost: true });
  };

  const home = resolveHomePlace(saved.data);
  const work = resolveWorkPlace(saved.data);
  const names = { HOME: t('savedPlaces.home'), WORK: t('savedPlaces.work') };

  const savedPlaceRow = (kind: 'HOME' | 'WORK', place: SavedPlace | null) => (
    <Row
      title={names[kind]}
      subtitle={
        saved.isPending
          ? t('savedPlaces.loading')
          : saved.isError
            ? t('savedPlaces.loadFailed')
            : place
              ? place.subtitle
                ? `${savedPlaceTitle(place, names)} · ${place.subtitle}`
                : savedPlaceTitle(place, names)
              : t('savedPlaces.notSet')
      }
      actions={
        saved.isError ? (
          <Button type="button" variant="outline" onClick={() => void saved.refetch()}>
            {t('savedPlaces.retry')}
          </Button>
        ) : (
          <>
            <Button
              ref={kind === 'HOME' ? setHomeRef : setWorkRef}
              type="button"
              variant="outline"
              disabled={!saved.isSuccess}
              onClick={(event) => openPicker(kind, event.currentTarget)}
              data-testid={`saved-places-set-${kind.toLowerCase()}`}
            >
              {t(place ? 'savedPlaces.change' : 'savedPlaces.set')}
            </Button>
            {place ? (
              <Button
                type="button"
                variant="ghost"
                busy={actions.removeSavedPlace.isPending}
                aria-label={t(kind === 'HOME' ? 'savedPlaces.removeHome' : 'savedPlaces.removeWork')}
                onClick={() => setConfirm({ kind: kind === 'HOME' ? 'removeHome' : 'removeWork', place })}
              >
                {t('savedPlaces.remove')}
              </Button>
            ) : null}
          </>
        )
      }
    />
  );

  const confirmCopy = (current: NonNullable<Confirm>) => {
    switch (current.kind) {
      case 'removeHome':
        return {
          title: t('savedPlaces.confirmRemoveHome'),
          body: smartReturnEnabled ? t('savedPlaces.confirmRemoveHomeSmartReturn') : null,
          action: t('savedPlaces.remove'),
        };
      case 'removeWork':
        return { title: t('savedPlaces.confirmRemoveWork'), body: null, action: t('savedPlaces.remove') };
      case 'clearRecentDestinations':
        return { title: t('savedPlaces.confirmClearRecentDestinations'), body: null, action: t('savedPlaces.clear') };
      case 'clearRecentParking':
        return { title: t('savedPlaces.confirmClearRecentParking'), body: null, action: t('savedPlaces.clear') };
    }
  };

  const onConfirm = (current: NonNullable<Confirm>) => {
    setConfirm(null);
    if (current.kind === 'removeHome' || current.kind === 'removeWork') {
      run(
        actions.removeSavedPlace,
        current.place.id,
        current.kind === 'removeHome' ? 'savedPlaces.homeRemoved' : 'savedPlaces.workRemoved',
        () => (current.kind === 'removeHome' ? setHomeRef : setWorkRef).current,
      );
    } else if (current.kind === 'clearRecentDestinations') {
      run(actions.clearRecentDestinations, undefined, 'savedPlaces.recentDestinationsCleared');
    } else {
      run(actions.clearRecentParking, undefined, 'savedPlaces.recentParkingCleared');
    }
  };

  const confirmView = confirm ? confirmCopy(confirm) : null;

  return (
    <SettingsSectionCard title={t('savedPlaces.title')} icon="bookmark" description={t('savedPlaces.description')}>
      <ul className="m-0 list-none divide-y divide-outline-variant/20 p-0">
        {savedPlaceRow('HOME', home)}
        {savedPlaceRow('WORK', work)}
      </ul>

      {picker ? (
        <DestinationSearchPanel
          open
          purpose={t(
            picker === 'HOME'
              ? 'savedPlaces.pickHome'
              : picker === 'WORK'
                ? 'savedPlaces.pickWork'
                : 'savedPlaces.pickFavourite',
          )}
          onClose={closePicker}
          onSelect={(item) => {
            const kind = picker;
            closePicker();
            if (kind === 'HOME') run(actions.setHome, item, 'savedPlaces.homeSaved');
            else if (kind === 'WORK') run(actions.setWork, item, 'savedPlaces.workSaved');
            else run(actions.addFavouriteDestination, item.destination, 'savedPlaces.favouriteAdded');
          }}
        />
      ) : null}

      <ConfirmDialog
        open={confirm !== null}
        title={confirmView?.title ?? ''}
        description={confirmView?.body ?? null}
        cancelLabel={t('savedPlaces.cancel')}
        confirmLabel={confirmView?.action ?? ''}
        confirmVariant="destructive"
        onCancel={() => setConfirm(null)}
        onConfirm={() => {
          if (confirm) onConfirm(confirm);
        }}
      />

      <Heading>{t('savedPlaces.favourites')}</Heading>
      <ul className="m-0 list-none divide-y divide-outline-variant/20 p-0" data-testid="saved-places-favourites">
        {(favourites.data ?? []).map((favourite) => (
          <Row
            key={favourite.id}
            title={favourite.label}
            subtitle={favourite.subtitle}
            actions={
              <Button
                type="button"
                variant="ghost"
                aria-label={t('savedPlaces.removeFavourite', { label: favourite.label })}
                busy={actions.removeFavouriteDestination.isPending}
                onClick={(event) =>
                  removeFavourite(
                    event.currentTarget,
                    actions.removeFavouriteDestination,
                    favourite.id,
                    addFavouriteRef,
                  )
                }
              >
                {t('savedPlaces.remove')}
              </Button>
            }
          />
        ))}
      </ul>
      {favourites.isSuccess && favourites.data.length === 0 ? (
        <p className="m-0 text-label-sm text-on-surface-variant">{t('savedPlaces.favouritesEmpty')}</p>
      ) : null}
      {favourites.isError ? (
        <LoadFailed onRetry={() => void favourites.refetch()} retrying={favourites.isFetching} />
      ) : null}
      <div className="mt-xs">
        <Button
          ref={addFavouriteRef}
          type="button"
          variant="outline"
          onClick={(event) => openPicker('FAVOURITE', event.currentTarget)}
        >
          {t('savedPlaces.addFavourite')}
        </Button>
      </div>

      <Heading ref={favouriteParkingRef}>{t('savedPlaces.favouriteParking')}</Heading>
      <ul className="m-0 list-none divide-y divide-outline-variant/20 p-0" data-testid="saved-places-favourite-parking">
        {(favouriteParking.data ?? []).map((favourite, index) => {
          const facility = facilities[index]?.data;
          const name = facility?.displayName ?? facility?.operatorName ?? t('savedPlaces.parkingFallback');
          return (
            <Row
              key={favourite.id}
              title={name}
              subtitle={facility?.addressText ?? null}
              actions={
                <Button
                  type="button"
                  variant="ghost"
                  aria-label={t('savedPlaces.removeFavourite', { label: name })}
                  busy={actions.removeFavouriteParking.isPending}
                  onClick={(event) =>
                    removeFavourite(
                      event.currentTarget,
                      actions.removeFavouriteParking,
                      favourite.targetId,
                      favouriteParkingRef,
                    )
                  }
                >
                  {t('savedPlaces.remove')}
                </Button>
              }
            />
          );
        })}
      </ul>
      {favouriteParking.isError ? (
        <LoadFailed onRetry={() => void favouriteParking.refetch()} retrying={favouriteParking.isFetching} />
      ) : null}
      <p className="m-0 text-label-sm text-on-surface-variant">{t('savedPlaces.favouriteParkingHint')}</p>

      <Heading>{t('savedPlaces.recents')}</Heading>
      {/* A count is printed only once its list has loaded. An empty list does not make its button `disabled`:
          the one that has just cleared it has the focus. */}
      <div className="mt-xs flex flex-wrap gap-xs">
        {recentDestinations.isSuccess ? (
          <Button
            type="button"
            variant="outline"
            aria-disabled={recentDestinations.data.length === 0}
            busy={actions.clearRecentDestinations.isPending}
            onClick={() => setConfirm({ kind: 'clearRecentDestinations' })}
          >
            {t('savedPlaces.clearRecentDestinations', { count: recentDestinations.data.length })}
          </Button>
        ) : null}
        {recentParking.isSuccess ? (
          <Button
            type="button"
            variant="outline"
            aria-disabled={recentParking.data.length === 0}
            busy={actions.clearRecentParking.isPending}
            onClick={() => setConfirm({ kind: 'clearRecentParking' })}
          >
            {t('savedPlaces.clearRecentParking', { count: recentParking.data.length })}
          </Button>
        ) : null}
      </div>
      {recentDestinations.isError || recentParking.isError ? (
        <LoadFailed
          onRetry={() => {
            if (recentDestinations.isError) void recentDestinations.refetch();
            if (recentParking.isError) void recentParking.refetch();
          }}
          retrying={recentDestinations.isFetching || recentParking.isFetching}
        />
      ) : null}

      {feedback?.tone === 'error' ? (
        <p role="alert" className="m-0 mt-sm text-label-sm text-error">
          {feedback.message}
        </p>
      ) : null}
      <p role="status" className="m-0 mt-sm text-label-sm text-on-surface-variant empty:sr-only">
        {feedback?.tone === 'success' ? feedback.message : ''}
      </p>
    </SettingsSectionCard>
  );
}
