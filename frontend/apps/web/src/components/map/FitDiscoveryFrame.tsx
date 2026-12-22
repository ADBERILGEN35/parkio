import { LngLatBounds } from 'maplibre-gl';
import { useEffect, useRef } from 'react';
import { useMap } from 'react-map-gl/maplibre';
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

export interface FitDiscoveryFrameProps {
  /** Discovery anchor (user location or destination) — always included in the frame. */
  anchor: LatLng;
  /** Renderable municipal parking coordinates currently shown as green pins. */
  points: readonly LatLng[];
  /** Stable key for the current discovery response (origin + facility ids). */
  revision: string;
  /** When false, skip framing (e.g. while a fetch is in flight). */
  enabled: boolean;
  /**
   * Controls drawn over the top of the map. The frame keeps every point at least a marker's half height
   * below them, so no marker starts under them (Asana 1219147334320125).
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
  topOverlayRef,
}: FitDiscoveryFrameProps) {
  const { current: map } = useMap();
  const appliedRevisionRef = useRef<string | null>(null);
  const openedAtRef = useRef(anchor);

  useEffect(() => {
    if (!map || !enabled || points.length === 0) return;
    if (appliedRevisionRef.current === revision) return;

    // The first frame of a map that opened on this anchor is where the map starts, not a move: an
    // animation there would download the tiles of every zoom level on its way.
    const opening =
      appliedRevisionRef.current === null &&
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

      const topInset = mapTopInset(map.getContainer(), topOverlayRef);
      map.fitBounds(bounds, {
        padding: { ...FIT_PADDING, top: Math.max(FIT_PADDING.top, topInset + TOP_OVERLAY_CLEARANCE) },
        maxZoom: MAX_FIT_ZOOM,
        duration: opening ? 0 : 700,
      });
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
  }, [map, enabled, revision, anchor.lat, anchor.lng, points, topOverlayRef]);

  return null;
}
