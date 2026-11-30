import { QueryClient } from '@tanstack/react-query';
import { myProfileQueryOptions, mySmartReturnQueryOptions } from '../query-options/me';
import {
  nearbySpotsQueryOptions,
  spotDetailQueryOptions,
  mySpotsQueryOptions,
  activeParkingSessionQueryOptions,
  parkingSessionHistoryInfiniteQueryOptions,
} from '../query-options/parking';
import { myReportsQueryOptions } from '../query-options/reports';
import { meKeys, parkingKeys, reportsKeys } from '../keys';
import * as api from '@/services/api';

jest.mock('@/services/api', () => ({
  usersApi: {
    getMyProfile: jest.fn(async () => ({ id: 'u1' })),
    getSmartReturn: jest.fn(async () => ({ enabled: false })),
  },
  parkingApi: {
    getNearbySpots: jest.fn(async () => []),
    getSpot: jest.fn(async () => ({ id: 's1' })),
    getMySpots: jest.fn(async () => []),
    getActiveParkingSession: jest.fn(async () => null),
    getParkingSessionHistory: jest.fn(async () => ({ items: [], nextCursor: null })),
  },
  moderationApi: {
    getMyReports: jest.fn(async () => []),
  },
}));

describe('WP-07 mobile query-options signal forwarding', () => {
  const signal = new AbortController().signal;

  it('uses canonical keys', () => {
    expect(myProfileQueryOptions().queryKey).toEqual(meKeys.profile());
    expect(mySpotsQueryOptions().queryKey).toEqual(parkingKeys.mySpots());
    expect(spotDetailQueryOptions('s1').queryKey).toEqual(parkingKeys.spot('s1'));
    expect(myReportsQueryOptions().queryKey).toEqual(reportsKeys.all);
    expect(mySmartReturnQueryOptions().queryKey).toEqual(meKeys.smartReturn());
    expect(activeParkingSessionQueryOptions().queryKey).toEqual(parkingKeys.activeSession());
    expect(parkingSessionHistoryInfiniteQueryOptions(20).queryKey).toEqual(
      parkingKeys.sessionHistory(20),
    );
  });

  it('forwards AbortSignal to representative SDK reads', async () => {
    await myProfileQueryOptions().queryFn!({ signal } as never);
    expect(api.usersApi.getMyProfile).toHaveBeenCalledWith({ signal });

    await mySmartReturnQueryOptions().queryFn!({ signal } as never);
    expect(api.usersApi.getSmartReturn).toHaveBeenCalledWith({ signal });

    await mySpotsQueryOptions().queryFn!({ signal } as never);
    expect(api.parkingApi.getMySpots).toHaveBeenCalledWith({ signal });

    await spotDetailQueryOptions('s1').queryFn!({ signal } as never);
    expect(api.parkingApi.getSpot).toHaveBeenCalledWith('s1', { signal });

    await myReportsQueryOptions().queryFn!({ signal } as never);
    expect(api.moderationApi.getMyReports).toHaveBeenCalledWith({ signal });

    const nearby = nearbySpotsQueryOptions({ lat: 38.4, lng: 27.1 });
    await nearby.queryFn!({ signal, client: new QueryClient(), queryKey: nearby.queryKey } as never);
    expect(api.parkingApi.getNearbySpots).toHaveBeenCalledWith(
      expect.objectContaining({ lat: 38.4, lng: 27.1 }),
      signal,
      { refresh: false },
    );

    await activeParkingSessionQueryOptions().queryFn!({ signal } as never);
    expect(api.parkingApi.getActiveParkingSession).toHaveBeenCalledWith(signal);
  });
});

describe('nearby spots polling is not logged as searching (#669)', () => {
  it('marks a refetch of cached spots as a refresh', async () => {
    const signal = new AbortController().signal;
    const nearby = nearbySpotsQueryOptions({ lat: 38.4, lng: 27.1 });
    const client = new QueryClient();
    client.setQueryData(nearby.queryKey, []);
    await nearby.queryFn!({ signal, client, queryKey: nearby.queryKey } as never);
    expect(api.parkingApi.getNearbySpots).toHaveBeenLastCalledWith(
      expect.objectContaining({ lat: 38.4, lng: 27.1 }),
      signal,
      { refresh: true },
    );
  });
});
