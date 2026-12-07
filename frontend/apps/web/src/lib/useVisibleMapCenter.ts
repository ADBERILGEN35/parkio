import { useCallback, useRef, useState } from 'react';
import { isValidLatLng, type LatLng } from '@parkio/geo';

export interface VisibleMapCenter {
  /** The centre of the map as the user sees it: what place search should prefer. */
  visibleCenter: LatLng;
  /** Pass to the map's `onViewCenterChange`, which reports each settled view. */
  onViewCenterChange: (next: LatLng) => void;
}

/**
 * The centre of the map the user is looking at, for place search to prefer (#811).
 *
 * It starts at `center`, the point the page puts the map on, and follows the view each time it
 * settles, so after the user pans from İzmir to Ankara a search prefers Ankara. When the page sets
 * a new `center` (a chosen place, "use my location"), the map moves there and so does this point.
 * Panning never changes `center` itself, which stays the parking search's centre.
 *
 * A move within the same tenth of a degree (about 10 km) keeps the point as it was: the search
 * sends it rounded to that, so the page need not re-render for it.
 */
export function useVisibleMapCenter(center: LatLng): VisibleMapCenter {
  const [pageCenter, setPageCenter] = useState(center);
  const [viewCenter, setViewCenter] = useState<LatLng | null>(null);
  if (!sameLatLng(pageCenter, center)) {
    // The page moved the map: forget where the user had panned to.
    setPageCenter(center);
    setViewCenter(null);
  }
  const centerRef = useRef(center);
  centerRef.current = center;

  const onViewCenterChange = useCallback((next: LatLng) => {
    if (!isValidLatLng(next.lat, next.lng)) return;
    setViewCenter((previous) =>
      sameSearchArea(previous ?? centerRef.current, next) ? previous : { lat: next.lat, lng: next.lng },
    );
  }, []);

  return { visibleCenter: viewCenter ?? center, onViewCenterChange };
}

function sameLatLng(a: LatLng, b: LatLng): boolean {
  return a.lat === b.lat && a.lng === b.lng;
}

/** The same tenth of a degree, the precision the place search sends the point at. */
function sameSearchArea(a: LatLng, b: LatLng): boolean {
  return (
    Math.round(a.lat * 10) === Math.round(b.lat * 10) &&
    Math.round(a.lng * 10) === Math.round(b.lng * 10)
  );
}
