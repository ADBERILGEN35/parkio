import type { SavedPlace } from '@parkio/types';
import { Button } from '@parkio/ui';
import { useQueries, useQuery } from '@tanstack/react-query';
import { resolveHomePlace, resolveWorkPlace } from '@parkio/validation';
import { useState, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { useParkioSdk } from '@/app/AppRuntimeContext';
import { SettingsSectionCard } from '@/components/product/SettingsSectionCard';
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

type Picker = 'HOME' | 'WORK' | 'FAVOURITE' | null;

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

function Heading({ children }: { children: ReactNode }) {
  return <h3 className="m-0 mt-md text-label-md font-semibold text-on-surface-variant">{children}</h3>;
}

/**
 * Saved places (#684): set or remove home and work, add and remove favourite places, remove
 * favourite parking, and clear recent places, on the endpoints the assistant reads.
 */
export function SavedPlacesCard() {
  const { t } = useTranslation('settings');
  const sdk = useParkioSdk();
  const actions = useSavedPlaceActions();
  const saved = useQuery(savedPlacesQueryOptions(sdk.placesApi));
  const favourites = useQuery(favouriteDestinationsQueryOptions(sdk.placesApi));
  const favouriteParking = useQuery(favouriteParkingQueryOptions(sdk.placesApi));
  const recentDestinations = useQuery(recentDestinationsQueryOptions(sdk.placesApi));
  const recentParking = useQuery(recentParkingQueryOptions(sdk.placesApi));
  const facilities = useQueries({
    queries: (favouriteParking.data ?? []).map((favourite) => ({
      ...municipalFacilityDetailQueryOptions(sdk, favourite.targetId),
      retry: false,
    })),
  });
  const [picker, setPicker] = useState<Picker>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const anyFailed = Object.values(actions).some((mutation) => mutation.isError);
  const done = (message: string) => () => setNotice(message);
  const home = resolveHomePlace(saved.data);
  const work = resolveWorkPlace(saved.data);

  const savedPlaceRow = (kind: 'HOME' | 'WORK', place: SavedPlace | null) => (
    <Row
      title={t(kind === 'HOME' ? 'savedPlaces.home' : 'savedPlaces.work')}
      subtitle={place ? (place.subtitle ? `${place.label} · ${place.subtitle}` : place.label) : t('savedPlaces.notSet')}
      actions={
        <>
          <Button
            type="button"
            variant="outline"
            onClick={() => setPicker(kind)}
            data-testid={`saved-places-set-${kind.toLowerCase()}`}
          >
            {t(place ? 'savedPlaces.change' : 'savedPlaces.set')}
          </Button>
          {place ? (
            <Button
              type="button"
              variant="ghost"
              disabled={actions.removeSavedPlace.isPending}
              aria-label={t(kind === 'HOME' ? 'savedPlaces.removeHome' : 'savedPlaces.removeWork')}
              onClick={() =>
                actions.removeSavedPlace.mutate(place.id, {
                  onSuccess: done(t(kind === 'HOME' ? 'savedPlaces.homeRemoved' : 'savedPlaces.workRemoved')),
                })
              }
            >
              {t('savedPlaces.remove')}
            </Button>
          ) : null}
        </>
      }
    />
  );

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
          onClose={() => setPicker(null)}
          onSelect={(item) => {
            const kind = picker;
            const mutation =
              kind === 'HOME' ? actions.setHome : kind === 'WORK' ? actions.setWork : actions.addFavouriteDestination;
            mutation.mutate(item.destination, {
              onSuccess: () => {
                setPicker(null);
                setNotice(
                  t(
                    kind === 'HOME'
                      ? 'savedPlaces.homeSaved'
                      : kind === 'WORK'
                        ? 'savedPlaces.workSaved'
                        : 'savedPlaces.favouriteAdded',
                  ),
                );
              },
            });
          }}
        />
      ) : null}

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
                disabled={actions.removeFavouriteDestination.isPending}
                onClick={() =>
                  actions.removeFavouriteDestination.mutate(favourite.id, {
                    onSuccess: done(t('savedPlaces.favouriteRemoved')),
                  })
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
      <div className="mt-xs">
        <Button type="button" variant="outline" onClick={() => setPicker('FAVOURITE')}>
          {t('savedPlaces.addFavourite')}
        </Button>
      </div>

      <Heading>{t('savedPlaces.favouriteParking')}</Heading>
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
                  disabled={actions.removeFavouriteParking.isPending}
                  onClick={() =>
                    actions.removeFavouriteParking.mutate(favourite.targetId, {
                      onSuccess: done(t('savedPlaces.favouriteRemoved')),
                    })
                  }
                >
                  {t('savedPlaces.remove')}
                </Button>
              }
            />
          );
        })}
      </ul>
      <p className="m-0 text-label-sm text-on-surface-variant">{t('savedPlaces.favouriteParkingHint')}</p>

      <Heading>{t('savedPlaces.recents')}</Heading>
      <div className="mt-xs flex flex-wrap gap-xs">
        <Button
          type="button"
          variant="outline"
          disabled={!recentDestinations.data?.length || actions.clearRecentDestinations.isPending}
          onClick={() =>
            actions.clearRecentDestinations.mutate(undefined, {
              onSuccess: done(t('savedPlaces.recentDestinationsCleared')),
            })
          }
        >
          {t('savedPlaces.clearRecentDestinations', { count: recentDestinations.data?.length ?? 0 })}
        </Button>
        <Button
          type="button"
          variant="outline"
          disabled={!recentParking.data?.length || actions.clearRecentParking.isPending}
          onClick={() =>
            actions.clearRecentParking.mutate(undefined, {
              onSuccess: done(t('savedPlaces.recentParkingCleared')),
            })
          }
        >
          {t('savedPlaces.clearRecentParking', { count: recentParking.data?.length ?? 0 })}
        </Button>
      </div>

      {anyFailed ? (
        <p role="alert" className="m-0 mt-sm text-label-sm text-error">
          {t('savedPlaces.failed')}
        </p>
      ) : null}
      <p role="status" className="m-0 mt-sm text-label-sm text-on-surface-variant empty:hidden">
        {notice ?? ''}
      </p>
    </SettingsSectionCard>
  );
}
