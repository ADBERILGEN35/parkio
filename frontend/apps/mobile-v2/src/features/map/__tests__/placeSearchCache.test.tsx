import type { ReactNode } from 'react';
import { act, renderHook, waitFor } from '@testing-library/react-native';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { LatLng } from '@parkio/geo';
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
  ['signed-in search', usePlaceSearch, mockPrivateSearch, 300],
  ['public Explore search', usePublicPlaceSearch, mockPublicSearch, 400],
] as const)('%s cache', (_name, hook, api, pauseMs) => {
  beforeEach(() => api.mockReset());

  it('sends the words only once typing has paused', async () => {
    jest.useFakeTimers();
    try {
      api.mockResolvedValue([place]);
      const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
      const view = renderHook(({ words }: { words: string }) => hook(words), {
        wrapper: wrapperFor(client),
        initialProps: { words: '' },
      });
      for (const words of ['als', 'alsan']) {
        view.rerender({ words });
        await act(async () => jest.advanceTimersByTime(pauseMs - 1));
      }
      expect(api).not.toHaveBeenCalled();
      await act(async () => jest.advanceTimersByTime(1));
      expect(api.mock.calls.map(([words]) => words)).toEqual(['alsan']);
      view.unmount();
      client.clear();
    } finally {
      jest.useRealTimers();
    }
  });

  // CT-4: the address of a share may be longer than the server searches for (256); it answered 400.
  it('does not send a text that the server refuses for its length', async () => {
    api.mockResolvedValue([place]);
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const view = renderHook(({ words }: { words: string }) => hook(words), {
      wrapper: wrapperFor(client),
      initialProps: { words: 'a'.repeat(257) },
    });
    await act(async () => void (await new Promise((resolve) => setTimeout(resolve, 50))));
    expect(api).not.toHaveBeenCalled();
    view.rerender({ words: 'a'.repeat(256) });
    await waitFor(() => expect(api).toHaveBeenCalledTimes(1));
    view.unmount();
    client.clear();
  });

  it('asks again for words that found nothing', async () => {
    api.mockResolvedValue([]);
    await searchTwice(hook);
    expect(api).toHaveBeenCalledTimes(2);
  });

  // M-D5: "Atatürk Caddesi" is in every city; the server ranks places near the point higher.
  it('asks for places near the map in view when the words are typed', async () => {
    api.mockResolvedValue([place]);
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const view = renderHook(({ words, near }: { words: string; near: LatLng }) => hook(words, near), {
      wrapper: wrapperFor(client),
      initialProps: { words: 'alsancak', near: { lat: 38.4237, lng: 27.1428 } },
    });
    const debounce = () => act(async () => void (await new Promise((resolve) => setTimeout(resolve, 450))));
    await waitFor(() => expect(view.result.current.data).toBeDefined());
    // Rounded to about 10 km: the point may be the user's own position.
    expect(api.mock.calls[0][3]).toEqual({ lat: 38.4, lng: 27.1 });
    // The map moves under the open list: it stays, and nothing is asked again.
    const istanbul = { lat: 41.01, lng: 28.97 };
    view.rerender({ words: 'alsancak', near: istanbul });
    expect(view.result.current.data).toEqual([place]);
    await debounce();
    expect(api).toHaveBeenCalledTimes(1);
    // A pick clears the words and moves the map at once: the old words are not sent near the new place.
    view.rerender({ words: '', near: { lat: 40.98, lng: 29.03 } });
    await debounce();
    expect(api).toHaveBeenCalledTimes(1);
    view.rerender({ words: 'alsancak', near: istanbul });
    await waitFor(() => expect(api).toHaveBeenCalledTimes(2));
    expect(api.mock.calls[1][3]).toEqual({ lat: 41, lng: 29 });
    view.unmount();
    client.clear();
  });

  it('lists the places near the map first, each group in the order of the provider', async () => {
    const far = { ...place, id: 'far', displayName: 'Alsancak, Ankara', secondary: 'Ankara', lat: 39.93, lng: 32.86 };
    const near = { ...place, id: 'near-2', displayName: 'Alsancak, Karşıyaka', secondary: 'Karşıyaka', lat: 38.46 };
    api.mockResolvedValue([far, place, near]);
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const view = renderHook(() => hook('alsancak', { lat: 38.42, lng: 27.14 }), { wrapper: wrapperFor(client) });
    await waitFor(() => expect(view.result.current.data?.map(({ id }) => id)).toEqual(['place-1', 'near-2', 'far']));
    view.unmount();
    client.clear();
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

  // While the provider is busy the server still names the car parks that it knows itself.
  it('says when only car parks were searched, and does not keep that answer', async () => {
    api.mockResolvedValue({ results: [place], degraded: true });
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const first = renderHook(() => hook('alsancak'), { wrapper: wrapperFor(client) });
    await waitFor(() => expect(first.result.current.data).toEqual([place]));
    expect(first.result.current.onlyCarParks).toBe(true);
    first.unmount();
    api.mockResolvedValue({ results: [place], degraded: false });
    const second = renderHook(() => hook('alsancak'), { wrapper: wrapperFor(client) });
    await waitFor(() => expect(second.result.current.onlyCarParks).toBe(false));
    expect(second.result.current.data).toEqual([place]);
    second.unmount();
    client.clear();
    expect(api).toHaveBeenCalledTimes(2);
  });
});
