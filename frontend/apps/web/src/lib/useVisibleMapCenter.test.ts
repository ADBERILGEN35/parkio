import { act, renderHook } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import type { LatLng } from '@parkio/geo';
import { useVisibleMapCenter } from './useVisibleMapCenter';

const IZMIR: LatLng = { lat: 38.4237, lng: 27.1428 };
const ANKARA: LatLng = { lat: 39.9208, lng: 32.8541 };

describe('useVisibleMapCenter (#811)', () => {
  it('starts at the centre the map opens on', () => {
    const { result } = renderHook(() => useVisibleMapCenter(IZMIR));

    expect(result.current.visibleCenter).toEqual(IZMIR);
  });

  it('follows the view when the user pans the map', () => {
    const { result } = renderHook(() => useVisibleMapCenter(IZMIR));

    act(() => result.current.onViewCenterChange(ANKARA));

    expect(result.current.visibleCenter).toEqual(ANKARA);
  });

  it('keeps the same point for a pan that stays in the same ~10 km area', () => {
    const { result } = renderHook(() => useVisibleMapCenter(IZMIR));
    const before = result.current.visibleCenter;

    // Under a kilometre away: the search would send the same rounded point.
    act(() => result.current.onViewCenterChange({ lat: 38.4289, lng: 27.1391 }));

    expect(result.current.visibleCenter).toBe(before);
  });

  it('moves with the map centre when the page sets a new one', () => {
    const { result, rerender } = renderHook(({ center }) => useVisibleMapCenter(center), {
      initialProps: { center: IZMIR },
    });
    act(() => result.current.onViewCenterChange(ANKARA));

    // A chosen place or "use my location" moves the map; until it settles, search there.
    const istanbul = { lat: 41.0082, lng: 28.9784 };
    rerender({ center: istanbul });

    expect(result.current.visibleCenter).toEqual(istanbul);
  });

  it('ignores a view centre that is not a coordinate', () => {
    const { result } = renderHook(() => useVisibleMapCenter(IZMIR));

    act(() => result.current.onViewCenterChange({ lat: Number.NaN, lng: 27.1 }));

    expect(result.current.visibleCenter).toEqual(IZMIR);
  });
});
