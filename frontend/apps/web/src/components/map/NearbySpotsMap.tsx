import { mapUnsupportedReason } from './maplibreSetup';
import { haversineMeters, wrapLongitude, type MunicipalFreshnessClock } from '@parkio/geo';
import type { MunicipalFacility, PublicSpot } from '@parkio/types';
import { Icon, cn, getSpotStatusVisual, getTrustFreshnessVisual } from '@parkio/ui';
import { memo, useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { useTranslation } from 'react-i18next';
import Map, { Marker, useMap } from 'react-map-gl/maplibre';
import { communityWarningText, spotCommunityWarning } from '@/lib/communityWarning';
import { freshnessLabel, spotStatusLabel } from '@/lib/localized-status';
import { DetachedAttribution } from './DetachedAttribution';
import { MapFloatingControls } from './MapFloatingControls';
import type { MapFlight, MapPoint, MapViewInsets } from './mapFlight';
import { CenterInUncovered, FocusedMarkerInView } from './MapViewInsets';
import { FitDiscoveryFrame, type FitDiscoveryFrameProps } from './FitDiscoveryFrame';
import { MunicipalFacilityMarker } from './MunicipalFacilityMarker';
import { fanOutMarkers } from './markerFanOut';
import { mapTopInset, type MapTopOverlayRef } from './mapTopInset';
import { ParkedCarFocus } from './ParkedCarFocus';
import { ParkedCarMarker } from './ParkedCarMarker';
import { isUsableParkedCoordinate, type ParkedCarFocusRequest } from './parkedCarCoords';
import { useMapLibreLocale } from './useMapLibreLocale';
import { trackProductEvent } from '@/services/productAnalytics';
import { DEFAULT_MAP_ZOOM, getMapStyle, type LatLng } from './mapConfig';
import { Recenter, type RecenterTarget } from './Recenter';

export interface ParkedCarMapState {
  latitude: number;
  longitude: number;
}

export interface NearbySpotsMapProps {
  center: LatLng;
  zoom?: number;
  /**
   * Bump to send the map to `center` again when the centre itself did not change: the user panned
   * away and asked for the same point once more (locate, the same place chosen twice).
   */
  recenterRequest?: number;
  spots: PublicSpot[];
  /** Municipal facilities — separate inventory; omit or [] when flag off. */
  municipalFacilities?: MunicipalFacility[];
  onPickCenter: (lat: number, lng: number) => void;
  /** Currently selected community spot id (controlled — the preview card lives outside). */
  selectedId?: string | null;
  /** Currently selected municipal facility id (mutually exclusive in the page). */
  selectedMunicipalId?: string | null;
  /** Selection changes (marker tap, or `null` when the map background is tapped). */
  onSelectSpot?: (id: string | null) => void;
  onSelectMunicipalFacility?: (id: string | null) => void;
  height?: number | string;
  onLocate?: () => void;
  locating?: boolean;
  showFloatingControls?: boolean;
  /**
   * When true, floating controls shift left for the MapPage results sidebar.
   * Public Explore has no sidebar — pass false so locate/zoom stay map-anchored.
   */
  floatingControlsSidebarOpen?: boolean;
  /** ACTIVE Parking Session coordinates for the dedicated parked-car marker. */
  parkedCar?: ParkedCarMapState | null;
  /** Visual emphasis for the parked-car marker (shared with the Active card focus). */
  parkedCarSelected?: boolean;
  /** Marker click — focuses the Active Parking Session experience (not Spot Detail). */
  onSelectParkedCar?: () => void;
  /** Imperative flyTo request from card / recenter / marker. */
  parkedCarFocusRequest?: ParkedCarFocusRequest | null;
  /** The same kind of request for a result chosen outside the map (the list's "show on map"). */
  resultFocusRequest?: ParkedCarFocusRequest | null;
  /** Compact floating recenter control; omitted when there is no ACTIVE session. */
  onFocusParkedCar?: () => void;
  /** Accessible region label for the interactive map surface. */
  ariaLabel?: string;
  /** Non-visual instructions describing how the map and markers behave. */
  ariaDescription?: string;
  /** Live summary announced when selection changes outside the list. */
  selectionSummary?: string | null;
  /** WP-SPA-08 destination pin — distinct from parking markers. */
  destinationMarker?: { latitude: number; longitude: number; label: string } | null;
  /** Community/municipal ref ids that appear in current recommendations. */
  recommendedRefIds?: ReadonlySet<string>;
  /**
   * Public Explore: fit map to discovery anchor + visible municipal pins so
   * summary counts match on-screen green markers after locate/destination.
   */
  discoveryFrame?: Omit<FitDiscoveryFrameProps, 'enabled'> & { enabled?: boolean };
  /**
   * Show the map's attribution in this element instead of the canvas corner. When the prop is given,
   * the canvas has no attribution of its own; `null` until the element mounts.
   */
  attributionTarget?: HTMLElement | null;
  /**
   * Show the notice about tiles that fail to load in this element instead of over the top of the
   * map, where the page's own top controls would cover it; `null` until the element mounts.
   */
  tileNoticeTarget?: HTMLElement | null;
  /**
   * Called once when the map style never becomes usable (CL-F20 / N-11). Tile/source errors after the
   * style has loaded stay on the map as a recoverable notice and do not fire this callback.
   */
  onStyleUnavailable?: () => void;
  /**
   * A page that can take the map back after a style failure passes this: the map then offers to
   * load again, and calls it once a style loads after that retry.
   */
  onStyleRecovered?: () => void;
  /**
   * Public Explore only (Asana 1219147334320125, owner decision 2026-10-05): municipal markers that would
   * cover one another, or share a point, fan out on a small ring, each tied to its true location by a dot
   * and a line. Only the drawn marker moves, by a pixel offset; coordinates, names, selection and the Tab
   * order stay as they are. The focused or selected marker is drawn on top. /map does not pass it.
   */
  fanOutMunicipalMarkers?: boolean;
  /**
   * E2E-WB-08: community spot markers that would cover one another, or share a point, fan out the same
   * way, among themselves (municipal markers neither move for them nor count). /map passes it, so every
   * listed spot can be reached on the map.
   */
  fanOutCommunityMarkers?: boolean;
  /** Controls drawn over the top of the map: framing and fanned markers stay below them. */
  topOverlayRef?: MapTopOverlayRef;
  /**
   * How far the page's own panels reach into the map at each edge (`/map`: the top overlay, the sheet and
   * the cards, or the sidebar). A marker that takes the keyboard focus under one of them is brought out.
   */
  coveredInsets?: MapViewInsets;
  /**
   * Centre the view in what {@link coveredInsets} leaves free, not in the whole map, and put the
   * controls above what covers the bottom.
   */
  centerInUncovered?: boolean;
  /** The selected place: it stays in view when its card opens over the map. */
  keepInView?: MapPoint | null;
  /** Page clock and the facility query's receive time (#669), for the markers' occupancy. */
  municipalFreshnessClock?: MunicipalFreshnessClock;
  /** The same for the selected car park, which can come from an answer of its own. */
  selectedMunicipalClock?: MunicipalFreshnessClock;
  /**
   * Called with the centre of the visible map each time the view settles (MapLibre `moveend`):
   * after the user pans or zooms, and after the map moves to a new `center` (#811). The second
   * argument is the width of the visible map in metres, which says how far a pan is at this zoom.
   * The third says whether a browser event moved the map: a drag, a wheel, a key, a pinch, a double
   * click or a double tap, and the glide after a drag. Moves the page asks for (a new `center`, a
   * selected place) come without one, and so do the zoom buttons and a box zoom.
   */
  onViewCenterChange?: (center: LatLng, viewWidthMeters: number, byUser: boolean) => void;
}

type PixelOffset = [number, number];
const NO_OFFSET: PixelOffset = [0, 0];
const NO_INSETS: MapViewInsets = { top: 0, right: 0, bottom: 0, left: 0 };
const NO_OFFSETS: ReadonlyMap<string, PixelOffset> = new globalThis.Map();

/** Tile/source errors inside this window surface a recoverable notice (not a fatal style failure). */
const TILE_ERROR_WINDOW_MS = 10_000;
const TILE_ERROR_NOTICE_THRESHOLD = 3;

function sameOffsets(a: ReadonlyMap<string, PixelOffset>, b: ReadonlyMap<string, PixelOffset>): boolean {
  if (a.size !== b.size) return false;
  for (const [id, [dx, dy]] of a) {
    const other = b.get(id);
    if (!other || other[0] !== dx || other[1] !== dy) return false;
  }
  return true;
}

/**
 * Lays out the municipal markers with {@link fanOutMarkers} whenever the view settles (load, moveend,
 * resize) or the markers change, and reports each marker's pixel offset.
 */
function MarkerFanOut({
  facilities,
  topOverlayRef,
  onOffsets,
}: {
  facilities: readonly { id: string; latitude: number; longitude: number }[];
  topOverlayRef?: MapTopOverlayRef;
  onOffsets: (offsets: ReadonlyMap<string, PixelOffset>) => void;
}) {
  const { current: map } = useMap();

  useEffect(() => {
    if (!map) return;
    const layout = () => {
      const container = map.getContainer();
      const box = container.getBoundingClientRect();
      const points = facilities.map((facility) => {
        const point = map.project([facility.longitude, facility.latitude]);
        return { id: facility.id, x: point.x, y: point.y };
      });
      onOffsets(
        fanOutMarkers(points, { width: box.width, height: box.height, top: mapTopInset(container, topOverlayRef) }),
      );
    };
    layout();
    map.on('load', layout);
    map.on('moveend', layout);
    map.on('resize', layout);
    return () => {
      map.off('load', layout);
      map.off('moveend', layout);
      map.off('resize', layout);
    };
  }, [map, facilities, topOverlayRef, onOffsets]);

  return null;
}

/**
 * Where a fanned marker really is: a dot at its coordinates and a line to the marker's centre. Decorative:
 * hidden from assistive technology and from the pointer, and drawn under the markers (they have a
 * z-index; connectors created later in the DOM would otherwise paint over them).
 */
function FanConnector({
  facilityId,
  offset,
  testId = 'municipal-facility-fan-connector',
}: {
  facilityId: string;
  offset: PixelOffset;
  testId?: string;
}) {
  return (
    <svg
      aria-hidden="true"
      focusable="false"
      data-testid={testId}
      data-fan-for={facilityId}
      width="1"
      height="1"
      overflow="visible"
      className="pointer-events-none block"
    >
      <line x1="0" y1="0" x2={offset[0]} y2={offset[1]} className="stroke-secondary" strokeWidth={2} />
      <circle cx="0" cy="0" r={4} className="fill-secondary stroke-white" strokeWidth={1.5} />
    </svg>
  );
}

/** Premium, status-aware marker shown for each real spot. */
const SpotMarker = memo(function SpotMarker({
  spot,
  selected,
  recommended,
  onSelect,
  inertHalo = false,
}: {
  spot: PublicSpot;
  selected: boolean;
  recommended?: boolean;
  /** Stable across renders so `memo` skips unaffected markers on selection. */
  onSelect: (id: string) => void;
  /** A fanned marker's pulsing halo reaches its neighbours: it then lets the pointer through. */
  inertHalo?: boolean;
}) {
  const { t } = useTranslation(['map', 'common']);
  const status = getSpotStatusVisual(spot.status);
  const { freshness } = getTrustFreshnessVisual(spot.updatedAt);
  const dimmed = freshness === 'aging' || freshness === 'stale';
  const statusText = spotStatusLabel(spot.status, t);
  const baseLabel = spot.addressText
    ? t('marker.parkingSpotNear', { status: statusText, address: spot.addressText })
    : t('marker.parkingSpot', { status: statusText });
  // E2E-WB-16 (C4 / D-B1): a spot one driver reported stays on the map, with the warning on its marker.
  const warning = spotCommunityWarning(spot);
  const freshnessText =
    freshness === 'fresh'
      ? t('marker.recentlyUpdated')
      : t('marker.freshness', { freshness: freshnessLabel(freshness, t) });
  const label = [baseLabel, warning && communityWarningText(warning, t), freshnessText].filter(Boolean).join('. ');

  return (
    <button
      type="button"
      title={label}
      aria-label={label}
      aria-pressed={selected}
      data-testid="community-spot-marker"
      data-recommended={recommended ? 'true' : undefined}
      data-community-warning={warning ?? undefined}
      onClick={(event) => {
        event.stopPropagation();
        onSelect(spot.id);
      }}
      className={cn(
        'group relative flex h-10 w-10 items-center justify-center rounded-full border-2 border-white bg-surface-container-lowest shadow-lg transition-all duration-std focus:outline-none focus-visible:ring-4 focus-visible:ring-primary motion-safe:hover:-translate-y-0.5',
        selected && 'scale-110 shadow-xl ring-4 ring-primary/20',
        recommended && !selected && 'ring-2 ring-tertiary/50',
        dimmed && !selected && 'opacity-75',
      )}
    >
      {selected ? (
        <span
          data-testid="community-spot-marker-halo"
          className={cn(
            'absolute inset-0 rounded-full opacity-30 motion-safe:animate-ping',
            status.dotClassName,
            inertHalo && 'pointer-events-none',
          )}
        />
      ) : null}
      <span
        className={cn(
          'relative flex h-6 w-6 items-center justify-center rounded-full text-[0.75rem] font-black text-white shadow-sm transition-transform duration-std group-hover:scale-105',
          status.dotClassName,
        )}
      >
        P
      </span>
      {warning ? (
        <span
          aria-hidden="true"
          data-testid="community-spot-marker-warning"
          className="absolute -right-1 -top-1 flex h-4 w-4 items-center justify-center rounded-full border border-white bg-warning text-[0.625rem] font-black leading-none text-white"
        >
          !
        </span>
      ) : null}
    </button>
  );
});

export function NearbySpotsMap({
  center,
  zoom = DEFAULT_MAP_ZOOM,
  recenterRequest,
  spots,
  municipalFacilities = [],
  onPickCenter,
  selectedId = null,
  selectedMunicipalId = null,
  onSelectSpot,
  onSelectMunicipalFacility,
  height = 320,
  onLocate,
  locating = false,
  showFloatingControls = false,
  floatingControlsSidebarOpen = true,
  parkedCar = null,
  parkedCarSelected = false,
  onSelectParkedCar,
  parkedCarFocusRequest = null,
  resultFocusRequest = null,
  onFocusParkedCar,
  ariaLabel,
  ariaDescription,
  selectionSummary = null,
  destinationMarker = null,
  recommendedRefIds,
  discoveryFrame,
  attributionTarget,
  tileNoticeTarget,
  onStyleUnavailable,
  onStyleRecovered,
  fanOutMunicipalMarkers = false,
  fanOutCommunityMarkers = false,
  topOverlayRef,
  coveredInsets,
  centerInUncovered = false,
  keepInView,
  municipalFreshnessClock,
  selectedMunicipalClock = municipalFreshnessClock,
  onViewCenterChange,
}: NearbySpotsMapProps) {
  const { t } = useTranslation('map');
  const flightRef = useRef<MapFlight>({ restart: null });
  const controlsBottomInset = centerInUncovered ? coveredInsets?.bottom : undefined;
  const mapLibreLocale = useMapLibreLocale();
  const styleReadyRef = useRef(false);
  const styleFailureReportedRef = useRef(false);
  const mapInitFailedReportedRef = useRef(false);
  const tileErrorTimestampsRef = useRef<number[]>([]);
  const [tileDegraded, setTileDegraded] = useState(false);
  const [styleFailed, setStyleFailed] = useState(false);
  const styleRetryPendingRef = useRef(false);
  const [mapReloadKey, setMapReloadKey] = useState(0);
  const descriptionId = useId();
  const selectionId = useId();
  const tileNoticeId = useId();
  // A browser that cannot start the map's worker, or gives no WebGL 2 context, would show an empty
  // map without a word (D-F3a). No MapLibre map is made there: the page is told as for a style that
  // failed, says that the map could not load and keeps its lists. The locate button stays (see the
  // return below), and says the reason in `data-reason`.
  const unsupportedReason = mapUnsupportedReason();
  const unsupported = unsupportedReason !== null;
  useEffect(() => {
    if (!unsupported || styleFailureReportedRef.current) return;
    styleFailureReportedRef.current = true;
    mapInitFailedReportedRef.current = true;
    trackProductEvent('map_init_failed', { mapErrorCode: 'load_failed' });
    onStyleUnavailable?.();
  }, [unsupported, onStyleUnavailable]);
  // Stable selection handler: passed by reference to every marker so the memoized
  // `SpotMarker` only re-renders when *its own* `selected` flag flips. Selecting a
  // spot therefore re-renders two markers (the old + new selection), not all N.
  // WMAP-16: the markers are memoised, so their select callbacks must outlive a render of the page,
  // which passes new functions each time. They call the latest handlers, kept here.
  const latestSelectRef = useRef({ spot: onSelectSpot, municipal: onSelectMunicipalFacility });
  useLayoutEffect(() => {
    latestSelectRef.current = { spot: onSelectSpot, municipal: onSelectMunicipalFacility };
  });
  const handleSelect = useCallback((id: string) => latestSelectRef.current.spot?.(id), []);
  const handleSelectMunicipal = useCallback((id: string) => latestSelectRef.current.municipal?.(id), []);
  const handleSelectParkedCar = useCallback(() => onSelectParkedCar?.(), [onSelectParkedCar]);
  const clearTileDegradation = useCallback(() => {
    tileErrorTimestampsRef.current = [];
    setTileDegraded(false);
  }, []);
  /** Where the map came to rest; null while it moves. */
  const restingViewRef = useRef<{ longitude: number; latitude: number; zoom: number } | null>(null);
  /** The user's view for the next map, and what the page had asked the camera for until then. */
  const [kept, setKept] = useState<{
    view: { longitude: number; latitude: number; zoom: number };
    target: RecenterTarget;
    frame: string | null;
    parkedCar: ParkedCarFocusRequest | null;
    result: ParkedCarFocusRequest | null;
  } | null>(null);
  const reloadMap = useCallback(() => {
    clearTileDegradation();
    styleReadyRef.current = false;
    setMapReloadKey((key) => key + 1);
  }, [clearTileDegradation]);
  // The new map starts where the user had the old one. One in the middle of a move has no such view:
  // the new map then goes where the page wants it.
  const handleRetryTiles = () => {
    const view = restingViewRef.current;
    setKept(
      view && {
        view,
        target: { lat: center.lat, lng: center.lng, zoom, requestKey: recenterRequest },
        frame: discoveryFrame && discoveryFrame.enabled !== false ? discoveryFrame.revision : null,
        parkedCar: parkedCarFocusRequest,
        result: resultFocusRequest,
      },
    );
    reloadMap();
  };
  // A new map from scratch: a style that failed once (a timeout, a moment offline) is asked for
  // again, and its failure, if it comes, is reported again.
  const handleRetryStyle = useCallback(() => {
    styleFailureReportedRef.current = false;
    styleRetryPendingRef.current = true;
    setStyleFailed(false);
    reloadMap();
  }, [reloadMap]);
  const markStyleReady = useCallback(() => {
    styleReadyRef.current = true;
    if (!styleRetryPendingRef.current) return;
    styleRetryPendingRef.current = false;
    onStyleRecovered?.();
  }, [onStyleRecovered]);
  const [fanOffsets, setFanOffsets] = useState<ReadonlyMap<string, PixelOffset>>(NO_OFFSETS);
  const handleFanOffsets = useCallback(
    (next: ReadonlyMap<string, PixelOffset>) => setFanOffsets((previous) => (sameOffsets(previous, next) ? previous : next)),
    [],
  );
  const [spotFanOffsets, setSpotFanOffsets] = useState<ReadonlyMap<string, PixelOffset>>(NO_OFFSETS);
  const handleSpotFanOffsets = useCallback(
    (next: ReadonlyMap<string, PixelOffset>) =>
      setSpotFanOffsets((previous) => (sameOffsets(previous, next) ? previous : next)),
    [],
  );

  // Marker geometry/labels change only with the spot set; `selected` styling is a
  // cheap per-marker prop. Panning/dragging never rebuilds this list.
  const markers = useMemo(
    () =>
      spots.map((spot) => {
        const selected = selectedId === spot.id;
        return (
          <Marker
            key={`spot-${spot.id}`}
            longitude={spot.longitude}
            latitude={spot.latitude}
            anchor="center"
            {...(fanOutCommunityMarkers
              ? {
                  offset: spotFanOffsets.get(spot.id) ?? NO_OFFSET,
                  // As the fanned car parks: above the connectors, the focused or selected one on top.
                  className: selected ? 'z-[2]' : 'z-[1] focus-within:z-[2]',
                }
              : {})}
          >
            <SpotMarker
              spot={spot}
              selected={selected}
              recommended={recommendedRefIds?.has(spot.id) ?? false}
              onSelect={handleSelect}
              inertHalo={fanOutCommunityMarkers}
            />
          </Marker>
        );
      }),
    [spots, selectedId, handleSelect, recommendedRefIds, fanOutCommunityMarkers, spotFanOffsets],
  );

  const spotFanConnectors = useMemo(
    () =>
      fanOutCommunityMarkers
        ? spots.flatMap((spot) => {
            const offset = spotFanOffsets.get(spot.id) ?? NO_OFFSET;
            if (offset[0] === 0 && offset[1] === 0) return [];
            return [
              <Marker
                key={`spot-fan-${spot.id}`}
                longitude={spot.longitude}
                latitude={spot.latitude}
                anchor="center"
                className="pointer-events-none"
              >
                <FanConnector facilityId={spot.id} offset={offset} testId="community-spot-fan-connector" />
              </Marker>,
            ];
          })
        : [],
    [fanOutCommunityMarkers, spots, spotFanOffsets],
  );

  const municipalMarkers = useMemo(
    () =>
      municipalFacilities.map((facility) => {
        const selected = selectedMunicipalId === facility.id;
        return (
          <Marker
            key={`facility-${facility.id}`}
            longitude={facility.longitude}
            latitude={facility.latitude}
            anchor="center"
            {...(fanOutMunicipalMarkers
              ? {
                  offset: fanOffsets.get(facility.id) ?? NO_OFFSET,
                  // Above the fan connectors, whatever their order in the DOM; raised further while focused
                  // or selected, so no other marker covers it or its focus ring.
                  className: selected ? 'z-[2]' : 'z-[1] focus-within:z-[2]',
                }
              : {})}
          >
            <MunicipalFacilityMarker
              facility={facility}
              selected={selected}
              recommended={recommendedRefIds?.has(facility.id) ?? false}
              onSelect={handleSelectMunicipal}
              inertHalo={fanOutMunicipalMarkers}
              freshnessClock={selected ? selectedMunicipalClock : municipalFreshnessClock}
            />
          </Marker>
        );
      }),
    [municipalFacilities, selectedMunicipalId, handleSelectMunicipal, recommendedRefIds, fanOutMunicipalMarkers, fanOffsets, municipalFreshnessClock, selectedMunicipalClock],
  );

  const fanConnectors = useMemo(
    () =>
      fanOutMunicipalMarkers
        ? municipalFacilities.flatMap((facility) => {
            const offset = fanOffsets.get(facility.id) ?? NO_OFFSET;
            if (offset[0] === 0 && offset[1] === 0) return [];
            return [
              <Marker
                key={`facility-fan-${facility.id}`}
                longitude={facility.longitude}
                latitude={facility.latitude}
                anchor="center"
                className="pointer-events-none"
              >
                <FanConnector facilityId={facility.id} offset={offset} />
              </Marker>,
            ];
          })
        : [],
    [fanOutMunicipalMarkers, municipalFacilities, fanOffsets],
  );

  const showParkedCar =
    parkedCar !== null && isUsableParkedCoordinate(parkedCar.latitude, parkedCar.longitude);

  const tileNotice = (
    <div
      id={tileNoticeId}
      role="status"
      aria-live="polite"
      data-testid="map-tile-degraded-notice"
      className={cn(
        'pointer-events-auto flex flex-wrap items-center gap-sm rounded-2xl bg-surface-container px-md py-sm shadow-md tight:items-start tight:gap-xs tight:px-sm tight:py-[6px]',
        tileNoticeTarget === undefined && 'absolute inset-x-0 top-0 z-30 m-sm',
      )}
    >
      {/* On a narrow phone with enlarged letters one line has to do: the page's cards need the room. */}
      <details className="hidden min-w-0 flex-1 text-on-surface tight:block">
        <summary className="cursor-pointer text-label-md font-semibold leading-[min(2.75rem,44px)]">{t('mapTileDegradedShort')}</summary>
        <p className="m-0 mt-0.5 text-label-sm text-on-surface-variant">{t('mapTileDegradedBody')}</p>
      </details>
      <div className="min-w-0 flex-1 tight:hidden">
        <p className="m-0 text-label-md font-semibold text-on-surface">{t('mapTileDegradedTitle')}</p>
        <p className="m-0 mt-0.5 text-label-sm text-on-surface-variant">{t('mapTileDegradedBody')}</p>
      </div>
      <button
        type="button"
        className="flex min-h-6 shrink-0 items-center justify-center rounded-full bg-primary px-md py-xs text-label-sm font-semibold text-on-primary hover:opacity-90 focus:outline-none focus-visible:ring-2 focus-visible:ring-primary tight:h-touch tight:min-h-0 tight:w-touch tight:p-0"
        onClick={handleRetryTiles}
      >
        <span className="tight:sr-only">{t('mapTileDegradedRetry')}</span>
        <Icon name="refresh" className="hidden text-[min(1.25rem,28px)] leading-none tight:block" />
      </button>
    </div>
  );

  // The page's own notice says that the map could not load; the retry is the map's, where the tile
  // notice would be.
  const styleRetry =
    styleFailed && onStyleRecovered ? (
      <div
        data-testid="map-style-retry"
        className={cn(
          'pointer-events-auto flex justify-center',
          tileNoticeTarget === undefined && 'absolute inset-x-0 top-0 z-30 m-sm',
        )}
      >
        <button
          type="button"
          className="inline-flex items-center gap-xs rounded-full bg-primary px-md py-xs text-label-sm font-semibold text-on-primary shadow-md hover:opacity-90 focus:outline-none focus-visible:ring-2 focus-visible:ring-primary"
          onClick={handleRetryStyle}
        >
          <Icon name="refresh" className="text-[1rem] leading-none" />
          {t('mapStyleRetry')}
        </button>
      </div>
    ) : null;

  // The map's place stays, empty: the page's own notice says why (see `unsupported`). Locate stays
  // too, without zoom: on Explore it is the only way to move the lists to the user, as it is when a
  // style failed and the controls stay over the empty map.
  if (unsupported) {
    return (
      <div
        data-testid="nearby-map-unsupported"
        data-reason={unsupportedReason ?? undefined}
        className="relative h-full w-full"
        style={{ height, width: '100%' }}
      >
        {showFloatingControls && onLocate ? (
          <MapFloatingControls
            onLocate={onLocate}
            locating={locating}
            sidebarOpen={floatingControlsSidebarOpen}
            bottomInset={controlsBottomInset}
            zoom={false}
          />
        ) : null}
      </div>
    );
  }

  return (
    <div
      role="region"
      aria-label={ariaLabel}
      aria-describedby={
        ariaDescription || selectionSummary || tileDegraded
          ? [
              ariaDescription ? descriptionId : null,
              selectionSummary ? selectionId : null,
              tileDegraded ? tileNoticeId : null,
            ]
              .filter(Boolean)
              .join(' ')
          : undefined
      }
      className="relative h-full w-full"
      style={{ height, width: '100%' }}
    >
      {ariaDescription ? (
        <p id={descriptionId} className="sr-only">
          {ariaDescription}
        </p>
      ) : null}
      {selectionSummary ? (
        <p id={selectionId} className="sr-only" role="status" aria-live="polite" aria-atomic="true">
          {selectionSummary}
        </p>
      ) : null}
      {tileDegraded && tileNoticeTarget !== undefined
        ? tileNoticeTarget && createPortal(tileNotice, tileNoticeTarget)
        : tileDegraded
          ? tileNotice
          : null}
      {styleRetry && tileNoticeTarget !== undefined
        ? tileNoticeTarget && createPortal(styleRetry, tileNoticeTarget)
        : styleRetry}
      <Map
        key={mapReloadKey}
        initialViewState={kept?.view ?? { longitude: center.lng, latitude: center.lat, zoom }}
        mapStyle={getMapStyle()}
        locale={mapLibreLocale}
        // Only a map with an attribution target turns its own control off. An explicit
        // `attributionControl={undefined}` would also remove MapLibre's default control (#258 B1).
        {...(attributionTarget === undefined ? {} : { attributionControl: false as const })}
        dragRotate={false}
        pitchWithRotate={false}
        onLoad={() => {
          markStyleReady();
          // Not recovery: MapLibre counts a source whose tiles failed as loaded, so `load` follows
          // the very errors that raised the notice. Only source data that arrives clears it.
          trackProductEvent('map_ready');
        }}
        onStyleData={() => {
          markStyleReady();
          // Style readiness alone is not recovery; successful sourcedata clears the notice.
        }}
        onSourceData={() => {
          // Successful source/tile data clears a transient tile degradation notice (R-02 / #412).
          clearTileDegradation();
        }}
        onError={(event) => {
          if (!mapInitFailedReportedRef.current) {
            mapInitFailedReportedRef.current = true;
            trackProductEvent('map_init_failed', { mapErrorCode: 'load_failed' });
          }
          const fromTileOrSource = 'sourceId' in event || 'tile' in event;
          if (styleFailureReportedRef.current) {
            return;
          }
          if (!styleReadyRef.current && !fromTileOrSource) {
            styleFailureReportedRef.current = true;
            styleRetryPendingRef.current = false;
            setStyleFailed(true);
            onStyleUnavailable?.();
            return;
          }
          if (fromTileOrSource && styleReadyRef.current) {
            const now = Date.now();
            tileErrorTimestampsRef.current = [
              ...tileErrorTimestampsRef.current.filter((stamp) => now - stamp < TILE_ERROR_WINDOW_MS),
              now,
            ];
            if (tileErrorTimestampsRef.current.length >= TILE_ERROR_NOTICE_THRESHOLD) {
              setTileDegraded(true);
            }
          }
        }}
        onClick={(event) => {
          onSelectSpot?.(null);
          onSelectMunicipalFacility?.(null);
          // A map zoomed out far repeats the world, and counts on: 387 for a tap at 27.
          onPickCenter(event.lngLat.lat, wrapLongitude(event.lngLat.lng));
        }}
        onMoveStart={() => {
          restingViewRef.current = null;
        }}
        onMoveEnd={(event) => {
          const { latitude: lat, longitude: lng } = event.viewState;
          restingViewRef.current = { longitude: lng, latitude: lat, zoom: event.viewState.zoom };
          const bounds = event.target.getBounds();
          onViewCenterChange?.(
            { lat, lng },
            haversineMeters({ lat, lng: bounds.getWest() }, { lat, lng: bounds.getEast() }),
            // A drag, a wheel, a key, a pinch, a double click or a double tap comes with the browser
            // event that moved the map.
            Boolean(event.originalEvent),
          );
        }}
        style={{ height: '100%', width: '100%' }}
      >
        {coveredInsets ? (
          <>
            <CenterInUncovered
              insets={centerInUncovered ? coveredInsets : NO_INSETS}
              flight={flightRef}
              keepInView={centerInUncovered ? keepInView : null}
            />
            <FocusedMarkerInView insets={coveredInsets} />
          </>
        ) : null}
        <Recenter
          lat={center.lat}
          lng={center.lng}
          zoom={zoom}
          requestKey={recenterRequest}
          answered={kept?.target}
          flight={flightRef}
        />
        {attributionTarget !== undefined ? <DetachedAttribution target={attributionTarget} /> : null}
        {discoveryFrame ? (
          <FitDiscoveryFrame
            anchor={discoveryFrame.anchor}
            points={discoveryFrame.points}
            revision={discoveryFrame.revision}
            enabled={discoveryFrame.enabled !== false}
            maxZoom={discoveryFrame.maxZoom}
            answered={kept?.frame}
            topOverlayRef={topOverlayRef}
          />
        ) : null}
        {fanOutMunicipalMarkers ? (
          <MarkerFanOut
            facilities={municipalFacilities}
            topOverlayRef={topOverlayRef}
            onOffsets={handleFanOffsets}
          />
        ) : null}
        {fanOutCommunityMarkers ? (
          <MarkerFanOut facilities={spots} topOverlayRef={topOverlayRef} onOffsets={handleSpotFanOffsets} />
        ) : null}
        <ParkedCarFocus request={parkedCarFocusRequest} answered={kept?.parkedCar} flight={flightRef} />
        <ParkedCarFocus request={resultFocusRequest} answered={kept?.result} flight={flightRef} />
        {showFloatingControls && onLocate ? (
          <MapFloatingControls
            onLocate={onLocate}
            locating={locating}
            sidebarOpen={floatingControlsSidebarOpen}
            bottomInset={controlsBottomInset}
            onFocusParkedCar={showParkedCar ? onFocusParkedCar : undefined}
          />
        ) : null}

        {/* Current search center indicator is decorative; surrounding copy names it. */}
        <Marker longitude={center.lng} latitude={center.lat} anchor="center">
          <span
            aria-hidden="true"
            className="pointer-events-none block h-4 w-4 rounded-full border-2 border-white bg-primary/50 shadow-md"
          />
        </Marker>

        {destinationMarker ? (
          <Marker
            longitude={destinationMarker.longitude}
            latitude={destinationMarker.latitude}
            anchor="bottom"
            style={{ zIndex: 3 }}
          >
            <div
              role="img"
              aria-label={t('assistant.destinationMarkerAria', { label: destinationMarker.label })}
              data-testid="assistant-destination-marker"
              className="flex flex-col items-center"
            >
              <span className="rounded-full border-2 border-white bg-tertiary px-sm py-xs text-label-sm font-semibold text-on-tertiary shadow-lg">
                {t('assistant.destinationPin')}
              </span>
              <span className="mt-[-2px] h-0 w-0 border-x-[6px] border-t-[8px] border-x-transparent border-t-tertiary drop-shadow" />
            </div>
          </Marker>
        ) : null}

        {fanConnectors}
        {spotFanConnectors}
        {municipalMarkers}
        {markers}

        {showParkedCar ? (
          <Marker
            longitude={parkedCar.longitude}
            latitude={parkedCar.latitude}
            anchor="center"
            style={{ zIndex: 2 }}
          >
            <ParkedCarMarker selected={parkedCarSelected} onSelect={handleSelectParkedCar} />
          </Marker>
        ) : null}
      </Map>
    </div>
  );
}
