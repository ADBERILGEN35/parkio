import { useEffect, useLayoutEffect, useRef } from 'react';
import { useMap, type MapRef } from 'react-map-gl/maplibre';
import type { MapFlightRef, MapPoint, MapViewInsets } from './mapFlight';

const HALF_MARKER = 20;
/** Half a marker and a little air: how far inside the uncovered part a marker's centre must lie. */
const MARKER_MARGIN = HALF_MARKER + 8;

/** Where the centre of the uncovered part lies, and whether a point lies well inside that part. */
function uncovered(map: MapRef, insets: Partial<MapViewInsets>) {
  const { clientWidth: width, clientHeight: height } = map.getContainer();
  const { top = 0, left = 0 } = insets;
  const right = width - (insets.right ?? 0);
  const bottom = height - (insets.bottom ?? 0);
  return {
    x: (left + right) / 2,
    y: (top + bottom) / 2,
    width: right - left,
    height: bottom - top,
    holds: (x: number, y: number) =>
      x >= left + MARKER_MARGIN &&
      x <= right - MARKER_MARGIN &&
      y >= top + MARKER_MARGIN &&
      y <= bottom - MARKER_MARGIN,
  };
}

/** Steps from the middle of the free part, in parts of its size, nearest first. */
const STEPS = [0, -0.2, 0.2, -0.35, 0.35];
const LANDINGS = STEPS.flatMap((dx) => STEPS.map((dy) => [dx, dy] as const)).sort(
  (a, b) => Math.hypot(...a) - Math.hypot(...b),
);

/** Whether the panels beside and below the map cover the same room. A move can end a hair beside its goal. */
const samePanels = (a: Partial<MapViewInsets>, b: MapViewInsets) =>
  (['right', 'bottom', 'left'] as const).every((edge) => Math.abs((a[edge] ?? 0) - b[edge]) < 1);

/**
 * Keeps the view centred in the part of the map that `insets` leaves free. When a panel opens or
 * closes, the same place stays in the middle of what is left; `keepInView` (the selected place) comes
 * there instead if it would end up covered. A change at the top alone waits for the next move: a notice
 * or a button that appears there must not push the map away under the user's finger.
 *
 * Must render inside react-map-gl `<Map>`, before the components that move it.
 */
export function CenterInUncovered({
  insets,
  flight,
  keepInView = null,
}: {
  insets: MapViewInsets;
  flight: MapFlightRef;
  keepInView?: MapPoint | null;
}) {
  const { current: map } = useMap();
  const appliedRef = useRef<{ map: MapRef; insets: MapViewInsets; kept: string | null } | null>(null);
  /** The move under way is this component's own: it may be replaced at once. */
  const adjustingRef = useRef(false);
  const settleRef = useRef(() => {});
  const latitude = keepInView?.latitude ?? null;
  const longitude = keepInView?.longitude ?? null;

  useLayoutEffect(() => {
    flight.current.insets = insets;
  }, [flight, insets]);

  useEffect(() => {
    if (!map) return;
    let frame = 0;
    const onMoveEnd = () => {
      flight.current.restart = null;
      adjustingRef.current = false;
      cancelAnimationFrame(frame);
      // The next move may have ended this one. It starts only after this event, and a gesture only with
      // the map's next frame: a move started before that would be lost, or would stop the gesture.
      frame = requestAnimationFrame(() => {
        if (!map.isMoving()) settleRef.current();
      });
    };
    map.on('moveend', onMoveEnd);
    return () => {
      map.off('moveend', onMoveEnd);
      cancelAnimationFrame(frame);
    };
  }, [flight, map]);

  useEffect(() => {
    if (!map) return;
    const before = appliedRef.current;
    const center: [number, number] | null =
      longitude === null || latitude === null ? null : [longitude, latitude];
    const applied = { map, insets, kept: before?.map === map && center ? before.kept : null };
    appliedRef.current = applied;
    /** Makes up for what the camera has missed: a panel's change, also one cut short, and a new place. */
    const settle = () => {
      const padding = map.getPadding();
      const panelMoved = !samePanels((adjustingRef.current && before?.insets) || padding, insets);
      const place = center && center.join();
      const picked = place !== applied.kept;
      applied.kept = place;
      if (!panelMoved && !picked) return;
      const from = uncovered(map, padding);
      const to = uncovered(map, insets);
      const at = center && map.project(center);
      const { clientWidth, clientHeight } = map.getContainer();
      const covered =
        at !== null &&
        // Wholly outside the map the user has left it behind: it is not fetched back.
        at.x > -HALF_MARKER && at.x < clientWidth + HALF_MARKER &&
        at.y > -HALF_MARKER && at.y < clientHeight + HALF_MARKER &&
        !to.holds(at.x + to.x - from.x, at.y + to.y - from.y);
      if (!panelMoved && !covered) return;
      map.easeTo({ padding: insets, ...(covered && center ? { center } : {}), duration: 280 });
      adjustingRef.current = map.isMoving();
    };
    settleRef.current = settle;
    if (before?.map !== map) map.jumpTo({ padding: insets });
    else if (flight.current.restart && !(samePanels(before.insets, insets) && before.insets.top === insets.top)) {
      flight.current.restart();
    } else if (!map.isMoving() || adjustingRef.current) {
      settle();
    } // Else the user, or the page, is moving the map: that move ends first.
  }, [flight, insets, latitude, longitude, map]);

  return null;
}

/**
 * Brings a marker the keyboard focus lands on into view, when it lies outside the map or under one of
 * the page's panels. A marker taken with the pointer is in view already.
 */
export function FocusedMarkerInView({ insets }: { insets: MapViewInsets }) {
  const { current: map } = useMap();
  const insetsRef = useRef(insets);
  useLayoutEffect(() => {
    insetsRef.current = insets;
  });

  useEffect(() => {
    const container = map?.getContainer();
    if (!map || !container) return;
    const onFocusIn = (event: FocusEvent) => {
      const target = event.target as Element;
      const marker = target.closest('.maplibregl-marker');
      if (!marker || !target.matches(':focus-visible')) return;
      // To reach a marker outside the map the browser has scrolled the clipped map box. MapLibre takes
      // that back, but only after this event: the marker would seem to be in view.
      container.scrollTop = 0;
      container.scrollLeft = 0;
      const origin = container.getBoundingClientRect();
      const box = marker.getBoundingClientRect();
      const x = box.left + box.width / 2 - origin.left;
      const y = box.top + box.height / 2 - origin.top;
      const free = uncovered(map, insetsRef.current);
      // The page's cards and search panel are not in the insets everywhere, and the map has buttons of
      // its own: look what lies on top.
      const clear = (atX: number, atY: number) => {
        const top = document.elementFromPoint(atX + origin.left, atY + origin.top);
        return top !== null && map.getCanvasContainer().contains(top);
      };
      if (free.holds(x, y) && clear(x, y)) return;
      const [toX, toY] = LANDINGS.map(([dx, dy]) => [free.x + dx * free.width, free.y + dy * free.height]).find(
        ([atX, atY]) =>
          [-HALF_MARKER, HALF_MARKER].every(
            (by) => clear(atX + by, atY + by) && clear(atX + by, atY - by),
          ),
      ) ?? [free.x, free.y];
      // The key press goes with the move: the page counts a move with a browser event as the user's.
      map.panBy([x - toX, y - toY], { duration: 200 }, { originalEvent: event });
    };
    container.addEventListener('focusin', onFocusIn);
    return () => container.removeEventListener('focusin', onFocusIn);
  }, [map]);

  return null;
}
