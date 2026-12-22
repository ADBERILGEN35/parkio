import { useEffect, useRef } from 'react';
import { useMap } from 'react-map-gl/maplibre';
import { DETAIL_ZOOM } from './mapConfig';
import { startFlight, type MapFlightRef } from './mapFlight';
import { isUsableParkedCoordinate, type ParkedCarFocusRequest } from './parkedCarCoords';

/**
 * Shared map-focus path for the parked car and for a result chosen in the list. Must render
 * inside react-map-gl `<Map>`. No-ops until the map instance exists; retries when the map
 * becomes ready. Zooms in to the detail zoom, never out of a closer view.
 */
export function ParkedCarFocus({
  request,
  answered = null,
  flight,
}: {
  request: ParkedCarFocusRequest | null;
  /** The request a map made anew needs no move for, as in `Recenter`. */
  answered?: ParkedCarFocusRequest | null;
  /** As in `Recenter`. */
  flight?: MapFlightRef;
}) {
  const { current: map } = useMap();
  const appliedTokenRef = useRef(answered?.token ?? null);

  useEffect(() => {
    if (!map || !request) return;
    if (appliedTokenRef.current === request.token) return;
    if (!isUsableParkedCoordinate(request.latitude, request.longitude)) return;
    appliedTokenRef.current = request.token;
    const zoom = Math.max(map.getZoom(), DETAIL_ZOOM);
    startFlight(map, flight, (options) =>
      map.flyTo({ center: [request.longitude, request.latitude], zoom, duration: 800, ...options }),
    );
  }, [flight, map, request]);

  return null;
}