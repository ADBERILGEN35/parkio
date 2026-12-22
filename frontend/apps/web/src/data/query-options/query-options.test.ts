import { NetworkError, ParkioApiError } from '@parkio/api-client';
import { QueryClient, QueryObserver } from '@tanstack/react-query';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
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
      getNearbyMunicipalFacilitiesWithRoadsideFlag: vi.fn(async () => ({
        facilities: [],
        roadsidePublished: null,
      })),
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

describe('roadside "not published" in the session', () => {
  const viewport = { lat: 38.6, lng: 27.3, radiusMeters: 1000 } as never;
  /**
   * The query options as a fresh page load sees them: module memory empty, storage kept. The error
   * class comes from the same fresh modules, as the page's own client would throw it.
   */
  async function freshPage() {
    vi.resetModules();
    const { nearbyRoadsideSegmentsQueryOptions: options, nearbyMunicipalFacilitiesQueryOptions: facilities } =
      await import('./parking');
    const { ParkioApiError: PageApiError } = await import('@parkio/api-client');
    const notPublished = () => new PageApiError(404, apiErrorBody('NOT_FOUND', 'Not found'));
    const serverError = () => new PageApiError(503, apiErrorBody('SERVICE_UNAVAILABLE', 'Down'));
    return { options, facilities, notPublished, serverError };
  }
  const client = () => new QueryClient({ defaultOptions: { queries: { retry: false } } });

  beforeEach(() => sessionStorage.clear());
  afterEach(() => {
    sessionStorage.clear();
    vi.restoreAllMocks();
  });

  it('does not ask again after a full page load in the same ten minutes', async () => {
    const firstPage = await freshPage();
    const first = createSdkMock();
    vi.mocked(first.parkingApi.getNearbyRoadsideSegments).mockRejectedValue(firstPage.notPublished());
    await expect(client().fetchQuery(firstPage.options(first, viewport))).rejects.toMatchObject({
      status: 404,
    });

    const reloadedPage = await freshPage();
    const reloaded = createSdkMock();
    const answer = client().fetchQuery(reloadedPage.options(reloaded, viewport));

    await expect(answer).rejects.toMatchObject({ status: 404, code: 'NOT_FOUND' });
    expect(reloaded.parkingApi.getNearbyRoadsideSegments).not.toHaveBeenCalled();
  });

  it('asks again once the ten minutes are over, or when the stored time is not plausible', async () => {
    for (const until of [Date.now() - 1, Date.now() + 24 * 60 * 60_000, Number.NaN]) {
      sessionStorage.setItem('parkio.roadsideUnavailableUntil', String(until));
      const sdk = createSdkMock();
      const { options } = await freshPage();
      await expect(client().fetchQuery(options(sdk, viewport))).resolves.toEqual([]);
      expect(sdk.parkingApi.getNearbyRoadsideSegments).toHaveBeenCalledTimes(1);
    }
  });

  // A failing server says nothing about whether roadside parking is published.
  it('does not remember a server error, on this page or after a reload', async () => {
    const page = await freshPage();
    const sdk = createSdkMock();
    vi.mocked(sdk.parkingApi.getNearbyRoadsideSegments).mockRejectedValue(page.serverError());
    await expect(client().fetchQuery(page.options(sdk, viewport))).rejects.toMatchObject({ status: 503 });

    vi.mocked(sdk.parkingApi.getNearbyRoadsideSegments).mockResolvedValue([]);
    await expect(
      client().fetchQuery(page.options(sdk, { ...(viewport as object), lat: 38.61 } as never)),
    ).resolves.toEqual([]);
    expect(sdk.parkingApi.getNearbyRoadsideSegments).toHaveBeenCalledTimes(2);

    vi.mocked(sdk.parkingApi.getNearbyRoadsideSegments).mockRejectedValue(page.serverError());
    await expect(client().fetchQuery(page.options(sdk, viewport))).rejects.toMatchObject({ status: 503 });
    const reloaded = createSdkMock();
    vi.mocked(reloaded.parkingApi.getNearbyRoadsideSegments).mockResolvedValue([]);
    await expect(client().fetchQuery((await freshPage()).options(reloaded, viewport))).resolves.toEqual([]);
    expect(reloaded.parkingApi.getNearbyRoadsideSegments).toHaveBeenCalledTimes(1);
  });

  it('asks again at once when a facilities answer says that roadside parking is published now', async () => {
    const page = await freshPage();
    const sdk = createSdkMock();
    const queries = client();
    vi.mocked(sdk.parkingApi.getNearbyRoadsideSegments).mockRejectedValueOnce(page.notPublished());
    // The map shows this viewport: its answer is the 404 of a server that did not publish yet.
    const observer = new QueryObserver(queries, page.options(sdk, viewport));
    const stop = observer.subscribe(() => undefined);
    await vi.waitFor(() => expect(observer.getCurrentResult().isError).toBe(true));

    vi.mocked(sdk.parkingApi.getNearbyMunicipalFacilitiesWithRoadsideFlag).mockResolvedValue({
      facilities: [],
      roadsidePublished: true,
    });
    await queries.fetchQuery(page.facilities(sdk, viewport));

    await vi.waitFor(() => expect(observer.getCurrentResult().isSuccess).toBe(true));
    expect(sdk.parkingApi.getNearbyRoadsideSegments).toHaveBeenCalledTimes(2);
    expect(sessionStorage.getItem('parkio.roadsideUnavailableUntil')).toBeNull();
    stop();
  });

  // A server that says "published" and still answers 404 must not be asked again on every poll.
  it('keeps the "not published" answer while the flag stays the same', async () => {
    const page = await freshPage();
    const sdk = createSdkMock();
    const queries = client();
    vi.mocked(sdk.parkingApi.getNearbyMunicipalFacilitiesWithRoadsideFlag).mockResolvedValue({
      facilities: [],
      roadsidePublished: true,
    });
    await queries.fetchQuery(page.facilities(sdk, viewport));
    vi.mocked(sdk.parkingApi.getNearbyRoadsideSegments).mockRejectedValue(page.notPublished());
    const observer = new QueryObserver(queries, page.options(sdk, viewport));
    const stop = observer.subscribe(() => undefined);
    await vi.waitFor(() => expect(observer.getCurrentResult().isError).toBe(true));

    await queries.fetchQuery({ ...page.facilities(sdk, viewport), staleTime: 0 });
    await expect(
      queries.fetchQuery(page.options(sdk, { ...(viewport as object), lat: 38.61 } as never)),
    ).rejects.toMatchObject({ status: 404 });

    expect(sdk.parkingApi.getNearbyMunicipalFacilitiesWithRoadsideFlag).toHaveBeenCalledTimes(2);
    expect(sdk.parkingApi.getNearbyRoadsideSegments).toHaveBeenCalledTimes(1);
    stop();
  });

  it('works as before when the storage is blocked', async () => {
    vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => {
      throw new DOMException('blocked', 'SecurityError');
    });
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new DOMException('blocked', 'SecurityError');
    });
    const page = await freshPage();
    const { options } = page;
    const sdk = createSdkMock();
    const notPublished = page.notPublished();
    vi.mocked(sdk.parkingApi.getNearbyRoadsideSegments).mockRejectedValue(notPublished);

    await expect(client().fetchQuery(options(sdk, viewport))).rejects.toBe(notPublished);
    await expect(
      client().fetchQuery(options(sdk, { ...(viewport as object), lat: 38.61 } as never)),
    ).rejects.toBe(notPublished);
    expect(sdk.parkingApi.getNearbyRoadsideSegments).toHaveBeenCalledTimes(1);
  });
});
