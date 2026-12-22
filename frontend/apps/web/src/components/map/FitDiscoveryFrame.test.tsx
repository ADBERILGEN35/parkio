import { act, render } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { FitDiscoveryFrame } from './FitDiscoveryFrame';

/** A map whose only 'load' event is over, while isStyleLoaded() is false again (its sources still load). */
const fakeMap = vi.hoisted(() => ({
  fitBounds: vi.fn(),
  isStyleLoaded: () => false,
  getContainer: () => document.createElement('div'),
  once: () => undefined,
  off: () => undefined,
}));

vi.mock('react-map-gl/maplibre', () => ({ useMap: () => ({ current: fakeMap }) }));

const anchor = { lat: 38.43, lng: 27.14 };
const points = [{ lat: 38.45, lng: 27.13 }];

function frame(props: Partial<React.ComponentProps<typeof FitDiscoveryFrame>> = {}) {
  return <FitDiscoveryFrame anchor={anchor} points={points} revision="r1" enabled {...props} />;
}

describe('FitDiscoveryFrame', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    fakeMap.fitBounds.mockClear();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it("frames the car parks when the style is not loaded and no 'load' event follows", () => {
    render(frame());
    act(() => void vi.advanceTimersByTime(100));
    expect(fakeMap.fitBounds).toHaveBeenCalledTimes(1);
  });

  it('frames once per discovery response', () => {
    const { rerender } = render(frame());
    act(() => void vi.advanceTimersByTime(100));
    rerender(frame({ points: [...points] }));
    act(() => void vi.advanceTimersByTime(100));
    expect(fakeMap.fitBounds).toHaveBeenCalledTimes(1);

    rerender(frame({ revision: 'r2' }));
    act(() => void vi.advanceTimersByTime(100));
    expect(fakeMap.fitBounds).toHaveBeenCalledTimes(2);
  });

  // E2E-WE-05: an animated first frame downloads the tiles of every zoom level on its way.
  it('puts a new map on its first frame at once, and animates the later ones', () => {
    const { rerender } = render(frame());
    // Before any timer: the map asks for its first tiles in the next frames.
    expect(fakeMap.fitBounds).toHaveBeenCalledTimes(1);
    expect(fakeMap.fitBounds.mock.calls[0]![1]).toMatchObject({ duration: 0 });
    act(() => void vi.advanceTimersByTime(100));
    expect(fakeMap.fitBounds).toHaveBeenCalledTimes(1);

    rerender(frame({ revision: 'r2' }));
    act(() => void vi.advanceTimersByTime(100));
    expect(fakeMap.fitBounds.mock.calls[1]![1]).toMatchObject({ duration: 700 });
  });

  it('animates to a place searched before anything was framed', () => {
    const { rerender } = render(frame({ points: [] }));
    rerender(frame({ anchor: { lat: 39.92, lng: 32.85 }, points: [{ lat: 39.93, lng: 32.86 }], revision: 'r2' }));
    act(() => void vi.advanceTimersByTime(100));
    expect(fakeMap.fitBounds).toHaveBeenCalledTimes(1);
    expect(fakeMap.fitBounds.mock.calls[0]![1]).toMatchObject({ duration: 700 });
  });

  it('does not frame while disabled, without car parks, or after unmounting', () => {
    const { rerender, unmount } = render(frame({ enabled: false }));
    act(() => void vi.advanceTimersByTime(100));
    rerender(frame({ points: [] }));
    act(() => void vi.advanceTimersByTime(100));
    // A frame that waits for the map to settle: a searched place, not the one the map opened on.
    rerender(frame({ anchor: { lat: 39.92, lng: 32.85 } }));
    unmount();
    act(() => void vi.advanceTimersByTime(100));
    expect(fakeMap.fitBounds).not.toHaveBeenCalled();
  });
});
