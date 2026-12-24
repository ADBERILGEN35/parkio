import { zodResolver } from '@hookform/resolvers/zod';
import { isParkioApiError } from '@parkio/api-client';
import { useQueryClient } from '@tanstack/react-query';
import type {
  MunicipalFacility,
  MunicipalFacilityNearbyParams,
  NearbySearchParams,
  ParkingCandidate,
  RoadsideSegmentNearbyParams,
} from '@parkio/types';
import {
  Button,
  EmptyState,
  Icon,
  Input,
  MapSearchSkeleton,
  cn,
} from '@parkio/ui';
import { ErrorMessage } from '@/components/ErrorMessage';
import {
  NEARBY_LIMIT_MAX,
  NEARBY_RADIUS_MAX_METERS,
  nearbySearchSchema,
  type NearbySearchFormValues,
} from '@parkio/validation';
import {
  Suspense,
  lazy,
  useCallback,
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type FocusEvent,
} from 'react';
import { useForm } from 'react-hook-form';
import { useTranslation } from 'react-i18next';
import { Link, useSearchParams } from 'react-router-dom';
import { useSonner } from 'sonner';
import { useAuthStore } from '@/auth/store';
import { trackProductEvent } from '@/services/productAnalytics';
import { BottomSheet, type SheetState } from '@/components/map/BottomSheet';
import { useCollapsedPeek } from '@/components/map/collapsedPeek';
import { DiscoveryResults, WIDER_SEARCH_METERS } from '@/components/map/DiscoveryResults';
import { MapLayerVisibilityControls } from '@/components/map/MapLayerVisibilityControls';
import { MunicipalFacilityResults } from '@/components/map/MunicipalFacilityResults';
import {
  APPROXIMATE_POSITION_METERS,
  DEFAULT_MAP_CENTER,
  DEFAULT_MAP_ZOOM,
  LOCATED_ZOOM,
  isValidLatLng,
  type LatLng,
} from '@/components/map/mapConfig';
import { PlaceSearch } from '@/components/map/PlaceSearch';
import { RefreshFailedNotice } from '@/components/map/RefreshFailedNotice';
import { SelectedMunicipalFacilityPreview } from '@/components/map/SelectedMunicipalFacilityPreview';
import { SelectedSpotPreview } from '@/components/map/SelectedSpotPreview';
import type { MapViewInsets } from '@/components/map/mapFlight';
import type { ParkedCarFocusRequest } from '@/components/map/parkedCarCoords';
import { isUsableParkedCoordinate } from '@/components/map/parkedCarCoords';
import {
  ActiveParkingSessionCard,
  ActiveParkingSessionErrorCard,
} from '@/components/parking/ActiveParkingSessionCard';
import { ParkHereStartControl } from '@/components/parking/ParkHereStartControl';
import { ParkHereAtFacilityButton } from '@/features/parked-car';
import { frontendConfig } from '@/config/env';
import { useMyPreferencesQuery, useMySmartReturnQuery, useMyVehicleQuery } from '@/data/hooks/useMeQueries';
import { parkingKeys } from '@/data/keys';
import {
  useMunicipalFacilityDetailQuery,
  useNearbyMunicipalFacilitiesQuery,
  useNearbyRoadsideSegmentsQuery,
  useNearbySpotsQuery,
} from '@/data/hooks/useParkingQueries';
import { useActiveParkingSessionQuery, useParkingSessionLifecycleConfigQuery } from '@/data/hooks/useParkingSessionQueries';
import { isNotFound } from '@/data/query-options/parking';
import '@/i18n/onDemandTexts';
import { carParkName, carParkSelectedText } from '@/lib/carParkKind';
import { withFailedStylesheets } from '@/lib/chunkReload';
import { fieldErrorMessage } from '@/lib/fieldErrorMessage';
import { focusIsLost } from '@/lib/focusIsLost';
import { sentenceStart } from '@/lib/sentenceStart';
import { type GeocodeResult } from '@/lib/geocoding';
import { remInPx } from '@/lib/remInPx';
import { dismissInfo, showInfo } from '@/lib/toast';
import { DESKTOP_QUERY, useMediaQuery } from '@/lib/useMediaQuery';
import { useDiscoveryClock } from '@/lib/useDiscoveryClock';
import { usePreviewFocus } from '@/lib/usePreviewFocus';
import { useVisibleMapCenter } from '@/lib/useVisibleMapCenter';
import {
  availableMunicipalFacilityTypes,
  availableMunicipalSourceLabels,
  availableSorts,
  availableStatuses as deriveStatuses,
  defaultSort,
  filterMunicipalFacilities,
  filterSpots,
  formatDistance,
  haversineMeters,
  sortSpots,
  withDistance,
  withoutExpiredSpots,
  type MunicipalFacilityFilters,
  type SpotFilters,
  type SpotSort,
} from '@/lib/spotDiscovery';
import {
  awaitsFirstRows,
  formatDiscoveryChromeCtaLabel,
  formatDiscoveryChromeSummary,
  resolveMapDiscoveryChrome,
} from '@/lib/mapDiscoveryChrome';
import {
  canonicalizeMapDiscoveryUrlState,
  mapDiscoveryUrlStateKey,
  parseMapDiscoveryUrlState,
  serializeMapDiscoveryUrlState,
  type MapDiscoveryUrlState,
} from '@/lib/mapDiscoveryUrlState';
import {
  parseMapSearchUrlState,
  serializeMapSearchUrlState,
  type MapSearchUrlState,
} from '@/lib/mapSearchUrlState';
import { stripAssistantUrlParams } from '@/lib/assistantUrlParams';
import { ASSISTANT_RECOMMEND_RADIUS_METERS } from '@/lib/recommendationPresentation';
import {
  clampMunicipalRadiusMeters,
  isValidMunicipalRadiusMeters,
} from '@/lib/municipalDiscoveryRadius';
import {
  ROADSIDE_MAX_RADIUS_METERS,
  hasFacilityPage,
  roadsideRequestAllowed,
  toMunicipalFacilityFromRoadside,
  useRoadsidePublication,
} from '@/lib/roadsideInventory';
import type { MapAssistantState } from '@/features/smart-parking-assistant/MapAssistant';
import { importAgain } from '@/lib/importAgain';
import { trackAssistantOpened, trackReturnToCarStarted } from '@/services/spaTelemetry';

const NearbySpotsMap = lazy(
  withFailedStylesheets(() =>
    import('@/components/map/NearbySpotsMap').then((m) => ({ default: m.NearbySpotsMap })),
  ),
);

/** Asked for by a build with the assistant on only; the route shows its fallback until the file is there. */
const MapAssistant = lazy(() =>
  importAgain(() => import('@/features/smart-parking-assistant/MapAssistant')).then((m) => ({
    default: m.MapAssistant,
  })),
);

/**
 * From this width on the results have a sidebar. Below it they are a sheet over the map: on a tablet
 * held upright the search panel and the sidebar would cover each other and most of the map.
 */
export const MAP_SIDEBAR_QUERY = '(min-width: 64rem)';
/** How long the municipal list waits for the drivers' spots, which may come above it. */
const LIST_ORDER_WAIT_MS = 1_500;
/** A phone held sideways, or a page zoomed in on a laptop: the map goes beside the sheet, not above it. */
const SHEET_BESIDE_MAP_QUERY = '(min-width: 40rem) and (max-height: 30rem)';
const SHORT_SCREEN_QUERY = '(max-height: 30rem)';
/** Width of the sheet, the search row and the cards when the map is beside them. */
const BESIDE_MAP_COLUMN = 'w-[min(26rem,55%)]';
/** The sidebar's width in rem (`w-[25rem]`). */
const SIDEBAR_WIDTH = 25;

type GeoStatus = 'idle' | 'locating' | 'error';
type DiscoverySelectionOrigin = 'map' | 'list' | 'control' | 'system';

/**
 * Where the searched centre came from. The label is derived from it, and only a centre the user
 * chose (`place`, `point`) goes into the URL: the device position and the saved home do not.
 */
type CenterSource =
  | { kind: 'place' | 'destination'; label: string }
  | { kind: 'point' | 'location' | 'home' | 'default' };

const CENTER_LABEL_KEYS = {
  point: 'selectedMapPoint',
  location: 'currentLocation',
  home: 'savedHome',
  default: 'defaultCenter',
} as const;

/** Why there is no device position, once something has been searched. */
const GEO_ERROR_KEYS = {
  denied: 'geoDenied',
  failed: 'geoFailed',
  unavailable: 'geoUnavailable',
} as const;

/** The same, when the page searched around the default centre instead. */
const GEO_DEFAULT_CENTER_KEYS = {
  denied: 'geoDeniedDefaultCenter',
  failed: 'geoFailedDefaultCenter',
  unavailable: 'geoUnavailableDefaultCenter',
  pending: 'geoPendingDefaultCenter',
} as const;

/**
 * How long the map waits from mount for the first position before it searches around the default
 * centre (E2E-WB-36). It also ends a permission prompt left unanswered, which the request's own
 * timeout does not count.
 */
const FIRST_POSITION_WAIT_MS = 3_000;
/** How long a search around the saved home waits for the stored distance, from the start of Smart Return. */
const SMART_RETURN_DISTANCE_WAIT_MS = 3_000;

/** Parse a watched coordinate field; blank/non-finite values yield NaN (no center). */
function parseCoord(value: unknown): number {
  if (value === '' || value === null || value === undefined) return Number.NaN;
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : Number.NaN;
}

/** Gap in px between the phone top overlay and the expanded sheet. */
const SHEET_TOP_GAP = 8;
/** Room in px kept above the phone cards while a toast shows: a two-line toast and a gap, or more for a taller one. */
const PHONE_TOAST_ROOM = 88;
const PHONE_TOAST_GAP = 15;
/** Gap in px between the collapsed sheet and the cards above it. */
const PHONE_CARD_GAP = 8;
/** Less room than this, in px, between the phone's search row and the closed sheet shows no button of a card whole. */
const MIN_CARD_ROOM = 72;
/** Room in px above and below the cards inside their scroller, which would cut off their shadow (LK-23). */
const CARD_SHADOW_ROOM = 8;
/** On a desktop: the panels' distance in px from the page's edges, and the gap between the search panel and the cards. */
const DESKTOP_EDGE = 16;
const DESKTOP_CARD_GAP = 8;
/** Height in px of the map's control rail with a gap above and below it, and of its parked-car button. */
const MAP_RAIL_ROOM = 150;
const PARKED_CAR_BUTTON_ROOM = 50;
/** Less of the map than this, in px of height, is as good as none. */
const MIN_MAP_ROOM = 96;

/**
 * "Search this area" is offered once the map settles farther from the searched centre than the
 * larger of this distance and this share of the visible map's width. The share keeps a drag of
 * a few pixels at city zoom, which is hundreds of metres, from offering it.
 */
const SEARCH_AREA_MIN_DISTANCE_METERS = 250;
const SEARCH_AREA_VIEW_WIDTH_SHARE = 0.15;

/**
 * Where the phone's floating parts may start below the page's own top overlay: its bottom edge plus a
 * small gap, never into the sheet's always-visible peek, however tall the overlay grows (e.g. an open
 * destination search).
 */
interface PhoneTopEdge {
  /** The edge in pixels, as last measured: the room the bottom sheet leaves free at the top. */
  readonly inset: number;
  /** The edge without the offline banner's room, which is the overlay's top padding. */
  readonly belowBannerRoom: number;
  /** The lowest the edge may be, above the sheet's peek (none before the page is known). */
  readonly limit: number | null;
  /** The overlay's width: with the map beside the sheet, the width of that column. */
  readonly width: number;
}

const NO_PHONE_TOP_EDGE: PhoneTopEdge = { inset: 0, belowBannerRoom: 0, limit: null, width: 0 };

/**
 * The {@link PhoneTopEdge} below `overlay`, kept current as the overlay or the page resizes. A resize
 * is measured when the ResizeObserver answers, a frame or more after the change.
 */
function usePhoneTopEdge(overlay: HTMLElement | null, sheetPeek: number): PhoneTopEdge {
  const [edge, setEdge] = useState<PhoneTopEdge>(NO_PHONE_TOP_EDGE);
  useLayoutEffect(() => {
    if (!overlay) {
      setEdge(NO_PHONE_TOP_EDGE);
      return;
    }
    const page = overlay.offsetParent as HTMLElement | null;
    const measure = () => {
      const bottom = overlay.offsetTop + overlay.offsetHeight + SHEET_TOP_GAP;
      const bannerRoom = Number.parseFloat(getComputedStyle(overlay).paddingTop) || 0;
      const limit = page ? page.clientHeight - sheetPeek : null;
      const next: PhoneTopEdge = {
        inset: Math.max(0, limit === null ? bottom : Math.min(bottom, limit)),
        belowBannerRoom: bottom - bannerRoom,
        limit,
        width: overlay.offsetWidth,
      };
      setEdge((previous) =>
        previous.inset === next.inset &&
        previous.belowBannerRoom === next.belowBannerRoom &&
        previous.limit === next.limit &&
        previous.width === next.width
          ? previous
          : next,
      );
    };
    measure();
    if (typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(measure);
    // The border box: the offline banner's room is padding, which the content box does not see.
    observer.observe(overlay, { box: 'border-box' });
    if (page) observer.observe(page);
    return () => observer.disconnect();
  }, [overlay, sheetPeek]);
  return edge;
}

/** An element's height, kept current as it resizes; 0 without the element. */
function useElementHeight(element: HTMLElement | null): number {
  const [height, setHeight] = useState(0);
  useLayoutEffect(() => {
    const measure = () => setHeight(element?.offsetHeight ?? 0);
    measure();
    if (!element || typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    return () => observer.disconnect();
  }, [element]);
  return height;
}

/**
 * The offline banner's room at the top of the page, in CSS. The banner publishes how far it reaches down
 * the window; from `md` on this page starts below the header, which is that much less.
 */
const OFFLINE_ROOM = 'var(--parkio-offline-inset, 0px)';
const OFFLINE_ROOM_BELOW_HEADER = `max(0px, ${OFFLINE_ROOM} - var(--parkio-desktop-nav-height))`;

/**
 * The edge in CSS, `extra` pixels lower. The offline banner's room is read from
 * --parkio-offline-inset, which the banner sets in the commit that shows it: what is placed with this
 * moves with the overlay in that same frame, not when the overlay's ResizeObserver answers later
 * (WEBX-03: a toast lay over the overlay's bottom until then).
 */
function phoneTopEdgeCss(edge: PhoneTopEdge, extra = 0, offlineRoom = OFFLINE_ROOM): string {
  const below = `${offlineRoom} + ${edge.belowBannerRoom}px`;
  const bounded = edge.limit === null ? `calc(${below})` : `min(${below}, ${edge.limit}px)`;
  return `max(0px, ${bounded}) + ${extra}px`;
}

/**
 * Map Experience V4 (`/map`): a map-first product. Full-bleed map canvas with a
 * floating glass search overlay, floating map controls, and a discovery surface
 * that adapts by viewport — a slide-in results sidebar on desktop (`lg+`) and a
 * draggable, snap-pointed {@link BottomSheet} on mobile/tablet.
 *
 * Selecting a marker (or a result's "Show on map") raises a Google-Maps-style
 * {@link SelectedSpotPreview}; selection is shared state across the map, the
 * preview, and the list. Discovery adds a result count, real-distance chips,
 * status/vehicle chips, presentation filters, and sort — all derived only from
 * fields the backend already returns (see `lib/spotDiscovery`); nothing about
 * ETA/popularity/confidence is fabricated.
 *
 * Primary search is address/place text → coordinates (forward geocoding via
 * Nominatim); the resolved coordinates feed the unchanged
 * `GET /parking/spots/nearby` call. Manual lat/lng (+ radius/limit),
 * click-to-set-center, and "Use my location" remain as an advanced fallback.
 */
/**
 * One to three digits, then groups of exactly three digits after a comma, a point or a space, and
 * at most one decimal part: may be thousands ("50.000", "1,000.5", "1.000,5", "1 000").
 */
const THOUSANDS_GROUP = /^\s*[1-9]\d{0,2}(?:[., \u00a0\u202f]\d{3})+(?:[.,]\d+)?\s*$/;
/** What the radius field holds for such a value: no number, so the schema refuses it. */
const AMBIGUOUS_RADIUS = 'ambiguous-separator';
/** The Smart Return distance of an account whose own cannot be read: the server's default. */
const SMART_RETURN_DEFAULT_DISTANCE_METERS = 1_000;
/** The number of a question that something newer has replaced from the start. */
const QUESTION_OUTDATED = -1;
/** The server's radius for a spot search that names none. */
const SERVER_DEFAULT_RADIUS_METERS = 1_000;
/** Where the keyboard goes from a closed card whose marker or row is out of reach. */
const firstResultControl = (page: HTMLElement) =>
  page.querySelector<HTMLElement>('[data-map-results] button');
/** The form's rules for the fields a search away from the typed coordinates still takes. */
const OPTIONAL_SEARCH_FIELDS = nearbySearchSchema.pick({ radius: true, limit: true });

/** The server has no such place, or the id in the address is none. Any other failure says nothing about it. */
const isGone = (error: unknown) => isParkioApiError(error) && (error.status === 404 || error.status === 400);

export function MapPage({
  municipalDiscoveryEnabled = frontendConfig.features.municipalDiscovery,
  smartParkingAssistantEnabled = frontendConfig.features.smartParkingAssistant,
}: {
  /** Test override for WEB_MUNICIPAL_DISCOVERY_ENABLED. */
  municipalDiscoveryEnabled?: boolean;
  /** Test override for VITE_SMART_PARKING_ASSISTANT_ENABLED. */
  smartParkingAssistantEnabled?: boolean;
} = {}) {
  if (!smartParkingAssistantEnabled) {
    return <MapView municipalDiscoveryEnabled={municipalDiscoveryEnabled} assistant={null} />;
  }
  return (
    <MapAssistant municipalDiscoveryEnabled={municipalDiscoveryEnabled}>
      {(assistant) => (
        <MapView municipalDiscoveryEnabled={municipalDiscoveryEnabled} assistant={assistant} />
      )}
    </MapAssistant>
  );
}

function MapView({
  municipalDiscoveryEnabled,
  assistant,
}: {
  municipalDiscoveryEnabled: boolean;
  /** The smart parking assistant; null in a build without it. */
  assistant: MapAssistantState | null;
}) {
  const { t, i18n } = useTranslation('map');
  const queryClient = useQueryClient();
  const [searchParams, setSearchParams] = useSearchParams();
  const persistedMapUiState = useMemo(
    () => parseMapDiscoveryUrlState(searchParams, { municipalDiscoveryEnabled }),
    [municipalDiscoveryEnabled, searchParams],
  );
  const persistedMapUiStateKey = useMemo(
    () => mapDiscoveryUrlStateKey(persistedMapUiState, { municipalDiscoveryEnabled }),
    [municipalDiscoveryEnabled, persistedMapUiState],
  );
  const destination = assistant?.destination ?? null;
  const smartReturnMode = searchParams.get('smartReturn') === '1';
  // The search the URL named when the page opened: a reload, Back from a detail page, a shared link.
  const [initialSearch] = useState(() => {
    const fromUrl = parseMapSearchUrlState(searchParams);
    return {
      ...fromUrl,
      // A selection needs its layer.
      spotId: persistedMapUiState.communityLayerVisible ? fromUrl.spotId : null,
      facilityId:
        municipalDiscoveryEnabled && persistedMapUiState.municipalLayerVisible
          ? fromUrl.facilityId
          : null,
    };
  });
  const restoredSelection = initialSearch.spotId !== null || initialSearch.facilityId !== null;
  const [params, setParams] = useState<NearbySearchParams | null>(() =>
    initialSearch.center
      ? {
          lat: initialSearch.center.lat,
          lng: initialSearch.center.lng,
          radius: initialSearch.radius,
          limit: initialSearch.limit,
        }
      : null,
  );
  /** Municipal discovery radius — independent of community form `radius`. */
  const [municipalRadiusMeters, setMunicipalRadiusMeters] = useState(
    initialSearch.municipalRadiusMeters,
  );
  const [geoStatus, setGeoStatus] = useState<GeoStatus>('idle');
  const [geoError, setGeoError] = useState<string | null>(null);
  // The on-mount position request has not answered yet.
  const [firstPositionPending, setFirstPositionPending] = useState(false);
  // Whether the search on screen is the page's own one around the default centre, made for want of a
  // position, and whether the user moved the map since: by hand, with the zoom buttons, or with a
  // control that takes the map to a result or the parked car. A position that comes after that
  // search may replace it while the user has done neither, and nothing is selected (E2E-WB-36).
  const defaultCenterSearchRef = useRef(false);
  const mapMovedSinceDefaultSearchRef = useRef(false);
  const [mapZoom, setMapZoom] = useState(initialSearch.center ? LOCATED_ZOOM : DEFAULT_MAP_ZOOM);
  // Bumped when the user asks to be taken somewhere (locate, a chosen place): the map goes there
  // even when the centre and zoom it is given are the ones it already had.
  const [recenterRequest, setRecenterRequest] = useState(0);
  const [centerSource, setCenterSource] = useState<CenterSource | null>(() => {
    if (!initialSearch.center) return null;
    return initialSearch.center.label
      ? { kind: 'place', label: initialSearch.center.label }
      : { kind: 'point' };
  });
  const centerLabel =
    centerSource === null
      ? null
      : 'label' in centerSource
        ? centerSource.label
        : t(CENTER_LABEL_KEYS[centerSource.kind]);
  // The line about the search centre is a sentence: it starts with a capital letter, unless it
  // starts with a place name, which keeps its own casing.
  const centerLine = (key: 'searchingNear' | 'near') => {
    const line = t(key, { label: centerLabel });
    return centerSource && 'label' in centerSource
      ? line
      : sentenceStart(line, i18n.resolvedLanguage ?? i18n.language);
  };
  const [advancedOpen, setAdvancedOpen] = useState(false);
  const [smartReturnBannerOpen, setSmartReturnBannerOpen] = useState(true);

  // Discovery state (selection is shared by map markers, the preview card, and
  // the result list; filters/sort are client-side presentation only).
  const [selectedId, setSelectedId] = useState<string | null>(initialSearch.spotId);
  const [selectedMunicipalId, setSelectedMunicipalId] = useState<string | null>(
    initialSearch.facilityId,
  );
  /** The car park asked for by name: by the URL, or picked from the favourites or the recommendations (WMAP-18). */
  const [namedFacilityId, setNamedFacilityId] = useState(initialSearch.facilityId);
  /** One that could not be read: the address keeps it for a reload, until the next search or choice. */
  const [unreadFacilityId, setUnreadFacilityId] = useState<string | null>(null);
  // A selection restored from the URL counts as made on the map: the list brings its card into view.
  const [selectionOrigin, setSelectionOrigin] = useState<DiscoverySelectionOrigin | null>(
    restoredSelection ? 'map' : null,
  );
  // The selection the URL named, for as long as the answers that hold it or not are awaited.
  const awaitedSelectionRef = useRef(initialSearch.spotId ?? initialSearch.facilityId);
  const [filters, setFilters] = useState<SpotFilters>(initialSearch.filters);
  const [municipalFilters, setMunicipalFilters] = useState<MunicipalFacilityFilters>(
    persistedMapUiState.municipalFilters,
  );
  const [sort, setSort] = useState<SpotSort | null>(initialSearch.sort);
  /** Dual-inventory layer visibility (WEB-MUNI-05) — presentation only. */
  const [communityLayerVisible, setCommunityLayerVisible] = useState(
    persistedMapUiState.communityLayerVisible,
  );
  const [municipalLayerVisible, setMunicipalLayerVisible] = useState(
    persistedMapUiState.municipalLayerVisible,
  );
  // A restored search opens its results on phones as a new one does; with a restored selection
  // the sheet stays down, out of the preview's way.
  const [sheetState, setSheetState] = useState<SheetState>(
    initialSearch.center && !restoredSelection ? 'half' : 'collapsed',
  );
  // The sidebar and the sheet cover every corner of the map canvas, so the map's attribution is shown in
  // them instead: in the sidebar's footer, or in the sheet's always-visible peek (Asana 1219145771874977).
  const [attributionTarget, setAttributionTarget] = useState<HTMLElement | null>(null);
  const [tileNoticeTarget, setTileNoticeTarget] = useState<HTMLElement | null>(null);
  /** N-11: style/tile/source failures leave the canvas blank — show an alert and keep the list. */
  const [mapUnavailable, setMapUnavailable] = useState(false);
  const mapUnavailableTitleId = useId();
  // On phones the expanded sheet stops below the page's own top overlay (search, quick actions, alerts),
  // so the overlay cannot cover the sheet's handle or the attribution in its peek.
  const [phoneTopOverlay, setPhoneTopOverlay] = useState<HTMLElement | null>(null);
  const sheetPeek = useCollapsedPeek();
  const phoneTopEdge = usePhoneTopEdge(phoneTopOverlay, sheetPeek);
  const sheetTopInset = phoneTopEdge.inset;
  /** Visual emphasis for the parked-car marker (card stays non-dismissible). */
  const [parkedCarSelected, setParkedCarSelected] = useState(false);
  // Whether a spot, a car park or the parked car is selected, for the position answers that come late.
  const selectionSetRef = useRef(false);
  useLayoutEffect(() => {
    selectionSetRef.current = selectedId !== null || selectedMunicipalId !== null || parkedCarSelected;
  });
  const [parkedCarFocusRequest, setParkedCarFocusRequest] =
    useState<ParkedCarFocusRequest | null>(null);
  const [resultFocusRequest, setResultFocusRequest] = useState<ParkedCarFocusRequest | null>(null);
  const parkedFocusTokenRef = useRef(0);
  const isApplyingUrlStateRef = useRef(false);
  const initialUrlWriteDoneRef = useRef(false);
  const lastSeenPersistedMapUiStateKeyRef = useRef(persistedMapUiStateKey);

  const isDesktop = useMediaQuery(MAP_SIDEBAR_QUERY);
  const belowHeader = useMediaQuery(DESKTOP_QUERY);
  const sheetBesideMap = useMediaQuery(SHEET_BESIDE_MAP_QUERY) && !isDesktop;
  const shortScreen = useMediaQuery(SHORT_SCREEN_QUERY);
  const offlineRoom = belowHeader ? OFFLINE_ROOM_BELOW_HEADER : OFFLINE_ROOM;
  // On a phone a toast starts below the whole top overlay (search row, centre line, "Search this
  // area"), and the cards above the collapsed sheet make room for it while it shows.
  const { toasts } = useSonner();
  const toastShown = toasts.length > 0;
  const [toastRoom, setToastRoom] = useState(PHONE_TOAST_ROOM);
  useEffect(() => {
    // A frame later: the toaster draws the toast in an update of its own.
    const frame = requestAnimationFrame(() => {
      const heights = [...document.querySelectorAll<HTMLElement>('[data-sonner-toast]')].map((toast) => toast.offsetHeight);
      setToastRoom(Math.max(PHONE_TOAST_ROOM, ...heights.map((height) => height + PHONE_TOAST_GAP)));
    });
    return () => cancelAnimationFrame(frame);
  }, [toasts]);
  useLayoutEffect(() => {
    if (isDesktop) return;
    const root = document.documentElement;
    root.style.setProperty('--parkio-phone-toast-top', `calc(${phoneTopEdgeCss(phoneTopEdge)})`);
    return () => {
      root.style.removeProperty('--parkio-phone-toast-top');
    };
  }, [isDesktop, phoneTopEdge]);
  const isAuthenticated = useAuthStore((state) => state.isAuthenticated);
  // One page clock (#669): ages cached municipal occupancy, ticks spot countdowns and
  // drops spots past expiresAt between the nearby queries' 30 s refetches.
  const nowMs = useDiscoveryClock();

  const smartReturnQuery = useMySmartReturnQuery({
    enabled: isAuthenticated && smartReturnMode,
    staleTime: 30_000,
  });

  const smartReturnHomeLatitude = smartReturnQuery.data?.homeLatitude ?? null;
  const smartReturnHomeLongitude = smartReturnQuery.data?.homeLongitude ?? null;
  const smartReturnHomeConfigured = smartReturnHomeLatitude !== null && smartReturnHomeLongitude !== null;
  // Only while the search is the one around the home: its sentence names the results on the page.
  const showSmartReturnReadyBanner =
    smartReturnMode &&
    smartReturnBannerOpen &&
    smartReturnHomeConfigured &&
    centerSource?.kind === 'home';
  const showSmartReturnSetupNotice =
    smartReturnMode &&
    smartReturnBannerOpen &&
    smartReturnQuery.isSuccess &&
    !smartReturnHomeConfigured;
  // The settings could not be read, also while a retry runs. The page then starts as without the mode,
  // and offers the retry until the user searches somewhere of their own.
  const smartReturnFailed =
    smartReturnMode && smartReturnQuery.data === undefined && smartReturnQuery.isFetchedAfterMount;
  const showSmartReturnFailedNotice =
    smartReturnFailed &&
    (centerSource === null || centerSource.kind === 'location' || centerSource.kind === 'default');

  // The Smart Return notice speaks of spots within the account's Smart Return distance. While its
  // result is on the map, the search uses that distance too, unless the form or the URL names a radius.
  // `params` stay without it, so it is not written into the URL as a radius the user typed.
  const preferencesQuery = useMyPreferencesQuery({ enabled: isAuthenticated && smartReturnMode });
  const smartReturnDistancePending = smartReturnMode && preferencesQuery.isPending;
  // Not for long: without it the search takes the default, and once more the stored one when it comes.
  const [smartReturnDistanceLate, setSmartReturnDistanceLate] = useState(false);
  useEffect(() => {
    if (!smartReturnDistancePending) return;
    const timer = setTimeout(() => setSmartReturnDistanceLate(true), SMART_RETURN_DISTANCE_WAIT_MS);
    return () => clearTimeout(timer);
  }, [smartReturnDistancePending]);
  const awaitsSmartReturnDistance = smartReturnDistancePending && !smartReturnDistanceLate;
  const smartReturnDistance = preferencesQuery.data?.preferredRadiusMeters ?? SMART_RETURN_DEFAULT_DISTANCE_METERS;
  const spotSearchParams = useMemo<NearbySearchParams | null>(
    () =>
      params && showSmartReturnReadyBanner && params.radius === undefined
        ? { ...params, radius: smartReturnDistance }
        : params,
    [params, showSmartReturnReadyBanner, smartReturnDistance],
  );

  // Nearby hook keeps prior results via placeholderData while a re-search loads
  // (new center/radius/"use my location") instead of flashing the skeleton.
  const search = useNearbySpotsQuery(spotSearchParams);
  const municipalParams = useMemo((): MunicipalFacilityNearbyParams | null => {
    if (!params) return null;
    return {
      lat: params.lat,
      lng: params.lng,
      radiusMeters: municipalRadiusMeters,
      // Independent of community spot limit — dense inventory must not silently truncate at 20.
      limit: 100,
    };
  }, [municipalRadiusMeters, params]);
  // No request, and so no 30 s poll, while the municipal layer is hidden (as mobile).
  const municipalSearch = useNearbyMunicipalFacilitiesQuery(municipalParams, {
    enabled: municipalDiscoveryEnabled && municipalLayerVisible,
  });
  // Cached occupancy ages from the device time the facilities arrived, so device clock skew
  // moves a transition by at most one class width (#669).
  const municipalFreshnessClock = useMemo(
    () => ({ nowMs, receivedAtMs: municipalSearch.dataUpdatedAt }),
    [nowMs, municipalSearch.dataUpdatedAt],
  );
  /** Roadside API max radius is 5 km — clamp independently of facility radius presets. */
  const roadsideParams = useMemo((): RoadsideSegmentNearbyParams | null => {
    if (!params) return null;
    return {
      lat: params.lat,
      lng: params.lng,
      radiusMeters: Math.min(municipalRadiusMeters, ROADSIDE_MAX_RADIUS_METERS),
      limit: 50,
    };
  }, [municipalRadiusMeters, params]);
  // Roadside rows are asked for only after a facilities answer of this tab said they are published
  // (or came from an older server that does not say), so a tab whose server does not publish them
  // sends no roadside request.
  const roadsidePublished = roadsideRequestAllowed(useRoadsidePublication());
  // Roadside rows are shown in the municipal layer: no request while it is hidden.
  const roadsideRequested =
    municipalDiscoveryEnabled && municipalLayerVisible && roadsidePublished;
  const roadsideSearch = useNearbyRoadsideSegmentsQuery(roadsideParams, {
    enabled: roadsideRequested,
  });

  const handleMunicipalRadiusMetersChange = useCallback((next: number) => {
    if (!isValidMunicipalRadiusMeters(next)) return;
    setMunicipalRadiusMeters(clampMunicipalRadiusMeters(next));
  }, []);

  const activeSessionQuery = useActiveParkingSessionQuery({ enabled: isAuthenticated });
  // For the parking card: asked for together with the record, so its question is there from the start.
  useParkingSessionLifecycleConfigQuery({ enabled: isAuthenticated });
  const activeSession =
    isAuthenticated && activeSessionQuery.data?.status === 'ACTIVE'
      ? activeSessionQuery.data
      : null;
  // The record's card, which may ask whether the car is still there, shows only while the phone sheet is
  // down, so the page's first search does not open the sheet over a running record (LK-4). A record that
  // is known only after that search takes the sheet down again, unless the user has used it or searched.
  const recordKnown = !activeSessionQuery.isPending;
  const recordRuns = activeSession !== null;
  const recordRef = useRef({ known: false, runs: false });
  const sheetAwaitsRecordRef = useRef(false);
  useLayoutEffect(() => {
    recordRef.current = { known: recordKnown, runs: recordRuns };
    if (!sheetAwaitsRecordRef.current) return;
    sheetAwaitsRecordRef.current = false;
    if (recordRuns) setSheetState('collapsed');
  }, [recordKnown, recordRuns]);
  const handleSheetStateChange = useCallback((state: SheetState) => {
    sheetAwaitsRecordRef.current = false;
    setSheetState(state);
  }, []);
  const parkedCarCoords = useMemo(() => {
    if (!activeSession) return null;
    if (!isUsableParkedCoordinate(activeSession.latitude, activeSession.longitude)) return null;
    return { latitude: activeSession.latitude, longitude: activeSession.longitude };
  }, [activeSession]);

  /**
   * Shared map-focus path: card CTA, marker click, and floating recenter. The question whether the car
   * is still there does not stand between the driver and the car.
   */
  const focusParkedCar = useCallback(() => {
    if (!parkedCarCoords) return;
    mapMovedSinceDefaultSearchRef.current = true;
    parkedFocusTokenRef.current += 1;
    setParkedCarSelected(true);
    setParkedCarFocusRequest({
      latitude: parkedCarCoords.latitude,
      longitude: parkedCarCoords.longitude,
      token: parkedFocusTokenRef.current,
    });
  }, [parkedCarCoords]);

  // Drop parked-car emphasis when the ACTIVE session disappears (complete/logout).
  useEffect(() => {
    if (!parkedCarCoords) {
      setParkedCarSelected(false);
      setParkedCarFocusRequest(null);
    }
  }, [parkedCarCoords]);

  const vehicleQuery = useMyVehicleQuery({
    enabled: isAuthenticated,
    staleTime: 5 * 60_000,
  });

  // Distance is computed from the *real* searched center; no center ⇒ no distance.
  // Memoized so distance/sort recompute only when the data or center truly change.
  const searchCenter = useMemo(
    () => (params ? { lat: params.lat, lng: params.lng } : null),
    [params],
  );
  const allSpotsWithDistance = useMemo(
    () => withDistance(search.data ?? [], searchCenter),
    [search.data, searchCenter],
  );
  // Expired spots leave the list, the map and the selection without waiting for a refetch.
  // Same array while nothing expires, so the clock does not rebuild the markers.
  const spotsWithDistance = useMemo(
    () => withoutExpiredSpots(allSpotsWithDistance, { nowMs, receivedAtMs: search.dataUpdatedAt }),
    [allSpotsWithDistance, nowMs, search.dataUpdatedAt],
  );

  const statuses = useMemo(() => deriveStatuses(spotsWithDistance), [spotsWithDistance]);
  const hasSearchCenter = searchCenter !== null;
  const sortOptions = useMemo(() => availableSorts(hasSearchCenter), [hasSearchCenter]);
  const effectiveSort: SpotSort =
    sort && sortOptions.includes(sort) ? sort : defaultSort(hasSearchCenter);

  const visibleSpots = useMemo(
    () => sortSpots(filterSpots(spotsWithDistance, filters), effectiveSort),
    [spotsWithDistance, filters, effectiveSort],
  );

  // Selection is resolved from the *unfiltered* set so a selected spot survives
  // filter/sort changes even if it is filtered out of the visible list.
  const selectedSpot = useMemo(
    () => spotsWithDistance.find((spot) => spot.id === selectedId) ?? null,
    [spotsWithDistance, selectedId],
  );

  // Roadside rows join the facility list and never stand in for it: while the facility list
  // failed, the map shows no more than the list does.
  const roadsideRows =
    roadsidePublished && municipalSearch.data !== undefined ? roadsideSearch.data : undefined;
  const municipalFacilities = useMemo(() => {
    if (!municipalDiscoveryEnabled) return [];
    const facilities = municipalSearch.data ?? [];
    const roadside = (roadsideRows ?? [])
      .map(toMunicipalFacilityFromRoadside)
      .filter((facility) => isValidLatLng(facility.latitude, facility.longitude));
    if (roadside.length === 0) return facilities;
    const seen = new Set(facilities.map((facility) => facility.id));
    const merged = [...facilities];
    for (const segment of roadside) {
      if (seen.has(segment.id)) continue;
      seen.add(segment.id);
      merged.push(segment);
    }
    if (!searchCenter) return merged;
    // One list in distance order: roadside rows are not all farther away than the facilities.
    const distance = new Map(
      merged.map((row) => [
        row.id,
        haversineMeters(searchCenter, { lat: row.latitude, lng: row.longitude }),
      ]),
    );
    return merged.sort((a, b) => distance.get(a.id)! - distance.get(b.id)!);
  }, [municipalDiscoveryEnabled, municipalSearch.data, roadsideRows, searchCenter]);
  /** Facility API hit the limit — radius continuation must change radiusMeters. */
  const municipalFacilityResultsCapped = Boolean(
    municipalParams?.limit != null
      && (municipalSearch.data?.length ?? 0) >= municipalParams.limit,
  );
  /** The roadside answer hit its own limit, whatever the facility count. */
  const roadsideResultsCapped = Boolean(
    roadsideParams?.limit != null && (roadsideRows?.length ?? 0) >= roadsideParams.limit,
  );
  /** Roadside rows come from 5 km at most, also when facilities come from a wider radius. */
  const roadsideRadiusLimited =
    roadsideRows !== undefined && municipalRadiusMeters > ROADSIDE_MAX_RADIUS_METERS;
  const municipalSourceLabels = useMemo(
    () => availableMunicipalSourceLabels(municipalFacilities),
    [municipalFacilities],
  );
  const municipalFacilityTypes = useMemo(
    () => availableMunicipalFacilityTypes(municipalFacilities),
    [municipalFacilities],
  );
  // Source and type filters from the URL are checked against the rows once both inventories have
  // answered: a roadside-only filter must survive a facilities answer that comes first.
  const municipalRowsSettled =
    municipalSearch.isSuccess && (!roadsideRequested || !roadsideSearch.isPending);
  const urlStateOptions = useMemo(
    () => ({
      municipalDiscoveryEnabled,
      availableSourceLabels: municipalRowsSettled ? municipalSourceLabels : undefined,
      availableFacilityTypes: municipalRowsSettled ? municipalFacilityTypes : undefined,
    }),
    [
      municipalDiscoveryEnabled,
      municipalFacilityTypes,
      municipalRowsSettled,
      municipalSourceLabels,
    ],
  );
  const canonicalSearchParams = useMemo(
    () => canonicalizeMapDiscoveryUrlState(searchParams, urlStateOptions),
    [searchParams, urlStateOptions],
  );
  const canonicalSearchParamsKey = canonicalSearchParams.toString();
  const persistedStateFromComponent = useMemo<MapDiscoveryUrlState>(
    () => ({
      communityLayerVisible,
      municipalLayerVisible,
      municipalFilters,
    }),
    [communityLayerVisible, municipalLayerVisible, municipalFilters],
  );
  const persistedStateFromComponentKey = useMemo(
    () => mapDiscoveryUrlStateKey(persistedStateFromComponent, urlStateOptions),
    [persistedStateFromComponent, urlStateOptions],
  );
  const searchUrlState = useMemo<MapSearchUrlState>(() => {
    const chosen = centerSource?.kind === 'place' || centerSource?.kind === 'point';
    return {
      center:
        params && chosen
          ? {
              lat: params.lat,
              lng: params.lng,
              label: centerSource.kind === 'place' ? centerSource.label : null,
            }
          : null,
      // Until the first search has run, the form still holds what the URL said.
      radius: params ? params.radius : initialSearch.radius,
      limit: params ? params.limit : initialSearch.limit,
      municipalRadiusMeters,
      sort,
      filters,
      spotId: selectedId,
      facilityId: selectedMunicipalId ?? unreadFacilityId,
    };
  }, [
    centerSource,
    filters,
    initialSearch.limit,
    initialSearch.radius,
    municipalRadiusMeters,
    params,
    selectedId,
    selectedMunicipalId,
    sort,
    unreadFacilityId,
  ]);
  const visibleMunicipalFacilities = useMemo(
    () => filterMunicipalFacilities(municipalFacilities, municipalFilters, municipalFreshnessClock),
    [municipalFacilities, municipalFilters, municipalFreshnessClock],
  );
  // Selection resolves from the unfiltered set so a selected facility survives
  // filter changes (and /facilities/:id deep links stay independent of filters).
  const listedMunicipalFacility = useMemo(
    () => municipalFacilities.find((facility) => facility.id === selectedMunicipalId) ?? null,
    [municipalFacilities, selectedMunicipalId],
  );
  // A selection goes once the answers for the current search do not hold it. Not before they are
  // there: a selection restored from the URL is still waiting for them, and the answer kept on
  // screen from the previous search says nothing about this one.
  const municipalAnswersSettled =
    municipalSearch.isSuccess &&
    !municipalSearch.isPlaceholderData &&
    !(roadsideRequested && roadsideSearch.isPending) &&
    !roadsideSearch.isPlaceholderData;
  // The lists can leave out a car park asked for by name: a saved row of the city's list gives way to İZUM's
  // own record of the same place, which has another id. The request of its page has it all the same.
  const askedByName = selectedMunicipalId !== null && selectedMunicipalId === namedFacilityId;
  const namedFacility = useMunicipalFacilityDetailQuery(askedByName ? namedFacilityId : null, {
    enabled: municipalAnswersSettled && listedMunicipalFacility === null,
  });
  const namedFacilityLost = namedFacility.data ? isNotFound(namedFacility.error) : namedFacility.isError;
  // Within the searched circle only, where a list would hold it too: another search leaves it behind.
  const unlistedFacility =
    namedFacility.data &&
    !namedFacilityLost &&
    searchCenter &&
    haversineMeters(searchCenter, { lat: namedFacility.data.latitude, lng: namedFacility.data.longitude }) <=
      municipalRadiusMeters
      ? namedFacility.data
      : null;
  const selectedMunicipalFacility = listedMunicipalFacility ?? unlistedFacility;
  // Its numbers age from the time of the answer they came with.
  const selectedMunicipalClock = useMemo(
    () => ({ nowMs, receivedAtMs: listedMunicipalFacility ? municipalSearch.dataUpdatedAt : namedFacility.dataUpdatedAt }),
    [listedMunicipalFacility, municipalSearch.dataUpdatedAt, namedFacility.dataUpdatedAt, nowMs],
  );
  const selectedMunicipalDistance = useMemo(() => {
    if (!selectedMunicipalFacility || !searchCenter) return null;
    return haversineMeters(
      { lat: searchCenter.lat, lng: searchCenter.lng },
      { lat: selectedMunicipalFacility.latitude, lng: selectedMunicipalFacility.longitude },
    );
  }, [selectedMunicipalFacility, searchCenter]);

  // A selected place's card is the last of the card stack, with its actions at its foot.
  // While a place is selected, a stack taller than its room scrolls from its end, so those actions
  // stay in view while the room above the sheet or the cards change (WMAP-27); the head of the first
  // card is what scrolls away then. A newly selected place, or the stack shown again under a
  // collapsed sheet, starts at that end even after the user scrolled up. Without a selected place
  // the stack scrolls from its head, as it did before.
  const [cardScroller, setCardScroller] = useState<HTMLDivElement | null>(null);
  const selectedPlace = selectedMunicipalFacility ?? selectedSpot;
  const selectedCardKey = selectedPlace?.id ?? null;
  useLayoutEffect(() => {
    // The end, however the browser counts a reversed scroller's position: a value past it is clamped.
    if (cardScroller && selectedCardKey !== null) cardScroller.scrollTop = cardScroller.scrollHeight;
  }, [cardScroller, selectedCardKey, sheetState]);
  // The card that comes when a record ends starts at its head too: by itself the stack would stay where it
  // was scrolled to for the question on the record's card.
  useLayoutEffect(() => {
    if (cardScroller && selectedCardKey === null) cardScroller.scrollTop = 0;
  }, [cardScroller, recordRuns, selectedCardKey]);

  // How far the page's panels reach into the map. The map centres what it shows in the rest, so the
  // place searched is not under the sheet, and keeps its controls there. While hardly any of the map
  // shows (the sheet fully open, the search options open), it stays as it was.
  const [sheetSize, setSheetSize] = useState<{ height: number; state: SheetState | null }>({
    height: sheetPeek,
    state: null,
  });
  const handleSheetHeightChange = useCallback(
    (height: number, state: SheetState) => setSheetSize({ height, state }),
    [],
  );
  const cardsHeight = useElementHeight(cardScroller);
  // On a desktop the cards start below the search panel, however tall it is (LK-3).
  const [searchPanel, setSearchPanel] = useState<HTMLElement | null>(null);
  const searchPanelHeight = useElementHeight(searchPanel);
  const { inset: cardsTop, limit: cardsLimit, width: overlayWidth } = phoneTopEdge;
  // A window that low (320x256, a laptop at 400 %) leaves the cards a strip. There they also take the room
  // of the closed sheet: a chosen place's card always, any other while it has the focus, as after a press on it.
  const cardsCramped = !isDesktop && cardsLimit !== null && cardsLimit - cardsTop < MIN_CARD_ROOM;
  const mapHeight = phoneTopEdge.limit === null ? null : phoneTopEdge.limit + sheetPeek;
  /** For what lies at the top of the page, 8 px from its edge: as high as the page at most. */
  const overlayMaxHeight =
    mapHeight === null ? undefined : { maxHeight: `calc(${mapHeight - 16}px - ${offlineRoom})` };
  const nextInsets = useMemo((): MapViewInsets => {
    if (isDesktop) return { top: 0, right: SIDEBAR_WIDTH * remInPx(), bottom: 0, left: 0 };
    if (sheetBesideMap) return { top: 0, right: 0, bottom: 0, left: overlayWidth };
    const cards = cardsHeight > 0 ? cardsHeight - 2 * CARD_SHADOW_ROOM + PHONE_CARD_GAP : 0;
    return { top: sheetTopInset, right: 0, bottom: sheetSize.height + cards, left: 0 };
  }, [isDesktop, overlayWidth, cardsHeight, sheetBesideMap, sheetSize.height, sheetTopInset]);
  const mapRoom = isDesktop || mapHeight === null ? Infinity : mapHeight - nextInsets.top - nextInsets.bottom;
  const mapCovered = mapRoom < MIN_MAP_ROOM;
  const [coveredInsets, setCoveredInsets] = useState(nextInsets);
  // The sheet reports its height just after the render that changes its state: not before it has.
  const insetsSettled = isDesktop || sheetSize.state === null || sheetSize.state === sheetState;
  if (insetsSettled && !mapCovered && coveredInsets !== nextInsets) setCoveredInsets(nextInsets);
  const controlsFit = mapRoom >= MAP_RAIL_ROOM + (parkedCarCoords ? PARKED_CAR_BUTTON_ROOM : 0);
  // Keep recenter reachable when ACTIVE even if a spot preview is selected.
  const railShown = isDesktop || (controlsFit && (selectedPlace === null || Boolean(parkedCarCoords)));
  // Without room for the rail over an open map the search row has the locate button (LK-34). Not while a
  // place's card or the whole sheet takes that room: closing them brings a button back, and the search
  // field would change its width with each of them.
  const locateInSearchRow = !controlsFit && selectedPlace === null && sheetState !== 'expanded';

  const selectSpot = useCallback(
    (id: string | null, origin: DiscoverySelectionOrigin = 'system') => {
      setSelectedId(id);
      setSelectionOrigin(id === null ? null : origin);
      if (id !== null) {
        setSelectedMunicipalId(null);
        setParkedCarSelected(false);
      }
      // On mobile the preview owns the bottom band; drop the sheet to its peek so
      // the two never fight for the same space (and the sheet handle stays visible
      // just below the preview). Desktop has dedicated space for both.
      if (id !== null && !isDesktop) setSheetState('collapsed');
    },
    [isDesktop],
  );

  const selectMunicipalFacility = useCallback(
    (id: string | null, origin: DiscoverySelectionOrigin = 'system') => {
      setSelectedMunicipalId(id);
      setSelectionOrigin(id === null ? null : origin);
      if (id !== null) {
        setSelectedId(null);
        setParkedCarSelected(false);
        trackProductEvent('facility_preview_opened', {
          selectionOrigin: origin === 'map' || origin === 'list' ? origin : 'unknown',
        });
      }
      if (id !== null && !isDesktop) setSheetState('collapsed');
    },
    [isDesktop],
  );

  const clearSelection = useCallback(() => {
    selectSpot(null);
    selectMunicipalFacility(null);
  }, [selectMunicipalFacility, selectSpot]);
  const { pageRef, attachPreview, rememberKeyboardPress, moveFocusToPreview, closePreview } = usePreviewFocus({
    cardKey: selectedCardKey,
    onClose: clearSelection,
    fallback: firstResultControl,
  });
  /** The keyboard focus reached the map while a panel covers it: the panel makes room. */
  const showMapToKeyboard = (event: FocusEvent) => {
    // The map's notices are drawn in the page's top overlay, but their events come here too.
    if (!event.currentTarget.contains(event.target) || !event.target.matches(':focus-visible')) return;
    // Beside the sheet the search options lie over the map, whatever its room is.
    if (mapCovered || sheetBesideMap) setAdvancedOpen(false);
    if (mapCovered && sheetState === 'expanded') setSheetState('half');
  };

  /** The list's "show on map": the marker comes into view on every press, selected already or not. */
  const showResultOnMap = useCallback((result: { latitude: number; longitude: number } | undefined) => {
    if (!result) return;
    mapMovedSinceDefaultSearchRef.current = true;
    parkedFocusTokenRef.current += 1;
    setResultFocusRequest({
      latitude: result.latitude,
      longitude: result.longitude,
      token: parkedFocusTokenRef.current,
    });
  }, []);

  // Strip assistant URL params when the feature flag is off.
  useEffect(() => {
    if (assistant) return;
    const stripped = stripAssistantUrlParams(searchParams);
    if (stripped.toString() !== searchParams.toString()) {
      setSearchParams(stripped, { replace: true });
    }
  }, [assistant, searchParams, setSearchParams]);

  const handleQuickParkedCar = useCallback(() => {
    if (!parkedCarCoords || !activeSession) return;
    trackReturnToCarStarted();
    setParkedCarSelected(true);
    focusParkedCar();
    if (!isDesktop) setSheetState('half');
  }, [activeSession, focusParkedCar, isDesktop, parkedCarCoords]);

  const handleSelectSpotWithAssistant = useCallback(
    (id: string | null, origin: DiscoverySelectionOrigin = 'system') => {
      selectSpot(id, origin);
      if (!assistant?.destination) return;
      if (id == null) {
        assistant.selectCandidateById(null);
        return;
      }
      const match = assistant.recommendations.data?.candidates.find(
        (c) => c.channel === 'COMMUNITY_SPOT' && c.refId === id,
      );
      assistant.selectCandidateById(match?.id ?? null);
    },
    [assistant, selectSpot],
  );

  const handleSelectMunicipalWithAssistant = useCallback(
    (id: string | null, origin: DiscoverySelectionOrigin = 'system') => {
      selectMunicipalFacility(id, origin);
      if (!assistant?.destination) return;
      if (id == null) {
        assistant.selectCandidateById(null);
        return;
      }
      const match = assistant.recommendations.data?.candidates.find(
        (c) => c.channel === 'MUNICIPAL_FACILITY' && c.refId === id,
      );
      assistant.selectCandidateById(match?.id ?? null);
    },
    [assistant, selectMunicipalFacility],
  );

  const handleCommunityLayerVisibleChange = useCallback((visible: boolean) => {
    setCommunityLayerVisible(visible);
    if (!visible) {
      setSelectedId(null);
      setSelectionOrigin(null);
    }
  }, []);

  const handleMunicipalLayerVisibleChange = useCallback((visible: boolean) => {
    setMunicipalLayerVisible(visible);
    if (!visible) {
      setSelectedMunicipalId(null);
      setSelectionOrigin(null);
    }
  }, []);

  useEffect(() => {
    if (canonicalSearchParamsKey !== searchParams.toString()) {
      setSearchParams(canonicalSearchParams, { replace: true });
    }
  }, [canonicalSearchParams, canonicalSearchParamsKey, searchParams, setSearchParams]);

  useEffect(() => {
    if (lastSeenPersistedMapUiStateKeyRef.current === persistedMapUiStateKey) {
      return;
    }
    lastSeenPersistedMapUiStateKeyRef.current = persistedMapUiStateKey;

    isApplyingUrlStateRef.current = true;
    setCommunityLayerVisible(persistedMapUiState.communityLayerVisible);
    if (!persistedMapUiState.communityLayerVisible) {
      setSelectedId(null);
      setSelectionOrigin(null);
    }
    setMunicipalLayerVisible(persistedMapUiState.municipalLayerVisible);
    if (!persistedMapUiState.municipalLayerVisible) {
      setSelectedMunicipalId(null);
      setSelectionOrigin(null);
    }
    setMunicipalFilters(persistedMapUiState.municipalFilters);
  }, [persistedMapUiState, persistedMapUiStateKey]);

  useEffect(() => {
    if (isApplyingUrlStateRef.current) {
      if (persistedStateFromComponentKey === persistedMapUiStateKey) {
        isApplyingUrlStateRef.current = false;
      }
      return;
    }

    const currentKey = searchParams.toString();
    // Compared as parsed values: the same layers and filters written in another order, as after
    // another owner's write or in a hand-written URL, are not a change of them.
    const layersChanged =
      mapDiscoveryUrlStateKey(
        parseMapDiscoveryUrlState(searchParams, urlStateOptions),
        urlStateOptions,
      ) !== persistedStateFromComponentKey;
    const nextSearchParams = serializeMapDiscoveryUrlState(
      serializeMapSearchUrlState(searchParams, searchUrlState),
      persistedStateFromComponent,
      urlStateOptions,
    );
    const nextKey = nextSearchParams.toString();
    if (currentKey === nextKey) {
      initialUrlWriteDoneRef.current = true;
      return;
    }

    // The search itself never adds a history entry: Back leaves the map, it does not replay it.
    setSearchParams(nextSearchParams, {
      replace: !initialUrlWriteDoneRef.current || !layersChanged,
    });
    initialUrlWriteDoneRef.current = true;
  }, [
    persistedMapUiStateKey,
    persistedStateFromComponent,
    persistedStateFromComponentKey,
    searchParams,
    searchUrlState,
    setSearchParams,
    urlStateOptions,
  ]);

  // One that the lists hold is not asked for: nothing changes for it below while this waits.
  const awaitsNamedFacility = askedByName && namedFacility.isPending;
  useEffect(() => {
    if (selectedMunicipalId === null) {
      return;
    }
    if (!municipalAnswersSettled || awaitsNamedFacility) return;
    const namedByUrl = awaitedSelectionRef.current === selectedMunicipalId;
    if (namedByUrl) awaitedSelectionRef.current = null;
    // A car park asked for by name stays even where the facility filters leave it out of the list: the
    // user asked for that one (WMAP-18).
    const stays = askedByName
      ? selectedMunicipalFacility !== null
      : visibleMunicipalFacilities.some((facility) => facility.id === selectedMunicipalId);
    if (!stays) {
      setSelectedMunicipalId(null);
      setSelectionOrigin(null);
      const gone = isGone(namedFacility.error);
      setUnreadFacilityId(namedFacilityLost && !gone ? selectedMunicipalId : null);
      if (namedFacilityLost) showInfo(t(gone ? 'onDemand:chosenPlace.gone' : 'onDemand:chosenPlace.unread'));
      // The phone sheet stayed down for a preview that will not come: open it, as a search does.
      if ((namedByUrl || namedFacilityLost) && !isDesktop) setSheetState('half');
    }
  }, [
    askedByName,
    awaitsNamedFacility,
    isDesktop,
    municipalAnswersSettled,
    namedFacility.error,
    namedFacilityLost,
    selectedMunicipalFacility,
    selectedMunicipalId,
    t,
    visibleMunicipalFacilities,
  ]);
  // A spot that is only filtered out of the list stays selected; one the search no longer
  // returns, or one that expired, does not. The answer kept after a failed refresh counts: the
  // page clock still takes expired spots out of it.
  const spotAnswerSettled = search.data !== undefined && !search.isPlaceholderData;
  // The search a selected spot was last seen in. When it leaves that search's answers, it expired
  // or was taken, and the page says so, with the nearest other one; after a new search it just is
  // not there.
  const selectedSpotSeenInRef = useRef<NearbySearchParams | null>(null);
  useEffect(() => {
    if (selectedSpot && spotAnswerSettled) selectedSpotSeenInRef.current = spotSearchParams;
  }, [selectedSpot, spotAnswerSettled, spotSearchParams]);
  // What was said about "the place you selected" goes when another one is chosen. The spot's message goes with the
  // page too: its button acts on this map.
  const placeChosen = selectedPlace !== null;
  useEffect(() => {
    if (!placeChosen) return;
    for (const said of ['selectedSpotGone', 'onDemand:chosenPlace.gone', 'onDemand:chosenPlace.unread']) {
      dismissInfo(t(said));
    }
    setUnreadFacilityId(null);
  }, [placeChosen, t]);
  useEffect(() => () => dismissInfo(t('selectedSpotGone')), [t]);
  useEffect(() => {
    if (selectedId === null) return;
    if (!spotAnswerSettled) return;
    const namedByUrl = awaitedSelectionRef.current === selectedId;
    if (namedByUrl) awaitedSelectionRef.current = null;
    if (!spotsWithDistance.some((spot) => spot.id === selectedId)) {
      setSelectedId(null);
      setSelectionOrigin(null);
      if (namedByUrl && !isDesktop) setSheetState('half');
      if (selectedSpotSeenInRef.current !== null && selectedSpotSeenInRef.current === spotSearchParams) {
        const nearest = sortSpots(visibleSpots, 'nearest').find((spot) => !spot.viewerOwnsSpot);
        showInfo(
          t('selectedSpotGone'),
          nearest && nearest.distanceMeters !== null
            ? {
                description: t('preview.nearestOther', { distance: formatDistance(nearest.distanceMeters) }),
                action: {
                  label: t('common:actions.show'),
                  onClick: (event) => {
                    // The page itself notes only the presses inside it, and the toast lies outside.
                    rememberKeyboardPress(event);
                    selectSpot(nearest.id);
                    showResultOnMap(nearest);
                    moveFocusToPreview();
                  },
                },
              }
            : undefined,
        );
      }
      selectedSpotSeenInRef.current = null;
    }
  }, [
    isDesktop,
    moveFocusToPreview,
    rememberKeyboardPress,
    selectSpot,
    selectedId,
    showResultOnMap,
    spotAnswerSettled,
    spotSearchParams,
    spotsWithDistance,
    t,
    visibleSpots,
  ]);

  // Spot filters/sort reset when the search center/params change (existing behaviour).
  // Layer visibility is independent and intentionally preserved across re-searches.

  const {
    register,
    handleSubmit,
    setValue,
    watch,
    getValues,
    trigger,
    formState: { errors },
  } = useForm<NearbySearchFormValues>({
    resolver: zodResolver(nearbySearchSchema),
    defaultValues: {
      ...(initialSearch.center
        ? {
            lat: Number(initialSearch.center.lat.toFixed(6)),
            lng: Number(initialSearch.center.lng.toFixed(6)),
          }
        : {}),
      radius: initialSearch.radius,
      limit: initialSearch.limit,
    },
  });

  // True once any search has been committed; the on-mount location answer must not replace it.
  const searchCommittedRef = useRef(initialSearch.center !== null);
  // Only the last question counts, as in the share wizard: every search raises the number, except one
  // that was `counted` when it was asked (a position, the saved home) and the page's own around the
  // default centre. A position, a home or a typed search asked for before that moves nothing any more.
  const questionRef = useRef(0);
  /** The newest request for the position: its answer counts while its number is the last one. */
  const positionRequestRef = useRef<{ question: number } | null>(null);
  const runSearch = useCallback(
    (
      values: NearbySearchParams,
      {
        reveal = true,
        defaultCenter = false,
        counted = defaultCenter,
      }: { reveal?: boolean; defaultCenter?: boolean; counted?: boolean } = {},
    ) => {
      searchCommittedRef.current = true;
      sheetAwaitsRecordRef.current = false;
      defaultCenterSearchRef.current = defaultCenter;
      mapMovedSinceDefaultSearchRef.current = false;
      if (!counted) questionRef.current += 1;
      // A notice about the position speaks of the search before this one, or of the default centre.
      if (!defaultCenter) setGeoError(null);
      setUnreadFacilityId(null);
      setParams(values);
      if (!reveal) return;
      if (!isDesktop) setSheetState('half');
      setAdvancedOpen(false);
    },
    [isDesktop],
  );
  // Without a position nothing is searched, so a selection the URL named can never be found.
  const dropUnsearchableSelection = useCallback(() => {
    if (searchCommittedRef.current || awaitedSelectionRef.current === null) return;
    awaitedSelectionRef.current = null;
    setSelectedId(null);
    setSelectedMunicipalId(null);
    setSelectionOrigin(null);
  }, []);

  const onSubmit = handleSubmit((values) => {
    // Coordinates typed into the form are a chosen point. Unchanged ones keep their source, so
    // a new radius around the device position does not put that position into the URL.
    const moved =
      !params ||
      Math.abs(values.lat - params.lat) > 1e-6 ||
      Math.abs(values.lng - params.lng) > 1e-6;
    if (moved) setCenterSource({ kind: 'point' });
    runSearch(values);
  });

  // Empty inputs must not read as 0,0 (Number('') === 0) — that opened the map
  // on empty ocean off the African coast.
  const latValue = parseCoord(watch('lat'));
  const lngValue = parseCoord(watch('lng'));
  // In range as well as finite: the map throws on a latitude beyond 90, typed here before any
  // validation runs, and takes the whole page down with it.
  const hasCenter =
    isValidLatLng(latValue, lngValue) && Math.abs(latValue) <= 90 && Math.abs(lngValue) <= 180;
  // Never open on empty ocean: fall back to the İzmir beta center until the user
  // locates/picks coordinates (this fallback is shown only — not auto-searched).
  const center = hasCenter ? { lat: latValue, lng: lngValue } : DEFAULT_MAP_CENTER;
  // Place search prefers the area the user is looking at, which panning can move away from the
  // parking search's centre (#811).
  const { visibleCenter, onViewCenterChange } = useVisibleMapCenter(center);

  // "Search this area": offered once the map settles away from the searched centre. Only the
  // answer is state, so settling again on the same side of the threshold does not re-render.
  const areaAnchor = searchCenter ?? center;
  const areaAnchorRef = useRef(areaAnchor);
  areaAnchorRef.current = areaAnchor;
  const settledViewRef = useRef<LatLng | null>(null);
  const [viewMovedAway, setViewMovedAway] = useState(false);
  const areaKey = `${areaAnchor.lat},${areaAnchor.lng},${recenterRequest}`;
  const areaKeyRef = useRef(areaKey);
  areaKeyRef.current = areaKey;
  const [seenAreaKey, setSeenAreaKey] = useState(areaKey);
  if (seenAreaKey !== areaKey) {
    // The page is moving the map to a new search centre: nothing to offer until it settles again.
    setSeenAreaKey(areaKey);
    setViewMovedAway(false);
  }
  // The search centre the map has reached: it settled near it, or the user moved the map, since
  // the centre was set, or it stood there already (coordinates typed into the search options, which
  // the map follows before they are searched). Until then a settle the page caused is the map on its
  // way there, such as the fallback centre where it starts before a location fix (WMAP-26), not a
  // move away from it.
  const reachedAreaKeyRef = useRef<string | null>(null);
  const lastSettleRef = useRef<{ center: LatLng; threshold: number } | null>(null);
  const handleViewCenterChange = useCallback(
    (next: LatLng, viewWidthMeters: number, byUser: boolean) => {
      onViewCenterChange(next);
      settledViewRef.current = next;
      if (byUser) mapMovedSinceDefaultSearchRef.current = true;
      const threshold = Math.max(
        SEARCH_AREA_MIN_DISTANCE_METERS,
        SEARCH_AREA_VIEW_WIDTH_SHARE * viewWidthMeters,
      );
      const anchor = areaAnchorRef.current;
      const away = haversineMeters(next, anchor) > threshold;
      // The view before this one, near the centre by the stricter of the two views' measures: the
      // map stood at the centre, and this settle is a move from there.
      const before = lastSettleRef.current;
      lastSettleRef.current = { center: next, threshold };
      const stoodThere =
        before !== null &&
        haversineMeters(before.center, anchor) <= Math.min(before.threshold, threshold);
      if (byUser || !away || stoodThere) reachedAreaKeyRef.current = areaKeyRef.current;
      else if (reachedAreaKeyRef.current !== areaKeyRef.current) return;
      setViewMovedAway(away);
    },
    [onViewCenterChange],
  );

  const applyCoords = useCallback((lat: number, lng: number) => {
    setValue('lat', Number(lat.toFixed(6)), { shouldValidate: true });
    setValue('lng', Number(lng.toFixed(6)), { shouldValidate: true });
  }, [setValue]);

  /**
   * Radius and limit from the form, for a search that does not submit it (a chosen place, a
   * picked point, "search this area", the device position). `null` while one of them cannot be
   * read: such a search then waits and the form opens on the field's message, instead of
   * searching with the default radius.
   */
  const currentOptionalSearchFields = useCallback(() => {
    const values = getValues();
    const optional = OPTIONAL_SEARCH_FIELDS.safeParse({ radius: values.radius, limit: values.limit });
    if (optional.success) return { radius: optional.data.radius, limit: optional.data.limit };
    setAdvancedOpen(true);
    void trigger(['radius', 'limit']);
    return null;
  }, [getValues, trigger]);

  /** From a place without car park data to a city that has it. */
  const showCoveredCity = () => {
    const optional = currentOptionalSearchFields();
    if (!optional) return;
    applyCoords(DEFAULT_MAP_CENTER.lat, DEFAULT_MAP_CENTER.lng);
    setMapZoom(DEFAULT_MAP_ZOOM);
    setRecenterRequest((request) => request + 1);
    setCenterSource({ kind: 'default' });
    runSearch({ ...DEFAULT_MAP_CENTER, ...optional });
  };

  /**
   * A place chosen in the search field, or a favourite car park or a recommended place that the current
   * results do not hold (WMAP-18). The map moves there and searches around it. A car park or a spot is
   * selected at once: a selection waits for the answers of the current search, so it stays once that
   * search returns it. False when the search cannot run (an unreadable radius, which the form then shows).
   */
  const searchAroundPlace = useCallback(
    (place: { latitude: number; longitude: number; label: string }) => {
      const optional = currentOptionalSearchFields();
      if (!optional) return false;
      applyCoords(place.latitude, place.longitude);
      setMapZoom(LOCATED_ZOOM);
      setRecenterRequest((request) => request + 1);
      setCenterSource({ kind: 'place', label: place.label });
      runSearch({ lat: place.latitude, lng: place.longitude, ...optional });
      return true;
    },
    [applyCoords, currentOptionalSearchFields, runSearch],
  );

  /** A car park that was found by its name opens, too. */
  const selectPlace = (result: GeocodeResult, byKey: boolean) => {
    const { facilityId, lat, lng } = result;
    const searched = searchAroundPlace({ latitude: lat, longitude: lng, label: result.primary || result.secondary });
    if (!searched || !facilityId || !municipalDiscoveryEnabled) return;
    if (!municipalLayerVisible) handleMunicipalLayerVisibleChange(true);
    setNamedFacilityId(facilityId);
    selectMunicipalFacility(facilityId, 'list');
    // The card is what was asked for, and on a phone the keyboard of the field would cover it. After a press on the
    // suggestion the field is not the way back either: that keyboard would open again.
    moveFocusToPreview(byKey ? (document.activeElement as HTMLElement | null) : null, true);
  };

  const handleQuickFavouriteParking = useCallback(
    (facilityId: string) => {
      if (!visibleMunicipalFacilities.some((facility) => facility.id === facilityId)) {
        // The picker offers a car park once its details have loaded: they say where it is.
        const facility = queryClient.getQueryData<MunicipalFacility>(parkingKeys.municipalFacility(facilityId));
        if (facility) {
          const label = carParkName(facility, t);
          if (!searchAroundPlace({ latitude: facility.latitude, longitude: facility.longitude, label })) return;
          if (!municipalLayerVisible) handleMunicipalLayerVisibleChange(true);
        }
      }
      setNamedFacilityId(facilityId);
      selectMunicipalFacility(facilityId, 'list');
      // The pressed row goes with its list. The button that opened the list has the focus again: that is the way back.
      moveFocusToPreview(document.activeElement as HTMLElement | null);
    },
    [
      handleMunicipalLayerVisibleChange,
      moveFocusToPreview,
      municipalLayerVisible,
      queryClient,
      searchAroundPlace,
      selectMunicipalFacility,
      t,
      visibleMunicipalFacilities,
    ],
  );

  const handleAssistantSelectCandidate = useCallback(
    (candidate: ParkingCandidate) => {
      assistant?.selectCandidate(candidate);
      const municipal = candidate.channel === 'MUNICIPAL_FACILITY';
      const inResults = municipal
        ? visibleMunicipalFacilities.some((facility) => facility.id === candidate.refId)
        : spotsWithDistance.some((spot) => spot.id === candidate.refId);
      if (!inResults) {
        const place = { latitude: candidate.latitude, longitude: candidate.longitude, label: candidate.title };
        if (!searchAroundPlace(place)) return;
        if (municipal && !municipalLayerVisible) handleMunicipalLayerVisibleChange(true);
        if (!municipal && !communityLayerVisible) handleCommunityLayerVisibleChange(true);
      }
      if (municipal) {
        setNamedFacilityId(candidate.refId);
        selectMunicipalFacility(candidate.refId, 'list');
      } else {
        selectSpot(candidate.refId, 'list');
      }
    },
    [
      assistant,
      communityLayerVisible,
      handleCommunityLayerVisibleChange,
      handleMunicipalLayerVisibleChange,
      municipalLayerVisible,
      searchAroundPlace,
      selectMunicipalFacility,
      selectSpot,
      spotsWithDistance,
      visibleMunicipalFacilities,
    ],
  );

  // When a destination is confirmed (or restored from URL), center discovery nearby.
  const lastAssistantDestKeyRef = useRef<string | null>(null);
  useEffect(() => {
    if (!destination) {
      lastAssistantDestKeyRef.current = null;
      return;
    }
    const key = `${destination.latitude},${destination.longitude},${destination.label}`;
    if (lastAssistantDestKeyRef.current === key) return;
    lastAssistantDestKeyRef.current = key;
    applyCoords(destination.latitude, destination.longitude);
    setMapZoom(LOCATED_ZOOM);
    setCenterSource({ kind: 'destination', label: destination.label });
    runSearch({
      lat: destination.latitude,
      lng: destination.longitude,
      radius: ASSISTANT_RECOMMEND_RADIUS_METERS,
    });
    if (!isDesktop) setSheetState('half');
  }, [applyCoords, destination, isDesktop, runSearch]);

  /**
   * A click on the map background moves the search to that point. It searches quietly: the
   * sheet and an open coordinate form stay as they are, since the user is working on the map.
   */
  const handlePickCenter = (lat: number, lng: number) => {
    const optional = currentOptionalSearchFields();
    if (!optional) return;
    const point = { lat: Number(lat.toFixed(6)), lng: Number(lng.toFixed(6)) };
    applyCoords(point.lat, point.lng);
    setCenterSource({ kind: 'point' });
    runSearch({ ...point, ...optional }, { reveal: false });
  };

  const searchThisArea = () => {
    const view = settledViewRef.current;
    if (view) handlePickCenter(view.lat, view.lng);
  };

  /**
   * No position. While nothing has been searched yet, search around the default centre (as
   * Explore does for signed-out visitors) and say so; a search already made stays as it is.
   */
  const searchWithoutPosition = useCallback(
    (reason: keyof typeof GEO_DEFAULT_CENTER_KEYS, { initial }: { initial: boolean }) => {
      // `pending`: the first position is late. The request still runs, and its answer decides later.
      const pending = reason === 'pending';
      if (!pending) setGeoStatus('error');
      if (defaultCenterSearchRef.current) {
        // The map shows the default centre already: only the reason changes.
        setGeoError(t(GEO_DEFAULT_CENTER_KEYS[reason]));
        return;
      }
      const optional = searchCommittedRef.current ? null : currentOptionalSearchFields();
      if (!optional) {
        if (pending) return;
        setGeoError(t(GEO_ERROR_KEYS[reason]));
        dropUnsearchableSelection();
        return;
      }
      setGeoError(t(GEO_DEFAULT_CENTER_KEYS[reason]));
      applyCoords(DEFAULT_MAP_CENTER.lat, DEFAULT_MAP_CENTER.lng);
      setCenterSource({ kind: 'default' });
      // The page's own search on mount stays quiet: the phone sheet stays down over the map, and the
      // notice says why. One the user started (`Use my location`) opens the results as usual.
      runSearch(
        { lat: DEFAULT_MAP_CENTER.lat, lng: DEFAULT_MAP_CENTER.lng, ...optional },
        { reveal: !initial, defaultCenter: true },
      );
    },
    [applyCoords, currentOptionalSearchFields, dropUnsearchableSelection, runSearch, t],
  );

  /**
   * Resolve the browser location, take the map there and search around it. The answer, a failure
   * too, is dropped when the user has searched somewhere in the meantime (a chosen place, a picked
   * point), so a slow fix never overrides that choice. `initial` marks the on-mount attempt.
   */
  const runGeolocation = useCallback(
    ({ initial }: { initial: boolean }) => {
      const geolocation =
        typeof navigator !== 'undefined' ? navigator.geolocation : undefined;
      if (!geolocation) {
        searchWithoutPosition('unavailable', { initial });
        return;
      }
      // The page's own first request is no question of the user's: it gives way to a search made
      // before its answer, and to the saved home.
      const request = { question: initial ? questionRef.current : ++questionRef.current };
      positionRequestRef.current = request;
      const outdated = () =>
        request.question !== questionRef.current ||
        (initial && searchCommittedRef.current && !defaultCenterSearchRef.current);
      setGeoStatus('locating');
      setGeoError(null);
      if (initial) setFirstPositionPending(true);
      geolocation.getCurrentPosition(
        (position) => {
          if (initial) setFirstPositionPending(false);
          setGeoStatus('idle');
          if (outdated()) return;
          // A late position replaces the page's default-centre search, not a search the user made,
          // nor a map the user moved since, nor one with something selected: the new answer may not
          // hold it, and the fallback never clears a selection (B2 of #1012).
          const replaceable =
            defaultCenterSearchRef.current &&
            !mapMovedSinceDefaultSearchRef.current &&
            !selectionSetRef.current;
          if (initial && searchCommittedRef.current && !replaceable) return;
          const optional = currentOptionalSearchFields();
          if (!optional) return;
          const lat = Number(position.coords.latitude.toFixed(6));
          const lng = Number(position.coords.longitude.toFixed(6));
          const approximate = position.coords.accuracy > APPROXIMATE_POSITION_METERS;
          setValue('lat', lat, { shouldValidate: true });
          setValue('lng', lng, { shouldValidate: true });
          setMapZoom(approximate ? DEFAULT_MAP_ZOOM : LOCATED_ZOOM);
          setRecenterRequest((request) => request + 1);
          setCenterSource({ kind: 'location' });
          // A selection restored from the URL keeps the phone sheet down for its preview, a running
          // record for its card, and a late position that replaces the quiet default-centre search stays
          // quiet too.
          const quiet = restoredSelection || searchCommittedRef.current || recordRef.current.runs;
          runSearch({ lat, lng, ...optional }, { reveal: !(initial && quiet), counted: true });
          sheetAwaitsRecordRef.current = initial && !recordRef.current.known;
          if (approximate) {
            setGeoStatus('error');
            setGeoError(t('geoApproximate'));
          }
        },
        (error) => {
          if (initial) setFirstPositionPending(false);
          if (outdated()) {
            setGeoStatus('idle');
            return;
          }
          // A fix slower than the timeout ends here too, with TIMEOUT.
          searchWithoutPosition(error.code === error.PERMISSION_DENIED ? 'denied' : 'failed', {
            initial,
          });
        },
        // On the way back to the map the position of a moment ago does; who presses the button asks anew.
        { enableHighAccuracy: false, timeout: 10_000, maximumAge: initial ? 30_000 : 0 },
      );
    },
    [currentOptionalSearchFields, restoredSelection, runSearch, searchWithoutPosition, setValue, t],
  );

  // One bounded wait for the first position (E2E-WB-36): when it ends with no answer, the map searches
  // around the default centre quietly and says so. One timer per wait, cleared by the answer or on
  // unmount; it does not repeat.
  // Not while the URL names a selection or something is selected: the default centre would not hold
  // it, and the fallback never clears a selection. The page then waits for the answer, as before
  // (B2 of #1012).
  const firstPositionWaitEndedRef = useRef<() => void>(() => undefined);
  useLayoutEffect(() => {
    firstPositionWaitEndedRef.current = () => {
      if (awaitedSelectionRef.current !== null || selectionSetRef.current) return;
      searchWithoutPosition('pending', { initial: true });
    };
  });
  useEffect(() => {
    if (!firstPositionPending) return;
    const timer = setTimeout(() => firstPositionWaitEndedRef.current(), FIRST_POSITION_WAIT_MS);
    return () => clearTimeout(timer);
  }, [firstPositionPending]);

  // Attempt geolocation exactly once per mount so the map opens on a useful view. Not when the
  // URL names the place to search, or the user has searched already: that needs no device position,
  // and no permission prompt. Smart Return starts at the saved home instead, if that can be read.
  const autoLocatedRef = useRef(false);
  useEffect(() => {
    if (smartReturnMode && !smartReturnFailed) return;
    if (autoLocatedRef.current) return;
    autoLocatedRef.current = true;
    if (searchCommittedRef.current) return;
    runGeolocation({ initial: true });
  }, [runGeolocation, smartReturnFailed, smartReturnMode]);

  // Only a new home area moves the map: a refetch that changes the rest, such as today's state after
  // user-service rolls it over at midnight (#717), must not pull a moved map back home. The effect also
  // re-runs when `runSearch` changes with the breakpoint, so it remembers the pair it last applied
  // and moves only for a different one (#738). Leaving the mode forgets it.
  const appliedSmartReturnHomeRef = useRef<string | null>(null);
  // The home is a question too, asked when the mode starts: the search the URL named, and one the
  // user makes before the home is known, stay (E2E-WB-41). Null while the mode is off.
  const homeQuestionRef = useRef<number | null>(initialSearch.center ? QUESTION_OUTDATED : null);
  const askForHome = useCallback(() => {
    const before = questionRef.current;
    homeQuestionRef.current = ++questionRef.current;
    // A position that is still on its way stands in until the home is there, or if it cannot be read.
    if (positionRequestRef.current?.question === before) positionRequestRef.current.question = questionRef.current;
  }, []);
  useEffect(() => {
    if (!smartReturnMode) {
      appliedSmartReturnHomeRef.current = null;
      homeQuestionRef.current = null;
      return;
    }
    if (homeQuestionRef.current === null) askForHome();
    if (smartReturnHomeLatitude === null || smartReturnHomeLongitude === null) {
      appliedSmartReturnHomeRef.current = null;
      return;
    }
    // One search around the home with the right distance, not one without it first, unless it is late.
    if (awaitsSmartReturnDistance) return;
    const home = `${smartReturnHomeLatitude},${smartReturnHomeLongitude}`;
    if (appliedSmartReturnHomeRef.current === home) return;
    const firstHome = appliedSmartReturnHomeRef.current === null;
    appliedSmartReturnHomeRef.current = home;
    if (firstHome) {
      if (homeQuestionRef.current !== questionRef.current) return;
      // The home was asked for after that position.
      if (positionRequestRef.current) positionRequestRef.current.question = QUESTION_OUTDATED;
    }
    const optional = currentOptionalSearchFields();
    if (!optional) return;
    applyCoords(smartReturnHomeLatitude, smartReturnHomeLongitude);
    setMapZoom(LOCATED_ZOOM);
    setCenterSource({ kind: 'home' });
    runSearch({ lat: smartReturnHomeLatitude, lng: smartReturnHomeLongitude, ...optional }, { counted: true });
  }, [
    applyCoords,
    askForHome,
    currentOptionalSearchFields,
    runSearch,
    awaitsSmartReturnDistance,
    smartReturnMode,
    smartReturnHomeLatitude,
    smartReturnHomeLongitude,
  ]);

  /** Asks for the home again: it counts as asked for now, after a "Use my location" for example. */
  const retrySmartReturn = () => {
    askForHome();
    void smartReturnQuery.refetch();
  };
  // Its answer takes the focused button away. The notice that follows, about the home or about how to
  // set it up, takes the focus, unless the user has gone on to something else.
  const smartReturnNoticeRef = useRef<HTMLDivElement>(null);
  const smartReturnFocusDueRef = useRef(false);
  const attachSmartReturnFailure = useCallback(
    (notice: HTMLDivElement) => () => {
      smartReturnFocusDueRef.current = notice.contains(document.activeElement);
    },
    [],
  );
  useEffect(() => {
    if (!smartReturnFocusDueRef.current || !smartReturnNoticeRef.current) return;
    smartReturnFocusDueRef.current = false;
    if (focusIsLost()) smartReturnNoticeRef.current.focus({ preventScroll: true });
  });

  const locating = geoStatus === 'locating';
  // Its buttons are `aria-disabled` meanwhile, not `disabled`: the pressed one would drop the keyboard to the page.
  const locate = () => {
    if (!locating) runGeolocation({ initial: false });
  };

  const mapCommunitySpots = communityLayerVisible ? visibleSpots : [];
  // The selected car park has its marker also where the list leaves it out, and is alone at its place: a record
  // of İZUM's there is the same car park.
  const municipalMarkers = useMemo(() => {
    const selected = selectedMunicipalFacility;
    if (!selected || visibleMunicipalFacilities.includes(selected)) return visibleMunicipalFacilities;
    const others = visibleMunicipalFacilities.filter(
      ({ latitude, longitude }) => latitude !== selected.latitude || longitude !== selected.longitude,
    );
    return [...others, selected];
  }, [selectedMunicipalFacility, visibleMunicipalFacilities]);
  const mapMunicipalFacilities = municipalDiscoveryEnabled && municipalLayerVisible ? municipalMarkers : [];
  const bothLayersHidden =
    municipalDiscoveryEnabled && !communityLayerVisible && !municipalLayerVisible;

  const communityLoadFailed = search.isError && search.data === undefined;
  const municipalLoadFailed = municipalSearch.isError && municipalSearch.data === undefined;
  // A failed background refetch keeps the cached results (#669). The desktop sidebar says so in
  // each list; on phones one notice sits above the sheet, where collapsing the sheet cannot hide it.
  const communityRefreshFailed =
    communityLayerVisible && search.isError && search.data !== undefined;
  const municipalRefreshFailed =
    municipalDiscoveryEnabled &&
    municipalLayerVisible &&
    municipalSearch.isError &&
    municipalSearch.data !== undefined;
  const retryFailedRefreshes = () => {
    if (communityRefreshFailed) void search.refetch();
    if (municipalRefreshFailed) void municipalSearch.refetch();
  };
  const communityPending = awaitsFirstRows(search, spotsWithDistance.length);
  const municipalPending = awaitsFirstRows(municipalSearch, municipalFacilities.length);
  const discoveryChrome = useMemo(
    () =>
      resolveMapDiscoveryChrome({
        municipalDiscoveryEnabled,
        communityLayerVisible,
        municipalLayerVisible,
        hasSearchParams: params !== null,
        communityPending,
        // A failed refetch keeps the cached results on screen (#669); the summary describes
        // them, and the result lists say the refresh failed.
        communityError: communityLoadFailed,
        communityVisibleCount: visibleSpots.length,
        communityTotalCount: spotsWithDistance.length,
        municipalPending,
        municipalError: municipalLoadFailed,
        municipalVisibleCount: visibleMunicipalFacilities.length,
        municipalTotalCount: municipalFacilities.length,
      }),
    [
      municipalDiscoveryEnabled,
      communityLayerVisible,
      municipalLayerVisible,
      params,
      communityPending,
      communityLoadFailed,
      visibleSpots.length,
      spotsWithDistance.length,
      municipalPending,
      municipalLoadFailed,
      visibleMunicipalFacilities.length,
      municipalFacilities.length,
    ],
  );

  const summaryText = useMemo(
    () => formatDiscoveryChromeSummary(t, discoveryChrome),
    [t, discoveryChrome],
  );
  const selectedMapAnnouncement = useMemo(() => {
    if (selectionOrigin === 'map' && selectedMunicipalFacility) {
      return carParkSelectedText(selectedMunicipalFacility, t);
    }
    if (selectionOrigin === 'map' && selectedSpot) {
      const address =
        selectedSpot.addressText?.trim() ||
        `${selectedSpot.latitude.toFixed(5)}, ${selectedSpot.longitude.toFixed(5)}`;
      return t('mapSelection.community', { address });
    }
    if (selectionOrigin === 'map' && parkedCarSelected) {
      return t('mapSelection.parkedCar');
    }
    return null;
  }, [parkedCarSelected, selectedMunicipalFacility, selectedSpot, selectionOrigin, t]);

  // The drivers' own spots come first, so they show without scrolling. Where a search found none, the
  // municipal list does. Decided once per search, with its first answer: a refresh must not swap the
  // lists under the reader.
  const [listOrder, setListOrder] = useState<{ search: NearbySearchParams | null; communityFirst: boolean }>({
    search: null,
    communityFirst: true,
  });
  if (spotAnswerSettled && listOrder.search !== spotSearchParams) {
    setListOrder({ search: spotSearchParams, communityFirst: spotsWithDistance.length > 0 });
  }
  const { communityFirst } = listOrder;
  // Until the first answer is there, which list leads is open: the municipal one waits for it, or it
  // would jump. A slow answer holds it back for a moment only, and a request that failed not at all,
  // nor do the ones that follow it.
  const orderOpen =
    communityLayerVisible &&
    params !== null &&
    search.isLoading &&
    search.failureCount === 0 &&
    search.errorUpdateCount === 0;
  const [waitedFor, setWaitedFor] = useState<NearbySearchParams | null>(null);
  useEffect(() => {
    if (!orderOpen) return;
    const timer = window.setTimeout(() => setWaitedFor(params), LIST_ORDER_WAIT_MS);
    return () => window.clearTimeout(timer);
  }, [orderOpen, params]);
  const municipalResults =
    municipalDiscoveryEnabled && municipalLayerVisible && (!orderOpen || waitedFor === params) ? (
      <MunicipalFacilityResults
        key="municipal"
        search={municipalSearch}
        params={municipalParams}
        radiusMeters={municipalRadiusMeters}
        onRadiusMetersChange={handleMunicipalRadiusMetersChange}
        onShowCoveredCity={showCoveredCity}
        facilities={visibleMunicipalFacilities}
        totalCount={municipalFacilities.length}
        resultsCapped={municipalFacilityResultsCapped}
        roadsideCappedAt={roadsideResultsCapped ? roadsideParams?.limit : undefined}
        roadsideRadiusMeters={roadsideRadiusLimited ? ROADSIDE_MAX_RADIUS_METERS : undefined}
        filters={municipalFilters}
        onFiltersChange={setMunicipalFilters}
        availableSourceLabels={municipalSourceLabels}
        availableFacilityTypes={municipalFacilityTypes}
        selectedId={selectedMunicipalId}
        onSelect={(id) => {
          handleSelectMunicipalWithAssistant(id, 'list');
          moveFocusToPreview();
          showResultOnMap(visibleMunicipalFacilities.find((facility) => facility.id === id));
        }}
        selectionFromMap={selectionOrigin === 'map'}
        freshnessClock={municipalFreshnessClock}
        showRefreshFailedNotice={isDesktop}
        announceCount={isDesktop}
      />
    ) : null;
  const communityResults = communityLayerVisible ? (
    <DiscoveryResults
      key="community"
      search={search}
      params={params}
      spots={visibleSpots}
      totalCount={spotsWithDistance.length}
      filters={filters}
      onFiltersChange={setFilters}
      availableStatuses={statuses}
      sort={effectiveSort}
      onSortChange={setSort}
      sortOptions={sortOptions}
      selectedId={selectedId}
      onSelect={(id) => {
        handleSelectSpotWithAssistant(id, 'list');
        moveFocusToPreview();
        showResultOnMap(visibleSpots.find((spot) => spot.id === id));
      }}
      selectionFromMap={selectionOrigin === 'map'}
      userVehicleType={vehicleQuery.data?.vehicleType ?? null}
      // Its words point to the municipal list above: only where that list comes first.
      siblingInventoryHasResults={discoveryChrome.communityEmptySubordinate && !communityFirst}
      nowMs={nowMs}
      showRefreshFailedNotice={isDesktop}
      announceCount={isDesktop}
      onSearchWider={
        params && (params.radius ?? SERVER_DEFAULT_RADIUS_METERS) < WIDER_SEARCH_METERS
          ? () => {
              setValue('radius', WIDER_SEARCH_METERS);
              runSearch({ ...params, radius: WIDER_SEARCH_METERS });
            }
          : undefined
      }
    />
  ) : null;

  const discovery = (
    // `contents`: the lists stay rows of the panel around them. The small chips and selects in them are
    // at least 24 px high, for touch (WCAG 2.5.8).
    <div className="contents [&_button]:min-h-6 [&_select]:min-h-6">
      {assistant && destination ? (
        <div className="mb-md">
          <assistant.RecommendationsPanel
            destination={destination}
            recommendations={assistant.recommendations}
            selectedCandidateId={assistant.candidateId}
            onSelectCandidate={handleAssistantSelectCandidate}
            onClearDestination={() => {
              assistant.clearDestination();
              selectSpot(null);
              selectMunicipalFacility(null);
            }}
            onChangeDestination={() => {
              assistant.openSearch();
            }}
            parkHereEnabled={isAuthenticated && !activeSession}
          />
        </div>
      ) : null}

      {municipalDiscoveryEnabled ? (
        <div className="mb-md">
          <MapLayerVisibilityControls
            communityVisible={communityLayerVisible}
            municipalVisible={municipalLayerVisible}
            onCommunityVisibleChange={handleCommunityLayerVisibleChange}
            onMunicipalVisibleChange={handleMunicipalLayerVisibleChange}
          />
        </div>
      ) : null}

      {bothLayersHidden ? (
        <div
          role="status"
          data-testid="map-layers-both-hidden"
          className="mb-md rounded-3xl bg-surface-container px-md py-md"
        >
          <EmptyState
            icon="layers"
            title={t('layers.bothHiddenTitle')}
            description={t('layers.bothHiddenDescription')}
          />
        </div>
      ) : null}

      {communityFirst
        ? [
            communityResults,
            // The municipal section draws a line below itself only.
            communityResults && municipalResults ? (
              <hr key="divider" className="m-0 w-full border-outline-variant/30" />
            ) : null,
            municipalResults,
          ]
        : [municipalResults, communityResults]}
    </div>
  );
  const searchAreaControl =
    viewMovedAway && !destination && !mapUnavailable ? (
      <button
        type="button"
        data-testid="map-search-this-area"
        onClick={searchThisArea}
        className="pointer-events-auto inline-flex h-11 shrink-0 items-center gap-xs self-center rounded-full bg-surface-container-lowest px-md text-label-md font-semibold text-on-surface shadow-lg transition-colors hover:bg-surface-container focus:outline-none focus-visible:ring-2 focus-visible:ring-primary focus-visible:ring-offset-2 motion-safe:active:scale-95"
      >
        <Icon name="travel_explore" className="text-[1.125rem] leading-none text-primary" />
        {t('searchThisArea')}
      </button>
    ) : null;
  // Busy only while a search the user started loads: the background poll must not take the
  // form away from someone typing in it.
  const searchLoading = search.isFetching && (search.isPending || search.isPlaceholderData);
  // An empty coordinate is missing; anything else zod could not read as a number gets the format hint.
  const coordinateError = (field: 'lat' | 'lng', label: string, limit: number) => {
    const empty = String(getValues(field) ?? '').trim() === '';
    return fieldErrorMessage(t, errors[field], {
      label,
      kind: 'number',
      min: -limit,
      max: limit,
      issues: { invalid_type: empty ? 'advancedErrors.required' : 'advancedErrors.coordinate' },
    });
  };
  // A Turkish keyboard types a decimal comma: one comma between digits is read as the point.
  // Anything else ("0,5,1", "1a") reaches the schema unchanged and is refused there.
  const decimalComma = {
    setValueAs: (value: unknown) =>
      typeof value === 'string' ? value.replace(/^(\s*-?\d+),(\d+\s*)$/, '$1.$2') : value,
  };
  // In the radius, a comma or a point before exactly three digits ("1,000", "50.000") may be a
  // thousands separator: it is refused with its own sentence rather than read as 1 or 50 metres.
  const radiusInput = {
    setValueAs: (value: unknown) =>
      typeof value === 'string' && THOUSANDS_GROUP.test(value)
        ? AMBIGUOUS_RADIUS
        : decimalComma.setValueAs(value),
  };
  const advancedForm = (
    <form onSubmit={onSubmit}>
      <fieldset className="m-0 flex min-w-0 flex-col gap-sm border-0 p-0">
        <div className="grid grid-cols-2 gap-sm tight:grid-cols-1">
          <Input
            label={t('latitude')}
            inputMode="decimal"
            error={coordinateError('lat', t('latitude'), 90)}
            {...register('lat', decimalComma)}
          />
          <Input
            label={t('longitude')}
            inputMode="decimal"
            error={coordinateError('lng', t('longitude'), 180)}
            {...register('lng', decimalComma)}
          />
        </div>
        <div className="grid grid-cols-2 gap-sm tight:grid-cols-1">
          <Input
            label={t('radius')}
            // The schema and parking-service take any number above 0 up to the maximum, 0.5 too.
            inputMode="decimal"
            // What parking-service takes for an empty field.
            placeholder="1000"
            error={fieldErrorMessage(t, errors.radius, {
              label: t('radius'),
              kind: 'number',
              max: NEARBY_RADIUS_MAX_METERS,
              issues: {
                invalid_type:
                  // The field holds the marker string, whatever its declared number type says.
                  String(getValues('radius')) === AMBIGUOUS_RADIUS
                    ? 'advancedErrors.radiusSeparators'
                    : 'advancedErrors.number',
                too_small: 'advancedErrors.radiusRange',
                too_big: 'advancedErrors.radiusRange',
              },
            })}
            {...register('radius', radiusInput)}
          />
          <Input
            label={t('limit')}
            inputMode="numeric"
            placeholder="10"
            error={fieldErrorMessage(t, errors.limit, {
              label: t('limit'),
              kind: 'number',
              min: 1,
              max: NEARBY_LIMIT_MAX,
            })}
            {...register('limit')}
          />
        </div>
        <Button type="submit" busy={searchLoading} className="w-full">
          <Icon name="travel_explore" className="text-[1rem] leading-none" />
          {searchLoading ? t('searching') : t('searchNearby')}
        </Button>
      </fieldset>
    </form>
  );

  return (
    // `clip`, where the browser has it: a hidden overflow can still be scrolled by script or by
    // focus, which moved the search bar and the map out of the viewport for good.
    <div
      ref={pageRef}
      onClickCapture={rememberKeyboardPress}
      className="fixed inset-x-0 bottom-[var(--parkio-mobile-nav-offset)] top-0 z-0 overflow-hidden bg-background supports-[overflow:clip]:overflow-clip md:bottom-0 md:top-[var(--parkio-desktop-nav-height)]"
    >
      {/* The page's heading: visible in the desktop search panel, for screen readers only on phones. */}
      {isDesktop ? null : <h1 className="sr-only">{t('title')}</h1>}
      {/* Floating search overlay */}
      {isDesktop ? (
        <div className="pointer-events-none absolute inset-x-0 top-md z-[1100] flex justify-start px-md pl-lg">
          <div
            ref={setSearchPanel}
            className="pointer-events-auto w-full max-w-[min(28rem,calc(100vw-1rem))] shrink-0 animate-fade-in-up glass-panel rounded-2xl p-md shadow-deep"
          >
            <h1 className="m-0 text-title-lg text-on-surface">{t('title')}</h1>
            <p className="m-0 mt-xs text-label-sm text-on-surface-variant">{t('subtitle')}</p>

            {centerLabel ? (
              <p className="mt-sm flex items-center gap-xs text-label-sm font-medium text-on-surface">
                <Icon name="location_on" className="text-[1rem] leading-none text-primary" />
                {centerLine('searchingNear')}
              </p>
            ) : null}

            {showSmartReturnReadyBanner ? (
              <div
                ref={smartReturnNoticeRef}
                tabIndex={-1}
                className="m-0 mt-sm flex items-center gap-xs rounded-2xl bg-primary/10 px-md py-sm text-label-sm font-medium text-primary focus:outline-none focus-visible:ring-2 focus-visible:ring-primary"
              >
                <Icon name="home_pin" className="text-[1rem] leading-none" />
                <span className="flex-1">{t('smartReturnReady')}</span>
                <button
                  type="button"
                  aria-label={t('dismissSmartReturn')}
                  onClick={() => setSmartReturnBannerOpen(false)}
                  className="flex h-11 w-11 shrink-0 items-center justify-center rounded-full text-primary hover:bg-primary/10 focus:outline-none focus-visible:ring-2 focus-visible:ring-primary"
                >
                  <Icon name="close" className="text-[1rem] leading-none" />
                </button>
              </div>
            ) : null}

            {showSmartReturnSetupNotice ? (
              <div
                ref={smartReturnNoticeRef}
                tabIndex={-1}
                className="m-0 mt-sm flex flex-col gap-xs rounded-2xl bg-surface-container px-md py-sm text-label-sm text-on-surface focus:outline-none focus-visible:ring-2 focus-visible:ring-primary"
              >
                <span>{t('smartReturnSetup')}</span>
                <Link to="/profile?section=smart-return" className="font-semibold text-primary hover:underline">
                  {t('smartReturnOpen')}
                </Link>
              </div>
            ) : null}

            {showSmartReturnFailedNotice ? (
              <div ref={attachSmartReturnFailure} className="contents">
                <RefreshFailedNotice
                  testId="map-smart-return-failed"
                  className="mt-sm"
                  message={t('smartReturnFailed')}
                  retryLabel={t('discovery.refreshRetry')}
                  onRetry={retrySmartReturn}
                />
              </div>
            ) : null}

            {geoStatus !== 'idle' && geoError ? (
              <div className="mt-sm">
                <ErrorMessage message={geoError} />
              </div>
            ) : null}

            {mapUnavailable ? (
              <div
                role="alert"
                data-testid="map-page-map-unavailable"
                className="mt-sm rounded-2xl bg-surface-container px-md py-sm"
              >
                <p id={mapUnavailableTitleId} className="m-0 text-label-md font-semibold text-on-surface">
                  {t('mapUnavailableTitle')}
                </p>
                <p className="m-0 mt-0.5 text-label-sm text-on-surface-variant">
                  {t('mapUnavailableBody')}
                </p>
              </div>
            ) : null}

            <div className="mt-md">
              <PlaceSearch onSelect={selectPlace} near={visibleCenter} questionRef={questionRef} />
            </div>

            {assistant ? (
              assistant.searchOpen ? (
                <assistant.DestinationSearchPanel
                  open
                  onClose={assistant.closeSearch}
                  onSelect={assistant.confirmDestination}
                />
              ) : !destination ? (
                <>
                  <assistant.AssistantEntryControl
                    onOpen={() => {
                      trackAssistantOpened();
                      assistant.openSearch();
                    }}
                  />
                  <assistant.QuickActionsBar
                    enabled
                    authenticated={isAuthenticated}
                    visible
                    onSelectDestination={assistant.selectAssistantDestination}
                    onParkedCar={handleQuickParkedCar}
                    onSelectFavouriteParking={handleQuickFavouriteParking}
                  />
                </>
              ) : null
            ) : null}

            <button
              type="button"
              onClick={locate}
              aria-disabled={locating}
              aria-busy={locating}
              className="mt-sm inline-flex items-center gap-xs rounded-full bg-surface-container px-md py-xs text-label-sm font-medium text-on-surface transition-colors hover:bg-surface-container-high aria-disabled:opacity-60"
            >
              <Icon name="my_location" className="text-[1rem] leading-none" />
              {geoStatus === 'locating' ? t('locating') : t('useMyLocation')}
            </button>

            {/* It comes and goes with the tiles, so it stands below the search and moves none of it. */}
            <div ref={setTileNoticeTarget} className="mt-sm empty:hidden" />

            <details className="mt-sm border-t border-outline-variant/30 pt-sm">
              <summary className="cursor-pointer list-none text-label-sm font-semibold text-on-surface-variant marker:content-none">
                <span className="inline-flex min-h-6 items-center gap-xs">
                  <Icon name="tune" className="text-[1rem] leading-none" />
                  {t('advanced')}
                </span>
              </summary>
              <div className="mt-sm">{advancedForm}</div>
            </details>
          </div>
          {searchAreaControl ? (
            // Centred over the map, between this panel and the results sidebar.
            <div className="flex min-w-0 flex-1 justify-center self-start pr-[25rem]">
              {searchAreaControl}
            </div>
          ) : null}
        </div>
      ) : (
        <div
          ref={setPhoneTopOverlay}
          data-testid="map-phone-top-overlay"
          className={cn(
            'pointer-events-none absolute left-0 top-sm z-[1100] px-sm',
            sheetBesideMap ? BESIDE_MAP_COLUMN : 'right-0',
          )}
          // The offline banner's room (OfflineBanner): the row starts below it, never under it.
          style={{ paddingTop: offlineRoom }}
        >
          {/* Only the parts take the pointer: beside the "Search this area" pill the map does. No higher
              than the page: on a short screen the search options below scroll. */}
          <div
            className="mx-auto flex max-w-[26.875rem] flex-col gap-xs [&>*]:pointer-events-auto"
            style={overlayMaxHeight}
          >
            {/* Its blur makes the row a stacking context, so the search's answers rise over the line and the
                notices below it only as far as the row itself does (LK-2). */}
            <div className="relative z-10 flex items-center gap-xs rounded-full border border-outline-variant/30 bg-surface/90 p-xs shadow-deep backdrop-blur-xl">
              {assistant && !destination && !assistant.searchOpen ? (
                <assistant.AssistantEntryControl
                  compact
                  onOpen={() => {
                    trackAssistantOpened();
                    assistant.openSearch();
                  }}
                />
              ) : (
                <div className="min-w-0 flex-1">
                  <PlaceSearch
                    compact
                    placeholder={t('searchPlaceholder')}
                    onSelect={selectPlace}
                    near={visibleCenter}
                    questionRef={questionRef}
                  />
                </div>
              )}
              {locateInSearchRow ? (
                <button
                  type="button"
                  aria-label={t('locateAria')}
                  onClick={locate}
                  aria-disabled={locating}
                  aria-busy={locating}
                  className="flex h-touch w-touch shrink-0 items-center justify-center rounded-full bg-surface-container text-primary transition-colors hover:bg-surface-container-high focus:outline-none focus-visible:ring-2 focus-visible:ring-primary aria-disabled:opacity-60"
                >
                  <Icon name={geoStatus === 'locating' ? 'progress_activity' : 'my_location'} className="text-[min(1.25rem,28px)] leading-none" />
                </button>
              ) : null}
              <button
                type="button"
                aria-label={t('searchOptions')}
                aria-expanded={advancedOpen}
                onClick={() => {
                  setAdvancedOpen((open) => !open);
                  if (params) setSheetState('half');
                }}
                className="flex h-touch w-touch shrink-0 items-center justify-center rounded-full bg-surface-container text-on-surface transition-colors hover:bg-surface-container-high focus:outline-none focus-visible:ring-2 focus-visible:ring-primary"
              >
                <Icon name="tune" className="text-[min(1.25rem,28px)] leading-none" />
              </button>
            </div>

            {assistant?.searchOpen ? (
              <div className="rounded-2xl border border-outline-variant/30 bg-surface/95 p-xs shadow-deep backdrop-blur-xl">
                <assistant.DestinationSearchPanel
                  open
                  onClose={assistant.closeSearch}
                  onSelect={assistant.confirmDestination}
                />
              </div>
            ) : null}

            {assistant && !destination && !assistant.searchOpen ? (
              <div className="rounded-2xl border border-outline-variant/30 bg-surface/95 p-sm shadow-deep backdrop-blur-xl">
                <assistant.QuickActionsBar
                  enabled
                  authenticated={isAuthenticated}
                  visible
                  onSelectDestination={assistant.selectAssistantDestination}
                  onParkedCar={handleQuickParkedCar}
                  onSelectFavouriteParking={handleQuickFavouriteParking}
                />
              </div>
            ) : null}

            {centerLabel ? (
              <p className="flex items-center gap-xs rounded-full bg-surface/85 px-md py-xs text-label-sm font-medium text-on-surface shadow-soft backdrop-blur-xl">
                <Icon name="location_on" className="text-[0.875rem] leading-none text-primary" />
                <span className="truncate">{centerLine('near')}</span>
              </p>
            ) : null}

            {/* With the map beside the sheet they lie over the map, not over the sheet. */}
            <div
              className={cn(
                '!pointer-events-none [&>*]:pointer-events-auto',
                sheetBesideMap ? 'absolute left-full top-0 flex w-[calc(100vw-100%)] flex-col gap-xs px-sm' : 'contents',
              )}
              style={sheetBesideMap ? { ...overlayMaxHeight, paddingTop: offlineRoom } : undefined}
            >
              {searchAreaControl}

              {showSmartReturnReadyBanner ? (
                <div
                  ref={smartReturnNoticeRef}
                  tabIndex={-1}
                  className="mx-auto mt-xs flex max-w-[26.875rem] items-center gap-xs rounded-full bg-primary/10 px-md py-xs text-label-sm font-medium text-primary shadow-soft backdrop-blur-xl focus:outline-none focus-visible:ring-2 focus-visible:ring-primary"
                >
                  <Icon name="home_pin" className="text-[0.875rem] leading-none" />
                  <span className="flex-1 truncate">{t('smartReturnReady')}</span>
                  <button
                    type="button"
                    aria-label={t('dismissSmartReturn')}
                    onClick={() => setSmartReturnBannerOpen(false)}
                    className="flex h-11 w-11 shrink-0 items-center justify-center rounded-full text-primary hover:bg-primary/15 focus:outline-none focus-visible:ring-2 focus-visible:ring-primary"
                  >
                    <Icon name="close" className="text-[0.875rem] leading-none" />
                  </button>
                </div>
              ) : null}

              {showSmartReturnSetupNotice ? (
                <div
                  ref={smartReturnNoticeRef}
                  tabIndex={-1}
                  className="mx-auto mt-xs max-w-[26.875rem] rounded-2xl bg-surface/90 px-md py-sm text-label-sm text-on-surface shadow-soft backdrop-blur-xl focus:outline-none focus-visible:ring-2 focus-visible:ring-primary"
                >
                  <p className="m-0">{t('smartReturnSetup')}</p>
                  <Link to="/profile?section=smart-return" className="mt-xs inline-block font-semibold text-primary">
                    {t('smartReturnOpen')}
                  </Link>
                </div>
              ) : null}

              {showSmartReturnFailedNotice ? (
                <div ref={attachSmartReturnFailure} className="contents">
                  <RefreshFailedNotice
                    testId="map-smart-return-failed"
                    className="mx-auto mt-xs w-full max-w-[26.875rem] bg-surface/90 shadow-soft backdrop-blur-xl"
                    message={t('smartReturnFailed')}
                    retryLabel={t('discovery.refreshRetry')}
                    onRetry={retrySmartReturn}
                  />
                </div>
              ) : null}

              {geoStatus !== 'idle' && geoError ? (
                // With enlarged text the sentence alone is higher than the room above the sheet: it scrolls,
                // so the cards and the sheet stay in reach.
                <div className="mx-auto mt-xs max-w-[26.875rem] tight:max-h-[25dvh] tight:overflow-y-auto tight:rounded-xl tight:bg-surface">
                  <ErrorMessage message={geoError} />
                </div>
              ) : null}

              <div ref={setTileNoticeTarget} className="mx-auto mt-xs max-w-[26.875rem] empty:hidden" />

              {mapUnavailable ? (
                <div
                  role="alert"
                  data-testid="map-page-map-unavailable"
                  className="mx-auto mt-xs max-w-[26.875rem] rounded-2xl bg-surface/90 px-md py-sm shadow-soft backdrop-blur-xl"
                >
                  <p id={mapUnavailableTitleId} className="m-0 text-label-md font-semibold text-on-surface">
                    {t('mapUnavailableTitle')}
                  </p>
                  <p className="m-0 mt-0.5 text-label-sm text-on-surface-variant">
                    {t('mapUnavailableBody')}
                  </p>
                </div>
              ) : null}

              {communityRefreshFailed || municipalRefreshFailed ? (
                <div
                  className="mx-auto mt-xs w-full max-w-[26.875rem]"
                  data-testid="map-refresh-failed-overlay"
                >
                  <RefreshFailedNotice
                    testId="map-refresh-failed"
                    className="bg-surface/90 shadow-soft backdrop-blur-xl"
                    message={t(
                      communityRefreshFailed ? 'discovery.refreshFailed' : 'municipal.refreshFailed',
                    )}
                    retryLabel={t('discovery.refreshRetry')}
                    onRetry={retryFailedRefreshes}
                  />
                </div>
              ) : null}

              {advancedOpen ? (
                <div className="mx-auto mt-xs max-w-[26.875rem] animate-fade-in-up overflow-y-auto rounded-2xl glass-panel p-md tight:p-sm shadow-deep">
                  <div className="mb-sm flex items-start justify-between gap-sm">
                    <div className="min-w-0">
                      <h2 className="m-0 break-words text-title-lg text-on-surface">{t('advanced')}</h2>
                      <p className="m-0 mt-xs text-label-sm text-on-surface-variant">
                        {t('subtitle')}
                      </p>
                    </div>
                    <button
                      type="button"
                      aria-label={t('actions.close', { ns: 'common' })}
                      onClick={() => setAdvancedOpen(false)}
                      className="-mr-xs -mt-xs flex h-11 w-11 shrink-0 tight:h-touch tight:w-touch items-center justify-center rounded-full text-on-surface-variant hover:bg-surface-container focus:outline-none focus-visible:ring-2 focus-visible:ring-primary"
                    >
                      <Icon name="close" className="text-[1.125rem] leading-none" />
                    </button>
                  </div>
                  <details open>
                    <summary className="cursor-pointer list-none text-label-sm font-semibold text-on-surface-variant marker:content-none">
                      <span className="inline-flex items-center gap-xs">
                        <Icon name="travel_explore" className="text-[1rem] leading-none" />
                        {t('advanced')}
                      </span>
                    </summary>
                    <div className="mt-sm">{advancedForm}</div>
                  </details>
                  {discoveryChrome.ctaMode === 'open_results' ? (
                    <button
                      type="button"
                      data-testid="map-sheet-show-results"
                      onClick={() => {
                        setSheetState('half');
                        setAdvancedOpen(false);
                      }}
                      className="mt-sm inline-flex w-full items-center justify-center gap-xs rounded-full bg-surface-container px-md py-sm text-label-md font-semibold text-on-surface transition-colors hover:bg-surface-container-high focus:outline-none focus-visible:ring-2 focus-visible:ring-primary"
                    >
                      <Icon name="filter_alt" className="text-[1rem] leading-none" />
                      {formatDiscoveryChromeCtaLabel(t, discoveryChrome)}
                    </button>
                  ) : (
                    <p
                      className="mt-sm flex items-center gap-xs rounded-2xl bg-surface-container px-md py-sm text-label-sm text-on-surface-variant"
                      data-testid="map-sheet-results-hint"
                    >
                      <Icon
                        name={discoveryChrome.ctaMode === 'both_hidden' ? 'layers' : 'search'}
                        className="text-[1rem] leading-none text-primary"
                      />
                      {discoveryChrome.ctaMode === 'both_hidden'
                        ? t('sheet.bothHiddenHint')
                        : discoveryChrome.ctaMode === 'idle'
                          ? t('sheet.searchPlaceHint')
                          : discoveryChrome.ctaMode === 'error'
                            ? t('sheet.summaryError')
                            : municipalDiscoveryEnabled
                              ? t('sheet.noVisibleResultsYet')
                              : t('sheet.noMatchYet')}
                    </p>
                  )}
                </div>
              ) : null}
            </div>
          </div>
        </div>
      )}

      {/* Parking Session + selected-spot preview stack.
          Park Here (no ACTIVE) and Active card (ACTIVE) share this band.
          SelectedSpotPreview is selection-scoped and stacks below them.
          Desktop: bottom-left over the map. Mobile: above the bottom-sheet peek
          while the sheet is collapsed (same rule as SelectedSpotPreview). */}
      {(() => {
        // Show the Active card whenever ACTIVE exists — invalid coords still need leave/cancel.
        const showActiveCard = Boolean(activeSession);
        const showActiveError =
          isAuthenticated && activeSessionQuery.isError && !activeSessionQuery.isPending;
        // Authenticated + settled + no ACTIVE: offer Park Here (never flash while pending).
        const showParkHere =
          isAuthenticated &&
          !activeSessionQuery.isPending &&
          !activeSession &&
          !showActiveError;
        const showSpotPreview = Boolean(selectedSpot);
        const showMunicipalPreview = Boolean(selectedMunicipalFacility);
        // Mobile: yield the bottom band to an expanded discovery sheet (same rule as
        // SelectedSpotPreview). Recenter FAB still focuses the car when controls show.
        const showBottomStack = isDesktop || sheetState === 'collapsed';
        if (
          !showBottomStack ||
          (!showActiveCard &&
            !showActiveError &&
            !showParkHere &&
            !showSpotPreview &&
            !showMunicipalPreview)
        ) {
          return null;
        }

        const stack = (
          <div className={cn('flex flex-col gap-sm', isDesktop && 'w-[22.5rem]')}>
            {showActiveError ? (
              <ActiveParkingSessionErrorCard onRetry={() => void activeSessionQuery.refetch()} />
            ) : null}
            {showActiveCard && activeSession ? (
              <ActiveParkingSessionCard session={activeSession} onFocusCar={focusParkedCar} />
            ) : null}
            {showParkHere ? (
              // A place's card below takes the room: "I parked" keeps one row, so its title and the
              // place's actions both stay in view under a toast or the search panel (WEBX-07, WMAP-27, LK-3).
              // So it does on a short screen, where the cards share a few rows with the map.
              <ParkHereStartControl placeOpen={selectedCardKey !== null} compact={!isDesktop && shortScreen} />
            ) : null}
            {showSpotPreview || showMunicipalPreview ? (
              <div ref={attachPreview}>
                {selectedSpot ? (
                  <SelectedSpotPreview spot={selectedSpot} onClose={() => closePreview()} />
                ) : null}
                {selectedMunicipalFacility ? (
                  <SelectedMunicipalFacilityPreview
                    facility={selectedMunicipalFacility}
                    distanceMeters={selectedMunicipalDistance}
                    onClose={() => closePreview()}
                    parkHere={
                      isAuthenticated &&
                      !activeSession &&
                      hasFacilityPage(selectedMunicipalFacility) ? (
                        <ParkHereAtFacilityButton
                          facilityId={selectedMunicipalFacility.id}
                          latitude={selectedMunicipalFacility.latitude}
                          longitude={selectedMunicipalFacility.longitude}
                          displayLabel={carParkName(selectedMunicipalFacility, t)}
                          className="mt-md"
                          originSurface="municipal_preview"
                        />
                      ) : null
                    }
                    showViewDetails={hasFacilityPage(selectedMunicipalFacility)}
                    freshnessClock={selectedMunicipalClock}
                  />
                ) : null}
              </div>
            ) : null}
          </div>
        );

        return (
          // Below the search panel or the top overlay (and a toast), never under it: a tall card stack
          // scrolls instead.
          <div
            data-testid={isDesktop ? 'map-desktop-card-stack' : 'map-phone-card-stack'}
            className={cn(
              'pointer-events-none absolute z-[1060] flex flex-col justify-end',
              isDesktop ? 'left-0' : cn('left-0', sheetBesideMap ? BESIDE_MAP_COLUMN : 'right-0'),
              cardsCramped && (selectedCardKey === null ? 'focus-within:!bottom-sm' : '!bottom-sm'),
            )}
            style={
              isDesktop
                ? { top: DESKTOP_EDGE + searchPanelHeight + DESKTOP_CARD_GAP, bottom: DESKTOP_EDGE }
                : {
                    top: `calc(${phoneTopEdgeCss(phoneTopEdge, toastShown && !sheetBesideMap && !cardsCramped ? toastRoom : 0, offlineRoom)})`,
                    bottom: sheetPeek + PHONE_CARD_GAP,
                  }
            }
          >
            {/* While a place is selected the stack scrolls from its end (WMAP-27): a reversed column of
                one child, so only where scrolling starts changes, never the order of the cards or of
                the focus. The stack must stay its only child. */}
            <div
              ref={setCardScroller}
              className={cn(
                'shrink-0 overflow-y-auto overflow-x-hidden overscroll-contain',
                // The mouse gets a scrollbar beside the cards, which keep their width. On a phone the cards
                // are 26.875rem wide at most, 8 px from the edges, in a scroller as wide as the page.
                isDesktop ? 'thin-scrollbar pointer-events-auto px-md' : 'px-[max(0.5rem,calc(50%-13.4375rem))]',
                selectedCardKey !== null && 'flex flex-col-reverse',
              )}
              style={{
                paddingBlock: CARD_SHADOW_ROOM,
                marginBlock: -CARD_SHADOW_ROOM,
                maxHeight: `calc(100% + ${2 * CARD_SHADOW_ROOM}px)`,
              }}
            >
              {stack}
            </div>
          </div>
        );
      })()}

      {/* Results — desktop sidebar vs mobile draggable bottom sheet. Exactly one
          mounts (media-query driven) so the discovery panel renders once. */}
      {isDesktop ? (
        <section
          aria-label={t('sheet.searchResultsAria')}
          data-map-results
          className="pointer-events-none absolute bottom-0 right-0 top-0 z-[1050] flex w-[25rem] flex-col"
        >
          <div className="pointer-events-auto flex h-full min-h-0 flex-col glass-panel shadow-sheet-left animate-slide-in-right rounded-l-[2rem]">
            <div className="flex min-h-0 flex-1 flex-col gap-sm overflow-y-auto p-md hide-scrollbar">{discovery}</div>
            <div ref={setAttributionTarget} data-testid="map-attribution" className="shrink-0 px-md pb-sm text-[0.6875rem]" />
          </div>
        </section>
      ) : (
        <BottomSheet
          state={sheetState}
          onStateChange={handleSheetStateChange}
          ariaLabel={t('sheet.searchResultsAria')}
          // The words that stand on the grip come first: a reader who sees them says them to press it.
          handleAriaLabel={`${summaryText}. ${t('sheet.handleAria', { state: t(`sheet.state.${sheetState}`) })}`}
          peekFooter={<div ref={setAttributionTarget} data-testid="map-attribution" className="text-[0.6875rem]" />}
          topInset={sheetTopInset}
          contentBeside={sheetBesideMap}
          onRevealedHeightChange={handleSheetHeightChange}
          className={cn(
            sheetBesideMap ? BESIDE_MAP_COLUMN : 'mx-auto max-w-[40rem]',
            // Over a chosen place's card, which has taken its room, while the keyboard is in it.
            cardsCramped && 'has-[:focus-visible]:z-[1070]',
          )}
          summary={
            <span
              className="block truncate text-label-md font-semibold text-on-surface"
              data-testid="map-sheet-summary"
              aria-live="polite"
              aria-atomic="true"
            >
              {summaryText}
            </span>
          }
        >
          {discovery}
        </BottomSheet>
      )}

      {/* Full-bleed map canvas, under everything else. Last in the page all the same, so the keyboard
          reaches the search field, the cards and the results before the markers, which may be many. */}
      <div className="absolute inset-0 z-0" onFocus={showMapToKeyboard}>
        <Suspense fallback={<MapSearchSkeleton />}>
          <NearbySpotsMap
            center={center}
            zoom={mapZoom}
            recenterRequest={recenterRequest}
            spots={mapUnavailable ? [] : mapCommunitySpots}
            municipalFacilities={mapUnavailable ? [] : mapMunicipalFacilities}
            onPickCenter={handlePickCenter}
            selectedId={communityLayerVisible ? selectedId : null}
            selectedMunicipalId={
              municipalDiscoveryEnabled && municipalLayerVisible ? selectedMunicipalId : null
            }
            onSelectSpot={
              communityLayerVisible
                ? (id) => {
                    handleSelectSpotWithAssistant(id, id === null ? 'system' : 'map');
                    if (id !== null) moveFocusToPreview();
                  }
                : undefined
            }
            onSelectMunicipalFacility={
              municipalDiscoveryEnabled && municipalLayerVisible
                ? (id) => {
                    handleSelectMunicipalWithAssistant(id, id === null ? 'system' : 'map');
                    if (id !== null) moveFocusToPreview();
                  }
                : undefined
            }
            height="100%"
            onLocate={locate}
            locating={geoStatus === 'locating'}
            showFloatingControls={railShown}
            coveredInsets={coveredInsets}
            centerInUncovered={!isDesktop}
            keepInView={selectedPlace}
            parkedCar={parkedCarCoords}
            parkedCarSelected={parkedCarSelected}
            attributionTarget={attributionTarget}
            // The tile notice joins the search panel or the phone's top overlay, which would cover it
            // on the map.
            tileNoticeTarget={tileNoticeTarget}
            municipalFreshnessClock={municipalFreshnessClock}
            selectedMunicipalClock={selectedMunicipalClock}
            onViewCenterChange={handleViewCenterChange}
            onSelectParkedCar={() => {
              setSelectionOrigin('map');
              focusParkedCar();
            }}
            parkedCarFocusRequest={parkedCarFocusRequest}
            resultFocusRequest={resultFocusRequest}
            onFocusParkedCar={() => {
              setSelectionOrigin('control');
              focusParkedCar();
            }}
            ariaLabel={t('mapRegionAria')}
            ariaDescription={
              municipalDiscoveryEnabled ? t('mapRegionHelpMunicipal') : t('mapRegionHelp')
            }
            selectionSummary={selectedMapAnnouncement}
            destinationMarker={
              destination
                ? {
                    latitude: destination.latitude,
                    longitude: destination.longitude,
                    label: destination.label,
                  }
                : null
            }
            recommendedRefIds={
              assistant && destination ? assistant.recommendedRefIds : undefined
            }
            onStyleUnavailable={() => setMapUnavailable(true)}
            onStyleRecovered={() => setMapUnavailable(false)}
            fanOutCommunityMarkers
          />
        </Suspense>
      </div>
    </div>
  );
}
