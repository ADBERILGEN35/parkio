import { act, renderHook } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { useAreaSearchOffer } from './useAreaSearchOffer';

const origin = { lat: 38.4237, lng: 27.1428 };
/** About 3.5 km north-east of the origin. */
const far = { lat: 38.4437, lng: 27.1728 };

describe('useAreaSearchOffer', () => {
  function render() {
    return renderHook(({ at, key }) => useAreaSearchOffer(at, key, 5_000), {
      initialProps: { at: origin, key: 'search-1' },
    });
  }

  it('measures a move by how much of the map it covers', () => {
    const { result } = render();
    // 3.5 km is a nudge on a map 100 km wide.
    act(() => result.current.onViewSettled(far, 100_000, true));
    expect(result.current.area).toBeNull();
    act(() => result.current.onViewSettled(far, 5_000, true));
    expect(result.current.area).toEqual(far);
  });

  it('keeps following the view after a drag when the zoom buttons move it', () => {
    const { result } = render();
    act(() => result.current.onViewSettled(far, 5_000, true));
    act(() => result.current.onViewSettled(far, 2_500, false));
    expect(result.current.area).toEqual(far);
  });

  it('starts over with the next search', () => {
    const { result, rerender } = render();
    act(() => result.current.onViewSettled(far, 5_000, true));

    rerender({ at: far, key: 'search-2' });

    expect(result.current.area).toBeNull();
    act(() => result.current.onViewSettled(origin, 5_000, false));
    expect(result.current.area).toBeNull();
  });

  it('does not bring an old offer back with an earlier search', () => {
    const { result, rerender } = render();
    act(() => result.current.onViewSettled(far, 5_000, true));

    rerender({ at: far, key: 'search-2' });
    rerender({ at: origin, key: 'search-1' });

    expect(result.current.area).toBeNull();
    // The page's own way back is not the user's move either.
    act(() => result.current.onViewSettled(far, 5_000, false));
    expect(result.current.area).toBeNull();
  });

  it('offers every view beyond the reach of the search, however wide the map', () => {
    const { result } = render();
    // About 9 km away: less than 15 % of a map 86 km wide, but nothing around it was searched.
    act(() => result.current.onViewSettled({ lat: 38.4837, lng: 27.2128 }, 86_000, true));
    expect(result.current.area).not.toBeNull();
  });

  it('offers no view without a position', () => {
    const { result } = render();
    act(() => result.current.onViewSettled({ lat: Number.NaN, lng: 27 }, 5_000, true));
    expect(result.current.area).toBeNull();
  });
});
