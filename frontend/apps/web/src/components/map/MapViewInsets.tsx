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
    holds: (x: number, y: number) =>
      x >= left + MARKER_MARGIN &&
      x <= right - MARKER_MARGIN &&
      y >= top + MARKER_MARGIN &&
      y <= bottom - MARKER_MARGIN,
  };
}

const sameInsets = (a: MapViewInsets, b: MapViewInsets) =>
  a.top === b.top && a.right === b.right && a.bottom === b.bottom && a.left === b.left;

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
  const latitude = keepInView?.latitude ?? null;
  const longitude = keepInView?.longitude ?? null;

  useLayoutEffect(() => {
    flight.current.insets = insets;
  }, [flight, insets]);

  useEffect(() => {
    if (!map) return;
    const onMoveEnd = () => {
      flight.current.restart = null;
      adjustingRef.current = false;
    };
    map.on('moveend', onMoveEnd);
    return () => {
      map.off('moveend', onMoveEnd);
    };
  }, [flight, map]);

  useEffect(() => {
    if (!map) return;
    const before = appliedRef.current;
    const center: [number, number] | null =
      longitude === null || latitude === null ? null : [longitude, latitude];
    const done = () => {
      appliedRef.current = { map, insets, kept: center && center.join() };
    };
    if (before?.map !== map) {
      done();
      map.jumpTo({ padding: insets });
      return;
    }
    if (flight.current.restart && !sameInsets(before.insets, insets)) {
      done();
      flight.current.restart();
      return;
    }
    const panelMoved = !sameInsets({ ...before.insets, top: insets.top }, insets);
    const picked = center !== null && center.join() !== before.kept;
    const apply = () => {
      done();
      const from = uncovered(map, map.getPadding());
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
    if (!panelMoved && !picked) {
      done();
      return;
    }
    // The user is moving the map: their move ends first.
    if (!map.isMoving() || adjustingRef.current) {
      apply();
      return;
    }
    map.once('moveend', apply);
    return () => {
      map.off('moveend', apply);
    };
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
      const origin = container.getBoundingClientRect();
      const box = marker.getBoundingClientRect();
      const x = box.left + box.width / 2 - origin.left;
      const y = box.top + box.height / 2 - origin.top;
      const free = uncovered(map, insetsRef.current);
      const top = free.holds(x, y) ? document.elementFromPoint(x + origin.left, y + origin.top) : null;
      if (top && container.contains(top)) return;
      // The key press goes with the move: the page counts a move with a browser event as the user's.
      map.panBy([x - free.x, y - free.y], { duration: 200 }, { originalEvent: event });
    };
    container.addEventListener('focusin', onFocusIn);
    return () => container.removeEventListener('focusin', onFocusIn);
  }, [map]);

  return null;
}
