import type { RefObject } from 'react';
import type { MapRef } from 'react-map-gl/maplibre';

/** Room in px that the page's own panels cover at each edge of the map. */
export interface MapViewInsets {
  top: number;
  right: number;
  bottom: number;
  left: number;
}

/** A point the page keeps in view, such as the selected place. */
export interface MapPoint {
  latitude: number;
  longitude: number;
}

/** What the camera moves of one map share. */
export interface MapFlight {
  /** The room the camera leaves free; none, and the camera centres in the whole map. */
  insets?: MapViewInsets;
  /** Starts the move under way again, for insets that changed meanwhile. Null while there is none. */
  restart: (() => void) | null;
}
export type MapFlightRef = RefObject<MapFlight>;

/**
 * Starts a camera move the page asked for, centred in the uncovered part of the map. Without a
 * `flight`, or one without insets, it is the plain move.
 */
export function startFlight(
  map: MapRef,
  flight: MapFlightRef | undefined,
  move: (options: { padding?: MapViewInsets }) => void,
): void {
  const start = () => {
    const insets = flight?.current.insets;
    move(insets ? { padding: insets } : {});
    // Set after the move: the one it replaced has just ended, and its `moveend` cleared this.
    if (flight && insets) flight.current.restart = map.isMoving() ? start : null;
  };
  start();
}
