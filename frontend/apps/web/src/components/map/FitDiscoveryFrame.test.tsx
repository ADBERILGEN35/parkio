import { act, render } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { FitDiscoveryFrame } from './FitDiscoveryFrame';
import { TOP_OVERLAY_CLEARANCE } from './mapTopInset';

/** A map whose only 'load' event is over, while isStyleLoaded() is false again (its sources still load). */
const fakeMap = vi.hoisted(() => {
  const listeners = new Set<() => void>();
  return {
    // Like MapLibre, each camera move reports its start before it returns.
    fitBounds: vi.fn<(...args: unknown[]) => void>(() => listeners.forEach((listener) => listener())),
    moveByUser: () => listeners.forEach((listener) => listener()),
    isStyleLoaded: () => false,
    height: 736,
    getContainer() {
      const container = document.createElement('div');
      Object.defineProperty(container, 'clientHeight', { value: this.height });
      return container;
    },
    once: () => undefined,
    on: (_type: string, listener: () => void) => void listeners.add(listener),
    off: (_type: string, listener: () => void) => void listeners.delete(listener),
  };
});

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

  it('comes no closer than the page allows, a street unless it says otherwise', () => {
    const { rerender } = render(frame());
    expect(fakeMap.fitBounds.mock.calls[0]![1]).toMatchObject({ maxZoom: 15 });

    rerender(frame({ revision: 'r2', maxZoom: 12 }));
    act(() => void vi.advanceTimersByTime(100));
    expect(fakeMap.fitBounds.mock.calls[1]![1]).toMatchObject({ maxZoom: 12 });
  });

  // MapLibre throws when the paddings leave exactly no room.
  it('leaves the map where it is when it is too short for a frame', () => {
    fakeMap.height = 140 + 96;
    try {
      const { rerender } = render(frame());
      act(() => void vi.advanceTimersByTime(100));
      expect(fakeMap.fitBounds).not.toHaveBeenCalled();

      fakeMap.height += 1;
      rerender(frame({ revision: 'r2' }));
      act(() => void vi.advanceTimersByTime(100));
      expect(fakeMap.fitBounds).toHaveBeenCalledTimes(1);
    } finally {
      fakeMap.height = 736;
    }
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

  // An animated first frame downloads the tiles of every zoom level on its way.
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

  it('animates back when the user moved the map before the first answer', () => {
    const { rerender } = render(frame({ enabled: false }));
    fakeMap.moveByUser();
    rerender(frame());
    act(() => void vi.advanceTimersByTime(100));
    expect(fakeMap.fitBounds).toHaveBeenCalledTimes(1);
    expect(fakeMap.fitBounds.mock.calls[0]![1]).toMatchObject({ duration: 700 });
  });

  describe('when the controls over the map grow', () => {
    let overlayBottom = 0;
    let overlayGrew: () => void = () => undefined;
    const overlay = document.createElement('div');
    overlay.getBoundingClientRect = () => ({ bottom: overlayBottom }) as DOMRect;
    const topOverlayRef = { current: overlay };
    const growTo = (bottom: number) => {
      overlayBottom = bottom;
      act(() => overlayGrew());
    };

    beforeEach(() => {
      overlayBottom = 160;
      vi.stubGlobal(
        'ResizeObserver',
        class {
          constructor(callback: () => void) {
            overlayGrew = callback;
          }
          observe() {}
          disconnect() {}
        },
      );
    });
    afterEach(() => {
      vi.unstubAllGlobals();
    });

    it('frames again, so that no marker is left under them', () => {
      render(frame({ topOverlayRef }));
      const topOf = (call: number) =>
        (fakeMap.fitBounds.mock.calls[call]![1] as { padding: { top: number } }).padding.top;
      growTo(228);
      expect(fakeMap.fitBounds).toHaveBeenCalledTimes(2);
      expect(topOf(1) - topOf(0)).toBe(68);

      // The same room, or less, needs no new frame.
      growTo(228);
      growTo(90);
      expect(fakeMap.fitBounds).toHaveBeenCalledTimes(2);
    });

    it('leaves a map alone that the user has moved', () => {
      render(frame({ topOverlayRef }));
      fakeMap.moveByUser();
      growTo(228);
      expect(fakeMap.fitBounds).toHaveBeenCalledTimes(1);
    });

    it('makes up for a frame that had no room, also after the map was moved to the place', () => {
      overlayBottom = 700;
      const { rerender } = render(frame({ topOverlayRef, enabled: false }));
      // The move to a searched place starts before its car parks arrive.
      fakeMap.moveByUser();
      rerender(frame({ topOverlayRef }));
      act(() => void vi.advanceTimersByTime(100));
      expect(fakeMap.fitBounds).not.toHaveBeenCalled();

      growTo(160);
      expect(fakeMap.fitBounds).toHaveBeenCalledTimes(1);
    });

    it('leaves the map alone when they cover most of it, as the list of a failed map does', () => {
      render(frame({ topOverlayRef }));
      growTo(580);
      expect(fakeMap.fitBounds).toHaveBeenCalledTimes(1);
    });
  });

  it('frames a recovered map again once the list that replaced it has closed', () => {
    let overlayBottom = 580;
    let overlayChanged: () => void = () => undefined;
    const overlay = document.createElement('div');
    overlay.getBoundingClientRect = () => ({ bottom: overlayBottom }) as DOMRect;
    vi.stubGlobal(
      'ResizeObserver',
      class {
        constructor(callback: () => void) {
          overlayChanged = callback;
        }
        observe() {}
        disconnect() {}
      },
    );
    try {
      render(frame({ topOverlayRef: { current: overlay } }));
      expect(fakeMap.fitBounds).toHaveBeenCalledTimes(1);

      overlayBottom = 160;
      act(() => overlayChanged());

      expect(fakeMap.fitBounds).toHaveBeenCalledTimes(2);
      expect(fakeMap.fitBounds.mock.calls[1]![1]).toMatchObject({
        padding: { top: 160 + TOP_OVERLAY_CLEARANCE },
      });
      act(() => overlayChanged());
      expect(fakeMap.fitBounds).toHaveBeenCalledTimes(2);
    } finally {
      vi.unstubAllGlobals();
    }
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
