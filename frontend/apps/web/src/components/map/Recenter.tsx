// Like the maps that use it, this component brings the map's setup along. That also keeps it out of
// the start-up files: Rollup folds a small chunk into a start-up one only when no module with side
// effects that the chunk needs would run earlier, and the setup module has one. Folded in, this
// file's `react-map-gl` import would bring the whole map library into the start-up files.
import './maplibreSetup';
import { useEffect, useRef } from 'react';
import { useMap } from 'react-map-gl/maplibre';
import { DEFAULT_MAP_ZOOM } from './mapConfig';
import { startFlight, type MapFlightRef } from './mapFlight';

export interface RecenterTarget {
  lat: number;
  lng: number;
  zoom?: number;
  requestKey?: number;
}

/**
 * Imperatively recenters the map when the target coordinates change — the map is
 * uncontrolled (it owns its view state after first render), so external updates
 * (geolocation, manual edits, map clicks) need this. The move is eased.
 *
 * - A new `lat`/`lng` keeps the user's current zoom level; a new `zoom` is applied with it.
 * - The first run applies `zoom` too: the map is created from the view the page had on its
 *   first render, and the page may already have asked for a closer one since (a location fix
 *   that arrived at once).
 * - A new `requestKey` is an explicit "take me there" (locate, a chosen place): the map goes
 *   back to the centre even when it is the point it was given before, and zooms in to `zoom`
 *   when it shows a wider area. It never zooms out a user who is closer already, also when
 *   the request brings a new `zoom`. A request for the city view, a position known only roughly,
 *   does zoom out: close up, the map would show a street that is likely the wrong one.
 * - `answered` is the target a map made anew needs no move for: it starts at the user's own view.
 */
export function Recenter({
  lat,
  lng,
  zoom,
  requestKey,
  answered = null,
  flight,
}: RecenterTarget & {
  answered?: RecenterTarget | null;
  /** Shared with {@link CenterInUncovered}: the centre then lies in the part of the map left free. */
  flight?: MapFlightRef;
}) {
  const { current: map } = useMap();
  const appliedRef = useRef<(RecenterTarget & { map: unknown }) | null>(null);

  useEffect(() => {
    if (!map) return;
    const applied = appliedRef.current?.map === map ? appliedRef.current : answered;
    // React runs effects twice on mount in development. A second move with nothing new would
    // read the zoom of the first one, which has only just begun, and cancel the closer view.
    if (
      applied &&
      applied.lat === lat &&
      applied.lng === lng &&
      applied.zoom === zoom &&
      applied.requestKey === requestKey
    ) {
      return;
    }
    appliedRef.current = { map, lat, lng, zoom, requestKey };
    let nextZoom = map.getZoom();
    if (zoom !== undefined) {
      if (applied === null) nextZoom = zoom;
      else if (requestKey !== applied.requestKey) nextZoom = zoom <= DEFAULT_MAP_ZOOM ? zoom : Math.max(nextZoom, zoom);
      else if (zoom !== applied.zoom) nextZoom = zoom;
    }
    startFlight(map, flight, (options) =>
      map.easeTo({ center: [lng, lat], zoom: nextZoom, duration: 600, ...options }),
    );
  }, [lat, lng, zoom, requestKey, answered, map, flight]);

  return null;
}
