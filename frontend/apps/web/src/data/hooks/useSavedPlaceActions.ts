import { useMutation, useQueryClient, type QueryKey } from '@tanstack/react-query';
import type { Destination } from '@parkio/types';
import { savedPlaceBodyFromDestination } from '@parkio/validation';
import { useParkioSdk } from '@/app/AppRuntimeContext';
import { placesKeys } from '@/data/keys';

/**
 * Saved places, favourites and recents management (#684), on the user-service endpoints the
 * assistant already reads. Each action refreshes the lists it changes.
 */
export function useSavedPlaceActions() {
  const { placesApi } = useParkioSdk();
  const queryClient = useQueryClient();
  const refresh = (queryKey: QueryKey) => () => queryClient.invalidateQueries({ queryKey });

  return {
    setHome: useMutation({
      mutationFn: (destination: Destination) =>
        placesApi.upsertHome(savedPlaceBodyFromDestination(destination)),
      onSuccess: refresh(placesKeys.savedRoot()),
    }),
    setWork: useMutation({
      mutationFn: (destination: Destination) =>
        placesApi.upsertWork(savedPlaceBodyFromDestination(destination)),
      onSuccess: refresh(placesKeys.savedRoot()),
    }),
    removeSavedPlace: useMutation({
      mutationFn: (id: string) => placesApi.deleteSavedPlace(id),
      onSuccess: refresh(placesKeys.savedRoot()),
    }),
    addFavouriteDestination: useMutation({
      mutationFn: (destination: Destination) =>
        placesApi.addFavouriteDestination(savedPlaceBodyFromDestination(destination)),
      onSuccess: refresh(placesKeys.favouriteDestinations()),
    }),
    removeFavouriteDestination: useMutation({
      mutationFn: (id: string) => placesApi.deleteFavouriteDestination(id),
      onSuccess: refresh(placesKeys.favouriteDestinations()),
    }),
    addFavouriteParking: useMutation({
      mutationFn: (facilityId: string) =>
        placesApi.addFavouriteParking({ targetKind: 'MUNICIPAL_FACILITY', targetId: facilityId }),
      onSuccess: refresh(placesKeys.favouriteParking()),
    }),
    removeFavouriteParking: useMutation({
      mutationFn: (facilityId: string) => placesApi.removeFavouriteParking(facilityId),
      onSuccess: refresh(placesKeys.favouriteParking()),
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
