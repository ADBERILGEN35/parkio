import type { ReactNode } from 'react';
import { act, renderHook } from '@testing-library/react-native';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { useNearbyMunicipalFacilities, useNearbySpots } from '../hooks';

const mockSpotsFetch = jest.fn(async () => []);
const mockMunicipalFetch = jest.fn(async () => []);

jest.mock('@/config/env', () => ({
  appConfig: { features: { municipalDiscovery: true } },
}));

jest.mock('@/data/query-options/parking', () => ({
  nearbySpotsQueryOptions: (filters: unknown) => ({
    queryKey: ['spots', filters],
    queryFn: mockSpotsFetch,
    staleTime: 10_000,
  }),
  nearbyMunicipalFacilitiesQueryOptions: (filters: unknown) => ({
    queryKey: ['municipal', filters],
    queryFn: mockMunicipalFetch,
    staleTime: 10_000,
  }),
}));

const CENTER = { lat: 38.42, lng: 27.14 };

function wrapper() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return function Wrapper({ children }: { children: ReactNode }) {
    return <QueryClientProvider client={client}>{children}</QueryClientProvider>;
  };
}

function useBoth(active: boolean) {
  useNearbySpots(CENTER, 300, 3, { active });
  useNearbyMunicipalFacilities(CENTER, 5000, 100, { active });
}

describe('nearby discovery polling follows the map screen focus', () => {
  beforeEach(() => {
    jest.useFakeTimers();
    mockSpotsFetch.mockClear();
    mockMunicipalFetch.mockClear();
  });

  afterEach(() => {
    jest.useRealTimers();
  });

  it('stops polling while the map is not on screen and refreshes on return', async () => {
    const { rerender } = renderHook(({ active }: { active: boolean }) => useBoth(active), {
      wrapper: wrapper(),
      initialProps: { active: true },
    });
    await act(async () => {
      await jest.advanceTimersByTimeAsync(0);
    });
    expect(mockSpotsFetch).toHaveBeenCalledTimes(1);
    expect(mockMunicipalFetch).toHaveBeenCalledTimes(1);

    rerender({ active: false });
    await act(async () => {
      await jest.advanceTimersByTimeAsync(10 * 60_000);
    });
    expect(mockSpotsFetch).toHaveBeenCalledTimes(1);
    expect(mockMunicipalFetch).toHaveBeenCalledTimes(1);

    rerender({ active: true });
    await act(async () => {
      await jest.advanceTimersByTimeAsync(0);
    });
    expect(mockSpotsFetch).toHaveBeenCalledTimes(2);
    expect(mockMunicipalFetch).toHaveBeenCalledTimes(2);
  });

  it('polls every 30 seconds while the map is on screen', async () => {
    renderHook(() => useBoth(true), { wrapper: wrapper() });
    await act(async () => {
      await jest.advanceTimersByTimeAsync(0);
    });
    await act(async () => {
      await jest.advanceTimersByTimeAsync(60_000);
    });
    expect(mockSpotsFetch).toHaveBeenCalledTimes(3);
    expect(mockMunicipalFetch).toHaveBeenCalledTimes(3);
  });
});
