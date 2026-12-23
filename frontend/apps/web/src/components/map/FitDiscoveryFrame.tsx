import { LngLatBounds } from 'maplibre-gl';
import { useCallback, useEffect, useRef } from 'react';
import { useMap, type MapRef } from 'react-map-gl/maplibre';
import type { LatLng } from './mapConfig';
import { mapTopInset, TOP_OVERLAY_CLEARANCE, type MapTopOverlayRef } from './mapTopInset';

/** Keep local discovery context readable after locate / destination framing. */
const MAX_FIT_ZOOM = 15;

const FIT_PADDING = {
  top: 140,
  bottom: 96,
  left: 48,
  right: 72,
} as const;

/** Room above the topmost point, in pixels: at least enough for a marker below the controls. */
function topPadding(map: MapRef, topOverlayRef: MapTopOverlayRef | undefined): number {
  return Math.max(FIT_PADDING.top, mapTopInset(map.getContainer(), topOverlayRef) + TOP_OVERLAY_CLEARANCE);
}

export interface FitDiscoveryFrameProps {
  /** Discovery anchor (user location or destination) — always included in the frame. */
  anchor: LatLng;
  /** Renderable municipal parking coordinates currently shown as green pins. */
  points: readonly LatLng[];
  /** Stable key for the search whose results are framed: another one is framed anew. */
  revision: string;
  /** When false, skip framing (e.g. while a fetch is in flight). */
  enabled: boolean;
  /** The closest the frame may come: a street, or the city for an anchor known only roughly. */
  maxZoom?: number;
  /** The revision a map made anew needs no frame for, as in `Recenter`. */
  answered?: string | null;
  /**
   * Controls drawn over the top of the map. The frame keeps every point at least a marker's half height
   * below them, so no marker starts under them (Asana 1219147334320125), also when a notice makes them
   * taller while the map still shows the frame.
   */
  topOverlayRef?: MapTopOverlayRef;
}

/**
 * Fits the map to the discovery anchor plus visible municipal markers so the
 * summary count and on-screen green pins stay coherent after locate/destination.
 * No-ops when there are no renderable parking points (Recenter owns empty locate).
 */
export function FitDiscoveryFrame({
  anchor,
  points,
  revision,
  enabled,
  maxZoom = MAX_FIT_ZOOM,
  answered = null,
  topOverlayRef,
}: FitDiscoveryFrameProps) {
  const { current: map } = useMap();
  const appliedRevisionRef = useRef(answered);
  const openedAtRef = useRef(anchor);
  /** The frame the map was given last. */
  const frameRef = useRef<{ bounds: LngLatBounds; top: number } | null>(null);
  /** Something else has moved the map since it opened, or since that frame. */
  const movedRef = useRef(false);

  useEffect(() => {
    if (!map) return;
    const onMoveStart = () => {
      movedRef.current = true;
    };
    map.on('movestart', onMoveStart);
    return () => {
      map.off('movestart', onMoveStart);
    };
  }, [map]);

  const fit = useCallback((target: MapRef, bounds: LngLatBounds, top: number, duration: number) => {
    frameRef.current = { bounds, top };
    // No room between the paddings, as on a phone on its side: the map stays where it is. MapLibre refuses
    // a frame with less than no room, and throws when exactly none is left and all points are one.
    if (target.getContainer().clientHeight <= top + FIT_PADDING.bottom) return;
    target.fitBounds(bounds, { padding: { ...FIT_PADDING, top }, maxZoom, duration });
    // The camera reports the start of this move before fitBounds returns.
    movedRef.current = false;
  }, [maxZoom]);

  useEffect(() => {
    if (!map || !enabled || points.length === 0) return;
    if (appliedRevisionRef.current === revision) return;

    // The first frame of a map that opened on this anchor is where the map starts, not a move: an
    // animation there would download the tiles of every zoom level on its way.
    const opening =
      appliedRevisionRef.current === null &&
      !movedRef.current &&
      openedAtRef.current.lat === anchor.lat &&
      openedAtRef.current.lng === anchor.lng;

    const apply = () => {
      if (appliedRevisionRef.current === revision) return;
      appliedRevisionRef.current = revision;

      const bounds = new LngLatBounds(
        [anchor.lng, anchor.lat],
        [anchor.lng, anchor.lat],
      );
      for (const point of points) {
        bounds.extend([point.lng, point.lat]);
      }

      fit(map, bounds, topPadding(map, topOverlayRef), opening ? 0 : 700);
    };

    if (opening) {
      apply();
      return;
    }

    // Let an in-flight Recenter easeTo settle briefly, then frame facilities. This does not wait for the
    // style: camera moves do not need it, and isStyleLoaded() can be false after the map's only 'load'
    // event, so waiting for that event could leave the map unframed.
    const timer = window.setTimeout(apply, 80);

    return () => window.clearTimeout(timer);
  }, [map, enabled, revision, anchor.lat, anchor.lng, points, topOverlayRef, fit]);

  useEffect(() => {
    const overlay = topOverlayRef?.current;
    if (!map || !enabled || !overlay || typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(() => {
      const frame = frameRef.current;
      if (!frame || movedRef.current) return;
      const top = topPadding(map, topOverlayRef);
      // More than half of the map is no notice but the list of a failed map, which leaves no room for
      // a frame. A map that loads after all is framed under that list: it is framed again once it closes.
      const mostOfMap = map.getContainer().clientHeight / 2;
      if (top > mostOfMap || (top <= frame.top && frame.top <= mostOfMap)) return;
      fit(map, frame.bounds, top, 300);
    });
    observer.observe(overlay);
    return () => observer.disconnect();
  }, [map, enabled, topOverlayRef, fit]);

  return null;
}
