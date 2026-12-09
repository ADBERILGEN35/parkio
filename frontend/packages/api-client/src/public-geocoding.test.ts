import { describe, expect, it, vi } from 'vitest';
import type { AxiosInstance } from 'axios';
import { createPublicGeocodingApi } from './public-geocoding';

describe('createPublicGeocodingApi', () => {
  it('calls the certified public geocoding path with q and limit', async () => {
    const get = vi.fn().mockResolvedValue({
      data: {
        results: [
          {
            id: '1',
            displayName: 'Alsancak',
            primary: 'Alsancak',
            secondary: 'İzmir',
            lat: 38.45,
            lng: 27.15,
          },
        ],
      },
    });
    const api = createPublicGeocodingApi({ get } as unknown as AxiosInstance);
    const signal = new AbortController().signal;

    const results = await api.searchPlaces('Alsancak', 5, signal);

    expect(get).toHaveBeenCalledWith('/public/geocoding/search', {
      params: { q: 'Alsancak', limit: 5 },
      signal,
    });
    expect(results).toHaveLength(1);
    expect(results[0]?.primary).toBe('Alsancak');
  });

  it('returns the whole answer, degraded flag included, from the same request', async () => {
    const get = vi.fn().mockResolvedValue({ data: { results: [], degraded: true } });
    const api = createPublicGeocodingApi({ get } as unknown as AxiosInstance);

    const response = await api.searchPlacesResponse('Alsancak', 5);

    expect(response).toEqual({ results: [], degraded: true });
    expect(get).toHaveBeenCalledWith('/public/geocoding/search', {
      params: { q: 'Alsancak', limit: 5 },
      signal: undefined,
    });
  });

  it('omits limit when undefined', async () => {
    const get = vi.fn().mockResolvedValue({ data: { results: [] } });
    const api = createPublicGeocodingApi({ get } as unknown as AxiosInstance);

    await api.searchPlaces('Konak');

    expect(get).toHaveBeenCalledWith('/public/geocoding/search', {
      params: { q: 'Konak' },
      signal: undefined,
    });
  });

  it('sends the near point as lat and lng, rounded to about 10 km (#811)', async () => {
    const get = vi.fn().mockResolvedValue({ data: { results: [] } });
    const api = createPublicGeocodingApi({ get } as unknown as AxiosInstance);
    const signal = new AbortController().signal;

    await api.searchPlaces('Alsancak', 10, signal, { lat: 38.4237, lng: 27.1428 });

    expect(get).toHaveBeenCalledWith('/public/geocoding/search', {
      params: { q: 'Alsancak', limit: 10, lat: 38.4, lng: 27.1 },
      signal,
    });
  });

  it('never sends half a near point or an invalid one', async () => {
    const get = vi.fn().mockResolvedValue({ data: { results: [] } });
    const api = createPublicGeocodingApi({ get } as unknown as AxiosInstance);

    await api.searchPlaces('Alsancak', 10, undefined, { lat: Number.NaN, lng: 27.14 });
    await api.searchPlaces('Alsancak', 10, undefined, { lat: 38.42, lng: 200 });
    await api.searchPlaces('Alsancak', 10, undefined, null);

    for (const call of get.mock.calls) {
      expect(call[1].params).toEqual({ q: 'Alsancak', limit: 10 });
    }
  });
});
