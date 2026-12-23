import { act, render } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { MapFlight, MapPoint, MapViewInsets } from './mapFlight';
import { CenterInUncovered, FocusedMarkerInView } from './MapViewInsets';
import { ParkedCarFocus } from './ParkedCarFocus';
import { Recenter } from './Recenter';

/**
 * A map of 360 x 740 px, a pixel to the degree, whose moves run until the test ends them. As in
 * MapLibre, a new move ends the one under way, with its `moveend`, and so does a press on the map,
 * which counts as moving only once it becomes a drag.
 */
const map = vi.hoisted(() => {
  const state = {
    moving: false,
    padding: { top: 0, right: 0, bottom: 0, left: 0 },
    container: null as unknown as HTMLElement,
    /** The part of the container that holds the markers. The page's map buttons lie beside it. */
    canvas: null as unknown as HTMLElement,
    listeners: [] as { type: string; run: () => void }[],
  };
  const fire = (type: string) =>
    state.listeners.filter((listener) => listener.type === type).forEach((listener) => listener.run());
  const endMove = () => {
    if (!state.moving) return;
    state.moving = false;
    fire('moveend');
  };
  const startMove = (options: { padding?: typeof state.padding }) => {
    endMove();
    if (options.padding) state.padding = options.padding;
    state.moving = true;
  };
  return {
    state,
    endMove,
    /** A zoom button, or the wheel. */
    zoom: () => startMove({}),
    drag: () => {
      startMove({});
      fire('dragstart');
    },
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
    getCanvasContainer: () => state.canvas,
    project: ([x, y]: [number, number]) => ({ x, y }),
    on: (type: string, run: () => void) => void state.listeners.push({ type, run }),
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
  const canvas = document.createElement('div');
  container.append(canvas);
  document.body.append(container);
  Object.assign(map.state, {
    moving: false,
    padding: { top: 0, right: 0, bottom: 0, left: 0 },
    container,
    canvas,
    listeners: [],
  });
  vi.clearAllMocks();
});

afterEach(() => map.state.container.remove());

const nextFrame = () => act(() => new Promise<void>((resolve) => requestAnimationFrame(() => resolve())));

/** Ends the move under way and gives the page the frame in which it finds the map at rest. */
const rest = () => {
  map.endMove();
  return nextFrame();
};

// jsdom has no PointerEvent: a mouse event of that name with an id of its own.
const pointer = (type: string, { button = 0, pointerId = 1, isPrimary = true } = {}) =>
  Object.assign(new MouseEvent(type, { bubbles: true, button }), { pointerId, isPrimary });
const press = (finger = {}) => {
  map.state.canvas.dispatchEvent(pointer('pointerdown', finger));
  map.endMove();
};
const release = (finger = {}) => window.dispatchEvent(pointer('pointerup', finger));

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

  it('keeps the middle of the free part in place when the sheet goes down', async () => {
    const { rerender } = render(<Moves insets={HALF_SHEET} />);
    await rest();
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

  it('leaves the map still when only the top changes, and centres the next move by it', async () => {
    const { rerender } = render(<Moves insets={HALF_SHEET} />);
    await rest();
    map.easeTo.mockClear();
    const withNotice = { ...HALF_SHEET, top: 150 };

    rerender(<Moves insets={withNotice} />);
    expect(map.easeTo).not.toHaveBeenCalled();

    rerender(<Moves insets={withNotice} center={{ lat: 300, lng: 100 }} />);
    expect(map.easeTo).toHaveBeenCalledWith(
      expect.objectContaining({ center: [100, 300], padding: withNotice }),
    );
  });

  it('finishes a change that another move, such as a zoom button, has cut short', async () => {
    const { rerender } = render(<Moves insets={HALF_SHEET} />);
    await rest();
    rerender(<Moves insets={LOW_SHEET} />);
    // Some way into the move, which stops there.
    map.state.padding = { ...HALF_SHEET, bottom: 290 };
    map.easeTo.mockClear();
    map.zoom();
    await nextFrame();
    expect(map.easeTo).not.toHaveBeenCalled();

    await rest();

    expect(map.easeTo).toHaveBeenCalledTimes(1);
    expect(map.easeTo).toHaveBeenCalledWith({ padding: LOW_SHEET, duration: 280 });
    await rest();
    expect(map.easeTo).toHaveBeenCalledTimes(1);
  });

  it('does not lose a change to a second move that replaces the first at once', async () => {
    const { rerender } = render(<Moves insets={HALF_SHEET} />);
    await rest();
    map.zoom();
    rerender(<Moves insets={LOW_SHEET} />);
    map.easeTo.mockClear();

    // The end of the first move is the start of the second: a move the page starts in between is lost.
    map.zoom();
    await nextFrame();
    expect(map.easeTo).not.toHaveBeenCalled();
    await rest();

    expect(map.easeTo).toHaveBeenCalledTimes(1);
    expect(map.easeTo).toHaveBeenCalledWith({ padding: LOW_SHEET, duration: 280 });
  });

  it('goes straight on to a second change of the sheet', async () => {
    const { rerender } = render(<Moves insets={HALF_SHEET} />);
    await rest();
    rerender(<Moves insets={LOW_SHEET} />);
    map.easeTo.mockClear();

    rerender(<Moves insets={HALF_SHEET} />);

    expect(map.easeTo).toHaveBeenCalledWith({ padding: HALF_SHEET, duration: 280 });
  });

  it('leaves the map alone while a finger that stopped it stays on it, and through the drag it begins', async () => {
    const { rerender } = render(<Moves insets={HALF_SHEET} />);
    await rest();
    rerender(<Moves insets={LOW_SHEET} />);
    map.state.padding = { ...HALF_SHEET, bottom: 290 };
    map.easeTo.mockClear();

    press();
    await nextFrame();
    map.drag();
    await nextFrame();
    // The finger lies still, at the end of its way.
    await rest();
    expect(map.easeTo).not.toHaveBeenCalled();

    release();
    await nextFrame();
    expect(map.easeTo).toHaveBeenCalledTimes(1);
    expect(map.easeTo).toHaveBeenCalledWith({ padding: LOW_SHEET, duration: 280 });
  });

  it('follows a sheet that moves under a finger resting on the map once the finger is lifted', async () => {
    const { rerender } = render(<Moves insets={HALF_SHEET} />);
    await rest();
    press();
    map.easeTo.mockClear();

    rerender(<Moves insets={LOW_SHEET} />);
    await nextFrame();
    expect(map.easeTo).not.toHaveBeenCalled();
    release();
    // Not at once: the map has yet to hear of the release itself.
    expect(map.easeTo).not.toHaveBeenCalled();
    await nextFrame();

    expect(map.easeTo).toHaveBeenCalledWith({ padding: LOW_SHEET, duration: 280 });
  });

  it.each<[string, () => void, (() => void) | null]>([
    ['when the browser takes the touch over', () => window.dispatchEvent(pointer('pointercancel')), null],
    [
      'when both of two fingers are lifted, the first one first',
      () => {
        press({ pointerId: 2, isPrimary: false });
        release();
      },
      () => release({ pointerId: 2 }),
    ],
    [
      'when both of two fingers are lifted, the second one first',
      () => {
        press({ pointerId: 2, isPrimary: false });
        release({ pointerId: 2 });
      },
      () => release(),
    ],
    [
      'at the next touch when a release never arrived',
      () => press({ pointerId: 3 }),
      () => release({ pointerId: 3 }),
    ],
  ])('follows the sheet %s', async (_, first, last) => {
    const { rerender } = render(<Moves insets={HALF_SHEET} />);
    await rest();
    press();
    rerender(<Moves insets={LOW_SHEET} />);
    map.easeTo.mockClear();

    first();
    await nextFrame();
    if (last) {
      expect(map.easeTo).not.toHaveBeenCalled();
      last();
      await nextFrame();
    }

    expect(map.easeTo).toHaveBeenCalledTimes(1);
    expect(map.easeTo).toHaveBeenCalledWith({ padding: LOW_SHEET, duration: 280 });
  });

  it('does not wait for a right button, whose release a menu can swallow', async () => {
    const { rerender } = render(<Moves insets={HALF_SHEET} />);
    await rest();
    map.state.canvas.dispatchEvent(pointer('pointerdown', { button: 2 }));
    map.easeTo.mockClear();

    rerender(<Moves insets={LOW_SHEET} />);

    expect(map.easeTo).toHaveBeenCalledWith({ padding: LOW_SHEET, duration: 280 });
  });

  it('starts no move when the page has gone meanwhile', async () => {
    const { rerender, unmount } = render(<Moves insets={HALF_SHEET} />);
    await rest();
    map.zoom();
    rerender(<Moves insets={LOW_SHEET} />);
    map.easeTo.mockClear();

    map.endMove();
    unmount();
    await nextFrame();

    expect(map.easeTo).not.toHaveBeenCalled();
  });

  it("does not follow up the user's move with one for a notice at the top", async () => {
    const { rerender } = render(<Moves insets={HALF_SHEET} />);
    await rest();
    rerender(<Moves insets={{ ...HALF_SHEET, top: 150 }} />);
    map.easeTo.mockClear();
    map.drag();

    await rest();

    expect(map.easeTo).not.toHaveBeenCalled();
  });

  it("waits for the user's own move to end", async () => {
    const { rerender } = render(<Moves insets={HALF_SHEET} />);
    await rest();
    map.easeTo.mockClear();
    map.drag();

    rerender(<Moves insets={LOW_SHEET} />);
    expect(map.easeTo).not.toHaveBeenCalled();

    await rest();
    expect(map.easeTo).toHaveBeenCalledWith({ padding: LOW_SHEET, duration: 280 });
  });

  it.each([
    ['brings the selected place in when its card would cover it', 560, true],
    ['leaves the view alone around a selected place that stays visible', 330, false],
    ["brings in a place whose marker the map's edge cuts through", 750, true],
    ['does not fetch back a place the user has moved out of the map', 900, false],
  ])('%s', async (_, latitude, comes) => {
    const { rerender } = render(<Moves insets={LOW_SHEET} />);
    await rest();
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

describe('CenterInUncovered with a place selected already', () => {
  const COVERED = { latitude: 560, longitude: 180 };

  function Page({ insets, place }: { insets: MapViewInsets; place: MapPoint | null }) {
    return (
      <>
        <CenterInUncovered insets={insets} flight={flight} keepInView={place} />
        <Recenter lat={370} lng={180} zoom={15} flight={flight} />
      </>
    );
  }
  const flight = { current: { restart: null } as MapFlight };
  beforeEach(() => {
    flight.current = { restart: null };
  });

  it('brings it in once the first view is there', async () => {
    render(<Page insets={HALF_SHEET} place={COVERED} />);
    expect(map.easeTo).toHaveBeenCalledTimes(1);

    await rest();

    expect(map.easeTo).toHaveBeenCalledTimes(2);
    expect(map.easeTo).toHaveBeenLastCalledWith({ padding: HALF_SHEET, center: [180, 560], duration: 280 });
  });

  it('brings it in again when it is chosen anew', async () => {
    const { rerender } = render(<Page insets={HALF_SHEET} place={COVERED} />);
    await rest();
    await rest();
    rerender(<Page insets={HALF_SHEET} place={null} />);
    map.easeTo.mockClear();

    rerender(<Page insets={HALF_SHEET} place={COVERED} />);

    expect(map.easeTo).toHaveBeenCalledWith({ padding: HALF_SHEET, center: [180, 560], duration: 280 });
  });

  it('brings it in again when it is chosen anew while the user moves the map', async () => {
    const { rerender } = render(<Page insets={HALF_SHEET} place={COVERED} />);
    await rest();
    await rest();
    map.drag();
    rerender(<Page insets={HALF_SHEET} place={null} />);
    rerender(<Page insets={HALF_SHEET} place={COVERED} />);
    map.easeTo.mockClear();

    await rest();

    expect(map.easeTo).toHaveBeenCalledWith({ padding: HALF_SHEET, center: [180, 560], duration: 280 });
  });

  it.each([
    ['drag', () => map.drag()],
    ['zoom', () => map.zoom()],
  ])('leaves it where a %s of the user has taken it', async (_, move) => {
    render(<Page insets={HALF_SHEET} place={COVERED} />);
    await rest();
    await rest();
    map.easeTo.mockClear();

    // The place still lies under the sheet on this map, whatever the move.
    move();
    await rest();

    expect(map.easeTo).not.toHaveBeenCalled();
  });

  it('brings it in when a panel covers it after an earlier drag', async () => {
    const { rerender } = render(<Page insets={LOW_SHEET} place={COVERED} />);
    await rest();
    map.drag();
    await rest();
    map.easeTo.mockClear();

    rerender(<Page insets={HALF_SHEET} place={COVERED} />);

    expect(map.easeTo).toHaveBeenCalledWith({ padding: HALF_SHEET, center: [180, 560], duration: 280 });
  });

  it('brings it in when a panel covers it while the map still glides after a drag', async () => {
    const { rerender } = render(<Page insets={LOW_SHEET} place={COVERED} />);
    await rest();
    press();
    map.drag();
    release();
    rerender(<Page insets={HALF_SHEET} place={COVERED} />);
    map.easeTo.mockClear();

    await rest();

    expect(map.easeTo).toHaveBeenCalledWith({ padding: HALF_SHEET, center: [180, 560], duration: 280 });
  });

  it('only makes room when a panel covers it while the user holds the map', async () => {
    const { rerender } = render(<Page insets={LOW_SHEET} place={COVERED} />);
    await rest();
    press();
    map.drag();
    rerender(<Page insets={HALF_SHEET} place={COVERED} />);
    map.easeTo.mockClear();

    release();
    await rest();

    expect(map.easeTo).toHaveBeenCalledTimes(1);
    expect(map.easeTo).toHaveBeenCalledWith({ padding: HALF_SHEET, duration: 280 });
  });

  it.each([
    ['when a panel covers it', HALF_SHEET, COVERED],
    ['when it is chosen', LOW_SHEET, { latitude: 700, longitude: 180 }],
  ])('brings it in %s under a finger that rests on the map, whatever was dragged before', async (_, insets, place) => {
    const before = insets === LOW_SHEET ? null : place;
    const { rerender } = render(<Page insets={LOW_SHEET} place={before} />);
    await rest();
    press();
    map.drag();
    release();
    await rest();

    press();
    rerender(<Page insets={insets} place={place} />);
    map.easeTo.mockClear();
    release();
    await nextFrame();

    expect(map.easeTo).toHaveBeenCalledWith({
      padding: insets,
      center: [180, place.latitude],
      duration: 280,
    });
  });

  it.each([
    ['when a panel covers it', HALF_SHEET, COVERED],
    ['when it is chosen', LOW_SHEET, { latitude: 700, longitude: 180 }],
  ])('brings it in %s under a finger that has stopped the glide of a drag', async (_, insets, place) => {
    const before = insets === LOW_SHEET ? null : place;
    const { rerender } = render(<Page insets={LOW_SHEET} place={before} />);
    await rest();
    press();
    map.drag();
    release();

    press();
    await nextFrame();
    rerender(<Page insets={insets} place={place} />);
    map.easeTo.mockClear();
    await nextFrame();
    // Not under the finger: a move started now would cut off the drag that it may begin.
    expect(map.easeTo).not.toHaveBeenCalled();
    release();
    await nextFrame();

    expect(map.easeTo).toHaveBeenCalledTimes(1);
    expect(map.easeTo).toHaveBeenCalledWith({
      padding: insets,
      center: [180, place.latitude],
      duration: 280,
    });
  });

  it('only makes room when the finger that stopped the glide drags the map after a panel covered it', async () => {
    const { rerender } = render(<Page insets={LOW_SHEET} place={COVERED} />);
    await rest();
    press();
    map.drag();
    release();
    press();
    rerender(<Page insets={HALF_SHEET} place={COVERED} />);
    map.easeTo.mockClear();

    map.drag();
    release();
    await rest();

    expect(map.easeTo).toHaveBeenCalledTimes(1);
    expect(map.easeTo).toHaveBeenCalledWith({ padding: HALF_SHEET, duration: 280 });
  });

  it('only makes room when a second finger comes down on a map in hand before a panel covers it', async () => {
    const { rerender } = render(<Page insets={LOW_SHEET} place={COVERED} />);
    await rest();
    press();
    map.drag();
    press({ pointerId: 2, isPrimary: false });
    rerender(<Page insets={HALF_SHEET} place={COVERED} />);
    map.easeTo.mockClear();

    release({ pointerId: 2, isPrimary: false });
    release();
    await rest();

    expect(map.easeTo).toHaveBeenCalledTimes(1);
    expect(map.easeTo).toHaveBeenCalledWith({ padding: HALF_SHEET, duration: 280 });
  });

  it('does not take it back from a user who stops the glide of their drag with another press', async () => {
    const { rerender } = render(<Page insets={LOW_SHEET} place={null} />);
    await rest();
    rerender(<Page insets={HALF_SHEET} place={COVERED} />);
    map.state.padding = { ...HALF_SHEET, bottom: 200 };
    map.easeTo.mockClear();

    press();
    map.drag();
    release();
    await nextFrame();
    press();
    release();
    await nextFrame();

    expect(map.easeTo).toHaveBeenCalledTimes(1);
    expect(map.easeTo).toHaveBeenCalledWith({ padding: HALF_SHEET, duration: 280 });
  });

  it.each([
    ['ends without a glide', () => map.endMove()],
    ['is stopped by a press', () => {
      press();
      release();
    }],
  ])('does not take it back when the next press follows at once on a drag that %s', async (_, end) => {
    const { rerender } = render(<Page insets={LOW_SHEET} place={null} />);
    await rest();
    rerender(<Page insets={HALF_SHEET} place={COVERED} />);
    map.state.padding = { ...HALF_SHEET, bottom: 200 };
    map.easeTo.mockClear();

    press();
    map.drag();
    release();
    end();
    press();
    release();
    await nextFrame();

    expect(map.easeTo).toHaveBeenCalledTimes(1);
    expect(map.easeTo).toHaveBeenCalledWith({ padding: HALF_SHEET, duration: 280 });
  });

  it("leaves it to a user who drags the map during the page's own move, in which it was chosen", async () => {
    const { rerender } = render(<Page insets={HALF_SHEET} place={null} />);
    rerender(<Page insets={HALF_SHEET} place={COVERED} />);
    map.easeTo.mockClear();

    map.drag();
    await rest();

    expect(map.easeTo).not.toHaveBeenCalled();
  });

  it.each([
    ['still brings it in when a zoom button cuts the way there short', () => map.zoom(), true],
    ['does not take it back from a user who drags the map on the way there', () => map.drag(), false],
  ])('%s', async (_, move, comes) => {
    const { rerender } = render(<Page insets={LOW_SHEET} place={null} />);
    await rest();
    rerender(<Page insets={HALF_SHEET} place={COVERED} />);
    map.state.padding = { ...HALF_SHEET, bottom: 200 };
    map.easeTo.mockClear();

    move();
    await rest();

    expect(map.easeTo).toHaveBeenCalledTimes(1);
    expect(map.easeTo).toHaveBeenCalledWith({
      padding: HALF_SHEET,
      ...(comes ? { center: [180, 560] } : {}),
      duration: 280,
    });
  });

  it("brings it in after the page's own move, when it was chosen during that move", async () => {
    const { rerender } = render(<Page insets={LOW_SHEET} place={null} />);

    rerender(<Page insets={HALF_SHEET} place={COVERED} />);
    expect(map.easeTo).toHaveBeenLastCalledWith(expect.objectContaining({ center: [180, 370] }));
    await rest();

    expect(map.easeTo).toHaveBeenLastCalledWith({ padding: HALF_SHEET, center: [180, 560], duration: 280 });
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
    map.state.canvas.append(marker);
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

  it("brings out a marker that lies behind the map's own buttons", () => {
    const button = addMarker(320, 200);
    const zoomIn = document.createElement('button');
    map.state.container.append(zoomIn);
    document.elementFromPoint = (x) => (x > 300 ? zoomIn : map.state.canvas);
    render(<FocusedMarkerInView insets={HALF_SHEET} />);

    button.focus();

    expect(map.panBy).toHaveBeenCalledWith([320 - 180, 200 - 236], { duration: 200 }, expect.anything());
  });

  it('is not misled by the scroll with which the browser reaches a marker outside the map', () => {
    const button = addMarker(180, 850);
    const { container } = map.state;
    // The browser has scrolled the clipped map box by the time the focus event comes; MapLibre undoes it later.
    button.parentElement!.getBoundingClientRect = () => new DOMRect(158, 828 - container.scrollTop, 44, 44);
    container.scrollTop = 600;
    document.elementFromPoint = () => button;
    render(<FocusedMarkerInView insets={HALF_SHEET} />);

    button.focus();

    expect(map.panBy).toHaveBeenCalledWith([0, 850 - 236], { duration: 200 }, expect.anything());
  });

  it("brings out a marker that lies in the free part, but under one of the page's cards", () => {
    const button = addMarker(180, 200);
    const card = document.createElement('div');
    document.elementFromPoint = () => card;
    render(<FocusedMarkerInView insets={HALF_SHEET} />);

    button.focus();

    expect(map.panBy).toHaveBeenCalledTimes(1);
  });

  it('takes a marker past a card that covers the middle of the free part', () => {
    const button = addMarker(180, 600);
    const card = document.createElement('div');
    // The card covers everything below 200: the middle of the free part, at 236, too.
    document.elementFromPoint = (_, y) => (y < 200 ? map.state.canvas : card);
    render(<FocusedMarkerInView insets={HALF_SHEET} />);

    button.focus();

    const [[x, y]] = map.panBy.mock.calls[0] as unknown as [[number, number]];
    expect(180 - x).toBeCloseTo(180);
    expect(600 - y).toBeGreaterThan(88 + 20);
    expect(600 - y).toBeLessThan(200 - 20);
  });

  it('leaves the map still for a marker in plain view', () => {
    const button = addMarker(180, 200);
    document.elementFromPoint = () => button;
    render(<FocusedMarkerInView insets={HALF_SHEET} />);

    button.focus();

    expect(map.panBy).not.toHaveBeenCalled();
  });
});
