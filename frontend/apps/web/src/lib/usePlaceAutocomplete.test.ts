import { act, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { PlaceSearchBusyError, type GeocodeResult } from './geocoding';
import { AUTOCOMPLETE_DEBOUNCE_MS, usePlaceAutocomplete, type PlaceSearchFn } from './usePlaceAutocomplete';

vi.mock('@/app/AppRuntimeContext', () => ({
  useParkioSdk: () => ({ geocodingApi: {} }),
}));

const konak: GeocodeResult = {
  id: 'konak',
  displayName: 'Konak, İzmir',
  primary: 'Konak',
  secondary: 'İzmir',
  lat: 38.4189,
  lng: 27.1287,
};

/** Lets the debounce or a retry wait run out, with the promises that hang on it. */
async function wait(ms: number) {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(ms);
  });
}

describe('usePlaceAutocomplete: a busy provider', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  /** A lookup that is busy for `busyQuery` and answers everything else. */
  function searchBusyFor(busyQuery: string) {
    return vi.fn<PlaceSearchFn>(async (query) => {
      if (query === busyQuery) throw new PlaceSearchBusyError();
      return [konak];
    });
  }

  it('asks once more by itself after the wait', async () => {
    const searchFn = searchBusyFor('bornova');
    const { result } = renderHook(() => usePlaceAutocomplete({ searchFn }));

    act(() => result.current.suggest('bornova'));
    await wait(AUTOCOMPLETE_DEBOUNCE_MS);
    expect(result.current.status).toBe('busy');
    expect(searchFn).toHaveBeenCalledTimes(1);

    await wait(1_500);
    expect(searchFn).toHaveBeenCalledTimes(2);
    expect(result.current.status).toBe('busy');
  });

  it('drops the second attempt when the query changes during the wait', async () => {
    const searchFn = searchBusyFor('bornova');
    const { result } = renderHook(() => usePlaceAutocomplete({ searchFn }));

    act(() => result.current.suggest('bornova'));
    await wait(AUTOCOMPLETE_DEBOUNCE_MS);
    expect(result.current.status).toBe('busy');

    await wait(500);
    act(() => result.current.suggest('konak'));
    await wait(5_000);

    const asked = searchFn.mock.calls.map(([query]) => query);
    expect(asked).toEqual(['bornova', 'konak']);
    expect(result.current.status).toBe('success');
    expect(result.current.results).toHaveLength(1);
  });

  it('drops the second attempt when the field goes away during the wait', async () => {
    const searchFn = searchBusyFor('bornova');
    const { result, unmount } = renderHook(() => usePlaceAutocomplete({ searchFn }));

    act(() => result.current.suggest('bornova'));
    await wait(AUTOCOMPLETE_DEBOUNCE_MS);
    expect(searchFn).toHaveBeenCalledTimes(1);

    unmount();
    await wait(5_000);

    expect(searchFn).toHaveBeenCalledTimes(1);
  });

  it('sends nothing for a white-space edit or a submit of a query that is already answered', async () => {
    const searchFn = searchBusyFor('bornova');
    const { result } = renderHook(() => usePlaceAutocomplete({ searchFn }));

    act(() => result.current.suggest('konak'));
    await wait(AUTOCOMPLETE_DEBOUNCE_MS);
    expect(result.current.status).toBe('success');

    act(() => result.current.suggest('konak '));
    let submitted: GeocodeResult[] = [];
    await act(async () => {
      submitted = await result.current.flush(' konak');
    });
    await wait(5_000);

    expect(searchFn).toHaveBeenCalledTimes(1);
    expect(submitted).toHaveLength(1);
    expect(result.current.status).toBe('success');
  });
});
