import { useMutation, useQueryClient, type QueryKey } from '@tanstack/react-query';
import type { Destination, DestinationSearchItem } from '@parkio/types';
import { homeOrWorkBodyFromItem, savedPlaceBodyFromDestination } from '@parkio/validation';
import { useParkioSdk } from '@/app/AppRuntimeContext';
import { meKeys, placesKeys } from '@/data/keys';
import { savedPlaceFailure } from './savedPlaceFailure';

/**
 * Saved places, favourites and recents management (#684), on the user-service endpoints the
 * assistant already reads. Each action refreshes the lists it changes. user-service copies home
 * into Smart Return and turns Smart Return off when home is removed, so home changes refresh
 * Smart Return too. A delete that finds the row gone refreshes its list, so the stale row leaves.
 * Each is under way until its lists are up to date.
 */
export function useSavedPlaceActions() {
  const { placesApi } = useParkioSdk();
  const queryClient = useQueryClient();
  const refresh =
    (...queryKeys: QueryKey[]) =>
    () =>
      Promise.all(queryKeys.map((queryKey) => queryClient.invalidateQueries({ queryKey })));
  const refreshIfGone = (queryKey: QueryKey) => async (error: unknown) => {
    if (savedPlaceFailure(error) === 'alreadyGone') await queryClient.invalidateQueries({ queryKey });
  };

  return {
    setHome: useMutation({
      mutationFn: (item: DestinationSearchItem) => placesApi.upsertHome(homeOrWorkBodyFromItem(item)),
      onSuccess: refresh(placesKeys.savedRoot(), meKeys.smartReturn()),
    }),
    setWork: useMutation({
      mutationFn: (item: DestinationSearchItem) => placesApi.upsertWork(homeOrWorkBodyFromItem(item)),
      onSuccess: refresh(placesKeys.savedRoot()),
    }),
    removeSavedPlace: useMutation({
      mutationFn: (id: string) => placesApi.deleteSavedPlace(id),
      onSuccess: refresh(placesKeys.savedRoot(), meKeys.smartReturn()),
      onError: refreshIfGone(placesKeys.savedRoot()),
    }),
    addFavouriteDestination: useMutation({
      mutationFn: (destination: Destination) =>
        placesApi.addFavouriteDestination(savedPlaceBodyFromDestination(destination)),
      onSuccess: refresh(placesKeys.favouriteDestinations()),
    }),
    removeFavouriteDestination: useMutation({
      mutationFn: (id: string) => placesApi.deleteFavouriteDestination(id),
      onSuccess: refresh(placesKeys.favouriteDestinations()),
      onError: refreshIfGone(placesKeys.favouriteDestinations()),
    }),
    addFavouriteParking: useMutation({
      mutationFn: (facilityId: string) =>
        placesApi.addFavouriteParking({ targetKind: 'MUNICIPAL_FACILITY', targetId: facilityId }),
      onSuccess: refresh(placesKeys.favouriteParking()),
    }),
    removeFavouriteParking: useMutation({
      mutationFn: (facilityId: string) => placesApi.removeFavouriteParking(facilityId),
      onSuccess: refresh(placesKeys.favouriteParking()),
      onError: refreshIfGone(placesKeys.favouriteParking()),
    }),
    clearRecentDestinations: useMutation({
      mutationFn: () => placesApi.clearRecentDestinations(),
      onSuccess: refresh(placesKeys.recentDestinations()),
    }),
    clearRecentParking: useMutation({
      mutationFn: () => placesApi.clearRecentParking(),
      onSuccess: refresh(placesKeys.recentParking()),
    }),
  };
}
