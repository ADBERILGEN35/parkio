import type { ReactNode } from 'react';
import { renderHook, waitFor } from '@testing-library/react-native';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { GeocodeResult } from '@parkio/types';

const mockPrivateSearch = jest.fn();
const mockPublicSearch = jest.fn();

// The search answer's envelope; a test's mock gives its places, or the whole answer.
const mockAnswer = async (value: unknown) => (Array.isArray(value) ? { results: value } : value);

jest.mock('@/services/api', () => ({
  geocodingApi: {
    searchPlacesResponse: async (...args: unknown[]) => mockAnswer(await mockPrivateSearch(...args)),
  },
  publicGeocodingApi: {
    searchPlacesResponse: async (...args: unknown[]) => mockAnswer(await mockPublicSearch(...args)),
  },
}));

import { PlaceSearchBusyError } from '@/features/places/placeSearchAnswer';
import { usePlaceSearch } from '../hooks';
import { usePublicPlaceSearch } from '@/features/public-explore/usePublicPlaceSearch';

const place: GeocodeResult = {
  id: 'place-1',
  displayName: 'Alsancak, İzmir',
  primary: 'Alsancak',
  secondary: 'İzmir',
  lat: 38.437,
  lng: 27.143,
};

function wrapperFor(client: QueryClient) {
  return function Wrapper({ children }: { children: ReactNode }) {
    return <QueryClientProvider client={client}>{children}</QueryClientProvider>;
  };
}

/** Searches the same words twice, as a user who closes the box and types them again. */
async function searchTwice(hook: (query: string) => { data?: GeocodeResult[]; isFetching: boolean }) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const first = renderHook(() => hook('alsancak'), { wrapper: wrapperFor(client) });
  await waitFor(() => expect(first.result.current.data).toBeDefined());
  first.unmount();
  const second = renderHook(() => hook('alsancak'), { wrapper: wrapperFor(client) });
  await waitFor(() => expect(second.result.current.isFetching).toBe(false));
  second.unmount();
  client.clear();
}

// The server answers an empty list when its geocoding provider is down: such an answer must not
// be replayed from the cache for minutes.
describe.each([
  ['signed-in search', usePlaceSearch, mockPrivateSearch],
  ['public Explore search', usePublicPlaceSearch, mockPublicSearch],
] as const)('%s cache', (_name, hook, api) => {
  beforeEach(() => api.mockReset());

  it('asks again for words that found nothing', async () => {
    api.mockResolvedValue([]);
    await searchTwice(hook);
    expect(api).toHaveBeenCalledTimes(2);
  });

  it('reuses an answer with places', async () => {
    api.mockResolvedValue([place]);
    await searchTwice(hook);
    expect(api).toHaveBeenCalledTimes(1);
  });

  // E2E-M1-10: a provider that did not answer is a failure the screen offers to retry.
  it('reads an answer the provider did not give as a failure, and asks again', async () => {
    api.mockResolvedValue({ results: [], degraded: true });
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const first = renderHook(() => hook('alsancak'), { wrapper: wrapperFor(client) });
    await waitFor(() => expect(first.result.current.isError).toBe(true));
    expect(first.result.current.data).toBeUndefined();
    expect(first.result.current.error).toBeInstanceOf(PlaceSearchBusyError);
    first.unmount();
    api.mockResolvedValue({ results: [place], degraded: false });
    const second = renderHook(() => hook('alsancak'), { wrapper: wrapperFor(client) });
    await waitFor(() => expect(second.result.current.data).toEqual([place]));
    second.unmount();
    client.clear();
    expect(api).toHaveBeenCalledTimes(2);
  });
});
