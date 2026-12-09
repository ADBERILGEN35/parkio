import type {
  ConfirmRecentDestinationRequest,
  Destination,
  FavouriteDestination,
  FavouriteDestinationListResponse,
  FavouriteParking,
  FavouriteParkingListResponse,
  FavouriteParkingStatusResponse,
  CreateCustomSavedPlaceRequest,
  CreateFavouriteDestinationRequest,
  CreateFavouriteParkingRequest,
  RecentDestination,
  RecentDestinationListResponse,
  RecentParking,
  RecentParkingListResponse,
  RecordRecentParkingRequest,
  SavedPlace,
  SavedPlaceListResponse,
  UpdateFavouriteDestinationRequest,
  UpsertSavedPlaceRequest,
} from '@parkio/types';
import {
  confirmRecentDestinationRequestSchema,
  createCustomSavedPlaceRequestSchema,
  createFavouriteDestinationRequestSchema,
  createFavouriteParkingRequestSchema,
  favouriteDestinationListResponseSchema,
  favouriteDestinationSchema,
  favouriteParkingListResponseSchema,
  favouriteParkingSchema,
  favouriteParkingStatusResponseSchema,
  recentDestinationListResponseSchema,
  recentDestinationSchema,
  recentParkingListResponseSchema,
  recentParkingSchema,
  recordRecentParkingRequestSchema,
  savedPlaceListResponseSchema,
  savedPlaceSchema,
  updateFavouriteDestinationRequestSchema,
  upsertSavedPlaceRequestSchema,
} from '@parkio/validation';
import { ContractValidationError } from './errors';
import type { ObservabilityPorts } from './observability';
import { parseResponse } from './response-contract';
import type { AxiosInstance } from 'axios';

type ContractSchema<T> = {
  safeParse(
    data: unknown,
  ): { success: true; data: T } | { success: false; error: unknown };
};

function parseContract<T>(schema: ContractSchema<T>, data: unknown): T {
  const parsed = schema.safeParse(data);
  if (!parsed.success) {
    throw new ContractValidationError();
  }
  return parsed.data;
}

function toConfirmBody(destination: Destination): ConfirmRecentDestinationRequest {
  return {
    label: destination.label,
    latitude: destination.latitude,
    longitude: destination.longitude,
    source: destination.source,
    placeIdentity: destination.placeIdentity
      ? {
          provider: destination.placeIdentity.provider,
          providerPlaceId: destination.placeIdentity.providerPlaceId,
        }
      : null,
    subtitle: destination.subtitle ?? null,
  };
}

/**
 * Places / Saved / Favourites / Recents client (WP-SPA-03/04/07).
 * Routes under `/api/v1/places/**` via gateway → user-service.
 */
export function createPlacesApi(client: AxiosInstance, observability?: ObservabilityPorts) {
  const answer = (contract: string) => ({ contract: `places.${contract}`, observability });

  return {
    listSavedPlaces(signal?: AbortSignal): Promise<SavedPlace[]> {
      return client
        .get<SavedPlaceListResponse>('/places/saved', { signal })
        .then(
          (r) =>
            parseResponse(
              savedPlaceListResponseSchema,
              r.data,
              answer('savedPlaceListResponse'),
            ).items,
        );
    },

    upsertHome(body: UpsertSavedPlaceRequest, signal?: AbortSignal): Promise<SavedPlace> {
      parseContract(upsertSavedPlaceRequestSchema, body);
      return client
        .put<SavedPlace>('/places/saved/home', body, { signal })
        .then((r) => parseResponse(savedPlaceSchema, r.data, answer('savedPlace')));
    },

    upsertWork(body: UpsertSavedPlaceRequest, signal?: AbortSignal): Promise<SavedPlace> {
      parseContract(upsertSavedPlaceRequestSchema, body);
      return client
        .put<SavedPlace>('/places/saved/work', body, { signal })
        .then((r) => parseResponse(savedPlaceSchema, r.data, answer('savedPlace')));
    },

    /** Removes a saved place — home, work or custom — by its id (#684). */
    deleteSavedPlace(id: string, signal?: AbortSignal): Promise<void> {
      return client
        .delete(`/places/saved/${encodeURIComponent(id)}`, { signal })
        .then(() => undefined);
    },

    createCustomSavedPlace(
      body: CreateCustomSavedPlaceRequest,
      signal?: AbortSignal,
    ): Promise<SavedPlace> {
      parseContract(createCustomSavedPlaceRequestSchema, body);
      return client
        .post<SavedPlace>('/places/saved', body, { signal })
        .then((r) => parseResponse(savedPlaceSchema, r.data, answer('savedPlace')));
    },

    listFavouriteParking(signal?: AbortSignal): Promise<FavouriteParking[]> {
      return client
        .get<FavouriteParkingListResponse>('/places/favourites/parking', { signal })
        .then(
          (r) =>
            parseResponse(
              favouriteParkingListResponseSchema,
              r.data,
              answer('favouriteParkingListResponse'),
            ).items,
        );
    },

    addFavouriteParking(
      body: CreateFavouriteParkingRequest,
      signal?: AbortSignal,
    ): Promise<FavouriteParking> {
      parseContract(createFavouriteParkingRequestSchema, body);
      return client
        .post<FavouriteParking>('/places/favourites/parking', body, { signal })
        .then((r) => parseResponse(favouriteParkingSchema, r.data, answer('favouriteParking')));
    },

    /** Removes a favourite parking facility by the facility's id (#684). */
    removeFavouriteParking(targetId: string, signal?: AbortSignal): Promise<void> {
      return client
        .delete(`/places/favourites/parking/${encodeURIComponent(targetId)}`, { signal })
        .then(() => undefined);
    },

    favouriteParkingStatus(
      targetIds: string[],
      signal?: AbortSignal,
    ): Promise<FavouriteParkingStatusResponse> {
      return client
        .get<FavouriteParkingStatusResponse>('/places/favourites/parking/status', {
          params: { targetIds },
          // Spring binds `@RequestParam List<UUID> targetIds` from `targetIds=a&targetIds=b`;
          // axios's default `targetIds[]=` binds nothing (#684, CON-05).
          paramsSerializer: { indexes: null },
          signal,
        })
        .then((r) =>
          parseResponse(
            favouriteParkingStatusResponseSchema,
            r.data,
            answer('favouriteParkingStatusResponse'),
          ),
        );
    },

    listFavouriteDestinations(signal?: AbortSignal): Promise<FavouriteDestination[]> {
      return client
        .get<FavouriteDestinationListResponse>('/places/favourites/destinations', { signal })
        .then(
          (r) =>
            parseResponse(
              favouriteDestinationListResponseSchema,
              r.data,
              answer('favouriteDestinationListResponse'),
            ).items,
        );
    },

    addFavouriteDestination(
      body: CreateFavouriteDestinationRequest,
      signal?: AbortSignal,
    ): Promise<FavouriteDestination> {
      parseContract(createFavouriteDestinationRequestSchema, body);
      return client
        .post<FavouriteDestination>('/places/favourites/destinations', body, { signal })
        .then((r) =>
          parseResponse(favouriteDestinationSchema, r.data, answer('favouriteDestination')),
        );
    },

    updateFavouriteDestination(
      id: string,
      body: UpdateFavouriteDestinationRequest,
      signal?: AbortSignal,
    ): Promise<FavouriteDestination> {
      parseContract(updateFavouriteDestinationRequestSchema, body);
      return client
        .put<FavouriteDestination>(`/places/favourites/destinations/${id}`, body, { signal })
        .then((r) =>
          parseResponse(favouriteDestinationSchema, r.data, answer('favouriteDestination')),
        );
    },

    /** Removes a favourite destination by id (#684). */
    deleteFavouriteDestination(id: string, signal?: AbortSignal): Promise<void> {
      return client
        .delete(`/places/favourites/destinations/${encodeURIComponent(id)}`, { signal })
        .then(() => undefined);
    },

    listRecentDestinations(signal?: AbortSignal): Promise<RecentDestination[]> {
      return client
        .get<RecentDestinationListResponse>('/places/recents/destinations', { signal })
        .then(
          (r) =>
            parseResponse(
              recentDestinationListResponseSchema,
              r.data,
              answer('recentDestinationListResponse'),
            ).items,
        );
    },

    /**
     * Explicit destination confirmation → upsert recent destination.
     * Does not call recommendations; clients call ParkingApi.recommendParking separately.
     */
    confirmRecentDestination(
      destination: Destination,
      signal?: AbortSignal,
    ): Promise<RecentDestination> {
      const body = toConfirmBody(destination);
      parseContract(confirmRecentDestinationRequestSchema, body);
      return client
        .post<RecentDestination>('/places/recents/destinations', body, { signal })
        .then((r) => parseResponse(recentDestinationSchema, r.data, answer('recentDestination')));
    },

    deleteRecentDestination(id: string, signal?: AbortSignal): Promise<void> {
      return client.delete(`/places/recents/destinations/${id}`, { signal }).then(() => undefined);
    },

    clearRecentDestinations(signal?: AbortSignal): Promise<void> {
      return client.delete('/places/recents/destinations', { signal }).then(() => undefined);
    },

    listRecentParking(signal?: AbortSignal): Promise<RecentParking[]> {
      return client
        .get<RecentParkingListResponse>('/places/recents/parking', { signal })
        .then(
          (r) =>
            parseResponse(
              recentParkingListResponseSchema,
              r.data,
              answer('recentParkingListResponse'),
            ).items,
        );
    },

    recordRecentParking(
      request: RecordRecentParkingRequest,
      signal?: AbortSignal,
    ): Promise<RecentParking> {
      parseContract(recordRecentParkingRequestSchema, request);
      return client
        .post<RecentParking>('/places/recents/parking', request, { signal })
        .then((r) => parseResponse(recentParkingSchema, r.data, answer('recentParking')));
    },

    deleteRecentParking(id: string, signal?: AbortSignal): Promise<void> {
      return client.delete(`/places/recents/parking/${id}`, { signal }).then(() => undefined);
    },

    clearRecentParking(signal?: AbortSignal): Promise<void> {
      return client.delete('/places/recents/parking', { signal }).then(() => undefined);
    },
  };
}

export type PlacesApi = ReturnType<typeof createPlacesApi>;
