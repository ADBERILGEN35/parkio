import { NetworkError, ParkioApiError } from '@parkio/api-client';
import { QueryClient } from '@tanstack/react-query';
import { describe, expect, it, vi } from 'vitest';
import { apiErrorBody } from '@/test/server';
import type { ParkioSdk } from '@/app/sdk';
import { meKeys } from '../keys';
import { myProfileQueryOptions, mySmartReturnQueryOptions } from './me';
import {
  DISCOVERY_REFETCH_INTERVAL_MS,
  mySpotsQueryOptions,
  nearbyMunicipalFacilitiesQueryOptions,
  nearbyRoadsideSegmentsQueryOptions,
  nearbySpotsQueryOptions,
  spotDetailQueryOptions,
  spotMediaUrlStaleTime,
} from './parking';
import { myReportsQueryOptions } from './reports';

function createSdkMock(): ParkioSdk {
  return {
    usersApi: {
      getMyProfile: vi.fn(async () => ({ id: 'p1' })),
      getSmartReturn: vi.fn(async () => ({ enabled: true })),
    },
    parkingApi: {
      getMySpots: vi.fn(async () => []),
      getNearbySpots: vi.fn(async () => []),
      getNearbyRoadsideSegments: vi.fn(async () => []),
      getSpot: vi.fn(async () => ({ id: 's1' })),
      getSpotMediaAccessUrl: vi.fn(async () => ({ accessUrl: 'https://img.test/a' })),
    },
    moderationApi: {
      getMyReports: vi.fn(async () => []),
    },
  } as unknown as ParkioSdk;
}

describe('me and parking query options', () => {
  it('bind canonical keys and call the injected SDK', async () => {
    const sdk = createSdkMock();
    const profile = myProfileQueryOptions(sdk);
    expect(profile.queryKey).toEqual(meKeys.profile());
    const signal = new AbortController().signal;
    await profile.queryFn!({ signal } as never);
    expect(sdk.usersApi.getMyProfile).toHaveBeenCalledWith({ signal });

    const smartReturn = mySmartReturnQueryOptions(sdk);
    await smartReturn.queryFn!({ signal } as never);
    expect(sdk.usersApi.getSmartReturn).toHaveBeenCalledWith({ signal });

    const mySpots = mySpotsQueryOptions(sdk);
    await mySpots.queryFn!({ signal } as never);
    expect(sdk.parkingApi.getMySpots).toHaveBeenCalledWith({ signal, limit: 200 });

    const reports = myReportsQueryOptions(sdk);
    await reports.queryFn!({ signal } as never);
    expect(sdk.moderationApi.getMyReports).toHaveBeenCalledWith({ signal });
  });

  it('passes AbortSignal to nearby parking reads', async () => {
    const sdk = createSdkMock();
    const nearby = nearbySpotsQueryOptions(sdk, { lat: 41, lng: 29, radius: 1000 });
    const signal = new AbortController().signal;
    await nearby.queryFn!({ signal } as never);
    expect(sdk.parkingApi.getNearbySpots).toHaveBeenCalledWith(
      { lat: 41, lng: 29, radius: 1000 },
      signal,
    );
  });

  it('polls nearby community spots and municipal facilities like mobile (#669)', () => {
    const sdk = createSdkMock();
    expect(DISCOVERY_REFETCH_INTERVAL_MS).toBe(30_000);
    const spots = nearbySpotsQueryOptions(sdk, { lat: 41, lng: 29 });
    const facilities = nearbyMunicipalFacilitiesQueryOptions(sdk, {
      lat: 41,
      lng: 29,
      radiusMeters: 5000,
    });
    expect(spots.refetchInterval).toBe(30_000);
    expect(facilities.refetchInterval).toBe(30_000);
    // Polling pauses in a hidden tab (TanStack's default); refetchOnWindowFocus catches up.
    expect(spots.refetchIntervalInBackground).not.toBe(true);
    expect(facilities.refetchIntervalInBackground).not.toBe(true);
  });

  it('does not ask again for roadside segments after the server said they are not published', () => {
    const options = nearbyRoadsideSegmentsQueryOptions(createSdkMock(), {
      lat: 38.42,
      lng: 27.14,
      radiusMeters: 1000,
    } as never);
    const after = (error: unknown) => ({ state: { error } }) as never;
    const notPublished = new ParkioApiError(404, apiErrorBody('NOT_FOUND', 'Not found'));
    for (const refetch of [options.refetchOnWindowFocus, options.refetchOnReconnect, options.refetchOnMount]) {
      expect(typeof refetch).toBe('function');
      expect((refetch as (query: never) => boolean)(after(notPublished))).toBe(false);
      expect((refetch as (query: never) => boolean)(after(null))).toBe(true);
    }
  });

  it('asks once for roadside segments across viewports while they are not published', async () => {
    const sdk = createSdkMock();
    const notPublished = new ParkioApiError(404, apiErrorBody('NOT_FOUND', 'Not found'));
    vi.mocked(sdk.parkingApi.getNearbyRoadsideSegments).mockRejectedValue(notPublished);
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const viewport = (lat: number) =>
      nearbyRoadsideSegmentsQueryOptions(sdk, { lat, lng: 27.14, radiusMeters: 1000 } as never);

    await expect(client.fetchQuery(viewport(38.42))).rejects.toBe(notPublished);
    await expect(client.fetchQuery(viewport(38.43))).rejects.toBe(notPublished);

    expect(sdk.parkingApi.getNearbyRoadsideSegments).toHaveBeenCalledTimes(1);
  });

  it('asks again for roadside segments after a server or connection failure', async () => {
    // Past the memory of an earlier "not published" answer in this file.
    const later = vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 60 * 60_000);
    const sdk = createSdkMock();
    vi.mocked(sdk.parkingApi.getNearbyRoadsideSegments)
      .mockRejectedValueOnce(new ParkioApiError(503, apiErrorBody('SERVICE_UNAVAILABLE', 'Unavailable')))
      .mockRejectedValueOnce(new NetworkError())
      .mockResolvedValueOnce([]);
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const viewport = (lat: number) =>
      nearbyRoadsideSegmentsQueryOptions(sdk, { lat, lng: 27.2, radiusMeters: 1000 } as never);

    await expect(client.fetchQuery(viewport(38.5))).rejects.toBeInstanceOf(ParkioApiError);
    await expect(client.fetchQuery(viewport(38.51))).rejects.toBeInstanceOf(NetworkError);
    await expect(client.fetchQuery(viewport(38.52))).resolves.toEqual([]);

    expect(sdk.parkingApi.getNearbyRoadsideSegments).toHaveBeenCalledTimes(3);
    later.mockRestore();
  });

  it('polls the own-spots list', () => {
    expect(mySpotsQueryOptions(createSdkMock()).refetchInterval).toBe(30_000);
  });

  it('asks for a bounded own-spots list', async () => {
    const sdk = createSdkMock();
    const signal = new AbortController().signal;
    await mySpotsQueryOptions(sdk).queryFn!({ signal } as never);
    expect(sdk.parkingApi.getMySpots).toHaveBeenCalledWith({ signal, limit: 200 });
  });

  it('reuses a signed photo link until shortly before it expires', () => {
    const now = Date.parse('2026-12-09T10:00:00Z');
    expect(spotMediaUrlStaleTime('2026-12-09T10:03:00Z', now)).toBe(150_000);
    expect(spotMediaUrlStaleTime('2026-12-09T10:00:10Z', now)).toBe(0);
    expect(spotMediaUrlStaleTime(undefined, now)).toBe(240_000);
    expect(spotMediaUrlStaleTime('not a date', now)).toBe(240_000);
  });

  it('never reuses a photo link longer than the fallback, whatever the device clock says', () => {
    const now = Date.parse('2026-12-09T10:00:00Z');
    // A five-minute link read on a clock that runs ten minutes slow.
    expect(spotMediaUrlStaleTime('2026-12-09T10:15:00Z', now)).toBe(240_000);
    expect(spotMediaUrlStaleTime('2026-12-09T10:05:00Z', now)).toBe(240_000);
  });

  it('passes AbortSignal to spot detail reads', async () => {
    const sdk = createSdkMock();
    const detail = spotDetailQueryOptions(sdk, 'spot-1');
    const signal = new AbortController().signal;
    await detail.queryFn!({ signal } as never);
    expect(sdk.parkingApi.getSpot).toHaveBeenCalledWith('spot-1', { signal });
  });
});
