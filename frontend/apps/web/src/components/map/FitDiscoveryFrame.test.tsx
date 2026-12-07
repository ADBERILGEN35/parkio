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

  it('does not frame while disabled, without car parks, or after unmounting', () => {
    const { rerender, unmount } = render(frame({ enabled: false }));
    act(() => void vi.advanceTimersByTime(100));
    rerender(frame({ points: [] }));
    act(() => void vi.advanceTimersByTime(100));
    rerender(frame());
    unmount();
    act(() => void vi.advanceTimersByTime(100));
    expect(fakeMap.fitBounds).not.toHaveBeenCalled();
  });
});
