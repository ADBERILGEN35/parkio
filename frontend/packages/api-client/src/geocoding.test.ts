import { describe, expect, it, vi } from 'vitest';
import type { AxiosInstance } from 'axios';
import { createGeocodingApi } from './geocoding';

function apiWithGet() {
  const get = vi.fn().mockResolvedValue({ data: { results: [] } });
  return { get, api: createGeocodingApi({ get } as unknown as AxiosInstance) };
}

describe('createGeocodingApi', () => {
  it('calls the authenticated geocoding path with q and limit', async () => {
    const { get, api } = apiWithGet();
    const signal = new AbortController().signal;

    await api.searchPlaces('Konak Pier', 5, signal);

    expect(get).toHaveBeenCalledWith('/geocoding/search', {
      params: { q: 'Konak Pier', limit: 5 },
      signal,
    });
  });

  it('returns the whole answer, degraded flag included, from the same request', async () => {
    const { get, api } = apiWithGet();
    get.mockResolvedValue({ data: { results: [], degraded: true } });
    const signal = new AbortController().signal;

    const response = await api.searchPlacesResponse('Konak', 10, signal, { lat: 38.4237, lng: 27.1428 });

    expect(response).toEqual({ results: [], degraded: true });
    expect(get).toHaveBeenCalledWith('/geocoding/search', {
      params: { q: 'Konak', limit: 10, lat: 38.4, lng: 27.1 },
      signal,
    });
  });

  it('omits limit when undefined', async () => {
    const { get, api } = apiWithGet();

    await api.searchPlaces('Konak');

    expect(get).toHaveBeenCalledWith('/geocoding/search', {
      params: { q: 'Konak' },
      signal: undefined,
    });
  });

  it('sends the near point as lat and lng, rounded to about 10 km (#811)', async () => {
    const { get, api } = apiWithGet();
    const signal = new AbortController().signal;

    await api.searchPlaces('Konak', 10, signal, { lat: 38.4237, lng: 27.1428 });

    expect(get).toHaveBeenCalledWith('/geocoding/search', {
      params: { q: 'Konak', limit: 10, lat: 38.4, lng: 27.1 },
      signal,
    });
  });

  it('sends a point just south-west of 0,0 as 0, not -0 (#811)', async () => {
    const { get, api } = apiWithGet();

    await api.searchPlaces('Null Island', 10, undefined, { lat: -0.04, lng: -0.04 });

    expect(get).toHaveBeenCalledWith('/geocoding/search', {
      params: { q: 'Null Island', limit: 10, lat: 0, lng: 0 },
      signal: undefined,
    });
  });

  it.each([
    ['null', null],
    ['undefined', undefined],
    ['a non-finite latitude', { lat: Number.NaN, lng: 27.14 }],
    ['an infinite longitude', { lat: 38.42, lng: Number.POSITIVE_INFINITY }],
    ['a latitude out of range', { lat: 91, lng: 27.14 }],
    ['a longitude out of range', { lat: 38.42, lng: -181 }],
  ])('sends no near point for %s', async (_label, near) => {
    const { get, api } = apiWithGet();

    await api.searchPlaces('Konak', 10, undefined, near);

    expect(get).toHaveBeenCalledWith('/geocoding/search', {
      params: { q: 'Konak', limit: 10 },
      signal: undefined,
    });
  });
});
