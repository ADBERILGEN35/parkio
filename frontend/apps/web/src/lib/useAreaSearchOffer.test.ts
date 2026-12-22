import { act, renderHook } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { useAreaSearchOffer } from './useAreaSearchOffer';

const origin = { lat: 38.4237, lng: 27.1428 };
/** About 3.5 km north-east of the origin. */
const far = { lat: 38.4437, lng: 27.1728 };

describe('useAreaSearchOffer', () => {
  function render() {
    return renderHook(({ at, key }) => useAreaSearchOffer(at, key), {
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

  it('offers no view without a position', () => {
    const { result } = render();
    act(() => result.current.onViewSettled({ lat: Number.NaN, lng: 27 }, 5_000, true));
    expect(result.current.area).toBeNull();
  });
});
