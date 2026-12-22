import { useCallback, useRef, useState } from 'react';
import { haversineMeters, isValidLatLng, type LatLng } from '@parkio/geo';

/** How far the view must be from the search before another area is offered: the measures of /map. */
const MIN_DISTANCE_METERS = 250;
const VIEW_WIDTH_SHARE = 0.15;

export interface AreaSearchOffer {
  /** The centre of the area on the map, once the user has moved away from the search; else null. */
  area: LatLng | null;
  /** Pass to the map's `onViewCenterChange`, which reports each settled view. */
  onViewSettled: (view: LatLng, viewWidthMeters: number, byUser: boolean) => void;
}

/**
 * "Search this area" for a page that also frames its results: the frame can settle well away from
 * the searched point, so a view counts as moved away only when the user moved the map, and when it is
 * far from both the searched point (`origin`) and the view the page itself had last made. A view
 * whose centre the search (`radiusMeters`) did not reach is always far.
 *
 * `frameKey` changes with each search and each frame the page makes: the offer then starts over,
 * also when the page goes back to an earlier search.
 */
export function useAreaSearchOffer(
  origin: LatLng,
  frameKey: string,
  radiusMeters: number,
): AreaSearchOffer {
  const [area, setArea] = useState<LatLng | null>(null);
  const [seenFrameKey, setSeenFrameKey] = useState(frameKey);
  const searchRef = useRef({ origin, radiusMeters });
  searchRef.current = { origin, radiusMeters };
  const viewRef = useRef<{ madeByPage: LatLng | null; userMoved: boolean }>({ madeByPage: null, userMoved: false });
  if (seenFrameKey !== frameKey) {
    setSeenFrameKey(frameKey);
    setArea(null);
    viewRef.current = { madeByPage: null, userMoved: false };
  }

  const onViewSettled = useCallback((view: LatLng, viewWidthMeters: number, byUser: boolean) => {
    const search = searchRef.current;
    const state = viewRef.current;
    // The zoom buttons report no user event: after a drag they are the user's too.
    state.userMoved ||= byUser;
    if (!state.userMoved) {
      state.madeByPage = view;
      return;
    }
    const threshold = Math.min(
      Math.max(MIN_DISTANCE_METERS, VIEW_WIDTH_SHARE * viewWidthMeters),
      search.radiusMeters,
    );
    const away =
      isValidLatLng(view.lat, view.lng) &&
      haversineMeters(view, search.origin) > threshold &&
      (state.madeByPage === null || haversineMeters(view, state.madeByPage) > threshold);
    setArea(away ? view : null);
  }, []);

  return { area: seenFrameKey === frameKey ? area : null, onViewSettled };
}
