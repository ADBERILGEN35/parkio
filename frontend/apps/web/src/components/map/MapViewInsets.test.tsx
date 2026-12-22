import { act, render } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { MapFlight, MapPoint, MapViewInsets } from './mapFlight';
import { CenterInUncovered, FocusedMarkerInView } from './MapViewInsets';
import { ParkedCarFocus } from './ParkedCarFocus';
import { Recenter } from './Recenter';

/**
 * A map of 360 x 740 px, a pixel to the degree, whose moves run until the test ends them. As in
 * MapLibre, a new move ends the one under way, with its `moveend`.
 */
const map = vi.hoisted(() => {
  const state = {
    moving: false,
    padding: { top: 0, right: 0, bottom: 0, left: 0 },
    container: null as unknown as HTMLElement,
    listeners: [] as { run: () => void; once: boolean }[],
  };
  const endMove = () => {
    if (!state.moving) return;
    state.moving = false;
    const due = state.listeners;
    state.listeners = due.filter((listener) => !listener.once);
    due.forEach((listener) => listener.run());
  };
  const startMove = (options: { padding?: typeof state.padding }) => {
    endMove();
    if (options.padding) state.padding = options.padding;
    state.moving = true;
  };
  return {
    state,
    endMove,
    drag: () => startMove({}),
    easeTo: vi.fn(startMove),
    flyTo: vi.fn(startMove),
    panBy: vi.fn(),
    jumpTo: vi.fn((options: { padding?: typeof state.padding }) => {
      startMove(options);
      endMove();
    }),
    isMoving: () => state.moving,
    getZoom: () => 15,
    getPadding: () => state.padding,
    getContainer: () => state.container,
    project: ([x, y]: [number, number]) => ({ x, y }),
    on: (_type: string, run: () => void) => void state.listeners.push({ run, once: false }),
    once: (_type: string, run: () => void) => void state.listeners.push({ run, once: true }),
    off: (_type: string, run: () => void) => {
      state.listeners = state.listeners.filter((listener) => listener.run !== run);
    },
  };
});

vi.mock('react-map-gl/maplibre', () => ({ useMap: () => ({ current: map }) }));

const HALF_SHEET: MapViewInsets = { top: 88, right: 0, bottom: 356, left: 0 };
const LOW_SHEET: MapViewInsets = { ...HALF_SHEET, bottom: 88 };

beforeEach(() => {
  const container = document.createElement('div');
  Object.defineProperties(container, { clientWidth: { value: 360 }, clientHeight: { value: 740 } });
  container.getBoundingClientRect = () => new DOMRect(0, 0, 360, 740);
  document.body.append(container);
  Object.assign(map.state, {
    moving: false,
    padding: { top: 0, right: 0, bottom: 0, left: 0 },
    container,
    listeners: [],
  });
  vi.clearAllMocks();
});

afterEach(() => map.state.container.remove());

describe('CenterInUncovered', () => {
  const flight = { current: { restart: null } as MapFlight };
  beforeEach(() => {
    flight.current = { restart: null };
  });

  function Moves({
    insets,
    center = { lat: 370, lng: 180 },
    keepInView,
    car = null,
  }: {
    insets: MapViewInsets;
    center?: { lat: number; lng: number };
    keepInView?: MapPoint | null;
    car?: { latitude: number; longitude: number; token: number } | null;
  }) {
    return (
      <>
        <CenterInUncovered insets={insets} flight={flight} keepInView={keepInView} />
        <Recenter lat={center.lat} lng={center.lng} zoom={15} flight={flight} />
        <ParkedCarFocus request={car} flight={flight} />
      </>
    );
  }

  it('centres the first view and every place the page goes to in the part left free', () => {
    const { rerender } = render(<Moves insets={HALF_SHEET} />);

    expect(map.jumpTo).toHaveBeenCalledWith({ padding: HALF_SHEET });
    expect(map.easeTo).toHaveBeenLastCalledWith(
      expect.objectContaining({ center: [180, 370], padding: HALF_SHEET }),
    );

    rerender(<Moves insets={HALF_SHEET} car={{ latitude: 38, longitude: 27, token: 1 }} />);
    expect(map.flyTo).toHaveBeenLastCalledWith(
      expect.objectContaining({ center: [27, 38], padding: HALF_SHEET }),
    );
  });

  it('keeps the middle of the free part in place when the sheet goes down', () => {
    const { rerender } = render(<Moves insets={HALF_SHEET} />);
    act(() => map.endMove());
    map.easeTo.mockClear();

    rerender(<Moves insets={LOW_SHEET} />);

    expect(map.easeTo).toHaveBeenCalledTimes(1);
    expect(map.easeTo).toHaveBeenCalledWith({ padding: LOW_SHEET, duration: 280 });
  });

  it('takes a move under way to the same place when the free part changes meanwhile', () => {
    const { rerender } = render(<Moves insets={HALF_SHEET} />);
    expect(map.state.moving).toBe(true);
    map.easeTo.mockClear();

    rerender(<Moves insets={LOW_SHEET} />);

    expect(map.easeTo).toHaveBeenCalledTimes(1);
    expect(map.easeTo).toHaveBeenCalledWith(
      expect.objectContaining({ center: [180, 370], padding: LOW_SHEET }),
    );
  });

  it('leaves the map still when only the top changes, and centres the next move by it', () => {
    const { rerender } = render(<Moves insets={HALF_SHEET} />);
    act(() => map.endMove());
    map.easeTo.mockClear();
    const withNotice = { ...HALF_SHEET, top: 150 };

    rerender(<Moves insets={withNotice} />);
    expect(map.easeTo).not.toHaveBeenCalled();

    rerender(<Moves insets={withNotice} center={{ lat: 300, lng: 100 }} />);
    expect(map.easeTo).toHaveBeenCalledWith(
      expect.objectContaining({ center: [100, 300], padding: withNotice }),
    );
  });

  it("waits for the user's own move to end", () => {
    const { rerender } = render(<Moves insets={HALF_SHEET} />);
    act(() => map.endMove());
    map.easeTo.mockClear();
    map.drag();

    rerender(<Moves insets={LOW_SHEET} />);
    expect(map.easeTo).not.toHaveBeenCalled();

    act(() => map.endMove());
    expect(map.easeTo).toHaveBeenCalledWith({ padding: LOW_SHEET, duration: 280 });
  });

  it.each([
    ['brings the selected place in when its card would cover it', 560, true],
    ['leaves the view alone around a selected place that stays visible', 330, false],
    ["brings in a place whose marker the map's edge cuts through", 750, true],
    ['does not fetch back a place the user has moved out of the map', 900, false],
  ])('%s', (_, latitude, comes) => {
    const { rerender } = render(<Moves insets={LOW_SHEET} />);
    act(() => map.endMove());
    map.easeTo.mockClear();
    const withCard = { ...LOW_SHEET, bottom: 300 };

    rerender(<Moves insets={withCard} keepInView={{ latitude, longitude: 180 }} />);

    expect(map.easeTo).toHaveBeenCalledTimes(1);
    expect(map.easeTo).toHaveBeenCalledWith({
      padding: withCard,
      ...(comes ? { center: [180, latitude] } : {}),
      duration: 280,
    });
  });
});

describe('FocusedMarkerInView', () => {
  /** A marker of 44 px around the given point, with a button as the page's markers have. */
  function addMarker(x: number, y: number) {
    const marker = document.createElement('div');
    marker.className = 'maplibregl-marker';
    marker.getBoundingClientRect = () => new DOMRect(x - 22, y - 22, 44, 44);
    const button = document.createElement('button');
    marker.append(button);
    map.state.container.append(marker);
    return button;
  }
  const originalElementFromPoint = document.elementFromPoint;
  afterEach(() => {
    document.elementFromPoint = originalElementFromPoint;
  });

  it.each([
    ['under the sheet', 180, 600],
    ['outside the map', 500, 200],
    ['under the search row', 180, 60],
  ])('brings a marker into the free part when the keyboard reaches it %s', (_, x, y) => {
    const button = addMarker(x, y);
    document.elementFromPoint = () => button;
    render(<FocusedMarkerInView insets={HALF_SHEET} />);

    button.focus();

    // The middle of the free part is 180, (88 + 740 - 356) / 2.
    expect(map.panBy).toHaveBeenCalledTimes(1);
    expect(map.panBy).toHaveBeenCalledWith(
      [x - 180, y - 236],
      { duration: 200 },
      { originalEvent: expect.any(FocusEvent) },
    );
  });

  it("brings out a marker that lies in the free part, but under one of the page's cards", () => {
    const button = addMarker(180, 200);
    const card = document.createElement('div');
    document.elementFromPoint = () => card;
    render(<FocusedMarkerInView insets={HALF_SHEET} />);

    button.focus();

    expect(map.panBy).toHaveBeenCalledTimes(1);
  });

  it('leaves the map still for a marker in plain view', () => {
    const button = addMarker(180, 200);
    document.elementFromPoint = () => button;
    render(<FocusedMarkerInView insets={HALF_SHEET} />);

    button.focus();

    expect(map.panBy).not.toHaveBeenCalled();
  });
});
