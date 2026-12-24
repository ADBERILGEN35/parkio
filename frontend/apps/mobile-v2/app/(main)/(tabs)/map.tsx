import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { AppState, Linking, StyleSheet, View, useWindowDimensions } from 'react-native';
import { useFocusEffect, useLocalSearchParams, useNavigation, useRouter } from 'expo-router';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import Animated, { useAnimatedStyle, useSharedValue } from 'react-native-reanimated';
import { useIsMutating, useQuery } from '@tanstack/react-query';
import {
  DEFAULT_MAP_CENTER,
  DEFAULT_MAP_ZOOM,
  LOCATED_ZOOM,
  MUNICIPAL_NEARBY_RESULT_LIMIT,
  haversineMeters,
  withoutExpiredSpots,
  type LatLng,
} from '@parkio/geo';
import type {
  AssistantDestinationOrigin,
  Destination,
  GeocodeResult,
  MunicipalFacility,
  ParkingCandidate,
  PublicSpot,
} from '@parkio/types';
import { PAGE_MAX_WIDTH } from '@/components/layout/pageColumn';
import { useNowTick } from '@/components/spots/FreshnessRing';
import { spotCommunityWarning } from '@/components/spots/statusVisuals';
import { appConfig } from '@/config/env';
import { parkingKeys } from '@/data/keys';
import { myPreferencesQueryOptions } from '@/data/query-options/me';
import { MapSurface, type MapSurfaceHandle } from '@/features/map/MapSurface';
import { MapSearchOverlay } from '@/features/map/MapSearchOverlay';
import {
  DiscoveryErrorCard,
  LocationPermissionCard,
  LocationUnavailableCard,
  MapRefreshFailedCard,
  SpotGoneCard,
  ViewLimitCard,
} from '@/features/map/MapCards';
import { MapListFallback } from '@/features/map/MapListFallback';
import { MapListEntry, MapListToggle, useListButtonRoom } from '@/features/map/MapListToggle';
import { MapListTopEdge } from '@/features/map/MapListTopEdge';
import { searchAreaThresholdMeters } from '@/features/map/searchAreaThreshold';
import { LOCATION_FIX_CURRENT_MS, LOCATION_REREAD_AFTER_MS } from '@/features/map/locationFreshness';
import {
  COMMUNITY_SEARCH_RADIUS_METERS,
  COMMUNITY_SEARCH_RESULT_LIMIT,
  WIDER_SEARCH_RADIUS_METERS,
  WIDER_SEARCH_ZOOM,
} from '@/features/map/searchLimits';
import { isFarFromCoveredCities } from '@/features/map/coveredCities';
import {
  discoveryFailureCopyKey,
  failureOf,
  isCommonFailure,
} from '@/features/map/discoveryQueryState';
import {
  areaStatusKey,
  MapAreaStatusSheet,
  useAreaStatusDismissal,
} from '@/features/map/MapAreaStatusSheet';
import { MunicipalFacilitySheet } from '@/features/map/MunicipalFacilitySheet';
import { SpotSheet } from '@/features/map/SpotSheet';
import {
  useAccessPolicy,
  useLocation,
  useNearbyMunicipalFacilities,
  useNearbySpots,
} from '@/features/map/hooks';
import { toMapSpotMarkers } from '@/features/map/spotMarkers';
import { useAnswerReceivedAt } from '@/features/map/useAnswerReceivedAt';
import { useCloseOnBack } from '@/features/map/useCloseOnBack';
import { useGoToMyLocation } from '@/features/map/useGoToMyLocation';
import { useSteadyLoad } from '@/features/map/useSteadyLoad';
import {
  MunicipalFilterEntry,
  MunicipalFilterSheet,
} from '@/features/municipal/MunicipalFilterSheet';
import { MunicipalSummaryBanner } from '@/features/municipal/MunicipalSummaryBanner';
import { applyMunicipalMapFilters } from '@/features/municipal/municipalFilterPipeline';
import {
  useMunicipalFilterStore,
  useMunicipalMapFilters,
} from '@/features/municipal/municipalFilterStore';
import { hasActiveMunicipalMapFilters } from '@/features/municipal/municipalFilterModel';
import {
  municipalAccessLabels,
  toMapMunicipalMarkers,
} from '@/features/municipal/municipalMapMarker';
import { municipalOccupancyLabels } from '@/features/municipal/occupancyState';
import { municipalSourceText } from '@/features/municipal/municipalSourceText';
import { hasFacilityDetailPage, withRoadside } from '@/features/municipal/roadsideInventory';
import { useNearbyRoadsideFacilities } from '@/features/municipal/useNearbyRoadsideFacilities';
import { MorningPromptModal } from '@/features/smart-return/MorningPromptModal';
import { ActiveParkingSessionBanner } from '@/features/parking/ActiveParkingSessionBanner';
import { SHOW_PARKED_CAR_PARAM } from '@/features/parking/ParkedCarBar';
import { isValidParkingDestination } from '@/features/parking/parkingLocationLinks';
import { ParkHereStartControl } from '@/features/parking/ParkHereStartControl';
import { useActiveParkingSession } from '@/features/parking/useActiveParkingSession';
import { SmartReturnBanner, SmartReturnOutcomeBanner } from '@/features/smart-return/SmartReturnBanner';
import { SMART_RETURN_OUTCOME_PARAM } from '@/features/smart-return/returnOutcome';
import {
  todayAt,
  todayKey,
  useSmartReturn,
  useSmartReturnMutations,
} from '@/features/smart-return/useSmartReturn';
import {
  AssistantEntryControl,
  ASSISTANT_RECOMMEND_RADIUS_METERS,
  DestinationSearchSheet,
  QuickActionsRow,
  RecommendationsSheet,
  useSmartParkingAssistant,
} from '@/features/smart-parking-assistant';
import { IconButton } from '@/components/ui/IconButton';
import { PlaceJustLeftCard } from '@/features/share/PlaceJustLeftCard';
import { useShareSheetStore } from '@/features/share/shareSheetStore';
import { useLocale, useT } from '@/i18n/LocaleProvider';
import { formatClock, formatRadius } from '@/lib/time';
import { readJson, writeJson } from '@/services/jsonStore';
import { trackProductEvent } from '@/services/productAnalytics';
import { serverTimeAt } from '@/services/serverClock';
import { trackAssistantOpened, trackReturnToCarStarted } from '@/services/spaTelemetry';
import { useAuthStore } from '@/state/authStore';

/** No fix by then: the map says so and offers to search the visible area instead. */
const LOCATION_FIX_TIMEOUT_MS = 10_000;
/**
 * The in-map morning prompt opens from this local hour, not when the day rolls over at midnight (#717):
 * the first time the map is in the foreground at or after it on each day (#737).
 */
const MORNING_PROMPT_FROM_HOUR = 5;

function mapBridgeErrorToCode(
  code: string,
): 'load_failed' | 'style_failed' | 'bridge_error' | 'timeout' | 'unknown' {
  if (code.includes('webgl') || code.includes('load')) return 'load_failed';
  if (code.includes('style')) return 'style_failed';
  if (code.includes('timeout')) return 'timeout';
  return 'bridge_error';
}

/** The buttons over the bottom of the map: how far up, and how high. */
const BUTTONS_BOTTOM = 24;
const BUTTONS_HEIGHT = 48;
/** The same over the empty sheet, until the sheet has said how high it is. */
const FAB_ABOVE_EMPTY = 128;

function isViewLimitCode(code: string | null): boolean {
  return Boolean(code && /VIEW/.test(code) && /LIMIT/.test(code));
}

export default function MapScreen() {
  const t = useT();
  const { locale } = useLocale();
  const parkHereUserId = useAuthStore((state) => state.user?.id ?? 'anon');
  const router = useRouter();
  const insets = useSafeAreaInsets();
  const mapRef = useRef<MapSurfaceHandle>(null);
  // The camera the user last saw: a new map document (renderer restart, retry) starts at the
  // default view, and a move still queued for the old one is not replayed.
  const cameraRef = useRef<
    (LatLng & { zoom: number; padding?: { top: number; bottom: number } }) | null
  >(null);
  // The space the cards over the map take: a centred target goes in the free part below them.
  const framePaddingRef = useRef({ top: 0, bottom: 0 });
  const moveCamera = useCallback((target: LatLng & { zoom: number }) => {
    const padding = framePaddingRef.current;
    cameraRef.current = { lat: target.lat, lng: target.lng, zoom: target.zoom, padding };
    mapRef.current?.flyTo({ ...target, padding, silent: true });
  }, []);
  const openShareSheet = useShareSheetStore((s) => s.open);
  const municipalDiscovery = appConfig.features.municipalDiscovery;
  const spaEnabled = appConfig.features.smartParkingAssistant;
  const municipalFilters = useMunicipalMapFilters();
  const setMunicipalLayerEnabled = useMunicipalFilterStore((s) => s.setLayerEnabled);
  const setMunicipalSourceRaw = useMunicipalFilterStore((s) => s.setSource);
  const setMunicipalOccupancyRaw = useMunicipalFilterStore((s) => s.setOccupancy);
  const setMunicipalRadiusMetersRaw = useMunicipalFilterStore((s) => s.setRadiusMeters);
  const resetMunicipalFiltersRaw = useMunicipalFilterStore((s) => s.resetFilters);

  const setMunicipalSource = useCallback(
    (source: Parameters<typeof setMunicipalSourceRaw>[0]) => {
      trackProductEvent('filter_applied', { filterKind: 'source' });
      setMunicipalSourceRaw(source);
    },
    [setMunicipalSourceRaw],
  );
  const setMunicipalOccupancy = useCallback(
    (occupancy: Parameters<typeof setMunicipalOccupancyRaw>[0]) => {
      trackProductEvent('filter_applied', { filterKind: 'availability' });
      setMunicipalOccupancyRaw(occupancy);
    },
    [setMunicipalOccupancyRaw],
  );
  const setMunicipalRadiusMeters = useCallback(
    (radiusMeters: Parameters<typeof setMunicipalRadiusMetersRaw>[0]) => {
      trackProductEvent('filter_applied', { filterKind: 'radius' });
      setMunicipalRadiusMetersRaw(radiusMeters);
    },
    [setMunicipalRadiusMetersRaw],
  );
  const resetMunicipalFilters = useCallback(() => {
    trackProductEvent('filter_applied', { filterKind: 'reset' });
    resetMunicipalFiltersRaw();
  }, [resetMunicipalFiltersRaw]);
  const onLayerEnabledChange = useCallback(
    (enabled: boolean) => {
      trackProductEvent('filter_applied', { filterKind: enabled ? 'other' : 'community' });
      setMunicipalLayerEnabled(enabled);
    },
    [setMunicipalLayerEnabled],
  );

  const location = useLocation({
    refreshOnResume: true,
    fixTimeoutMs: LOCATION_FIX_TIMEOUT_MS,
    lastKnownFirst: true,
  });
  const {
    failed: locateFailed,
    searching: locating,
    clear: endLocate,
    locate: findMe,
  } = useGoToMyLocation(location);
  const policy = useAccessPolicy();
  // The map tab stays mounted behind other tabs and pushed screens: no polling and no marker
  // pushes then, and the position is read again on return.
  const [focused, setFocused] = useState(true);
  // Every opening mounts a new sheet: a sheet hidden without telling the screen (another sheet
  // shown over it, the tab left) cannot be brought back by a later snap.
  const [sheetOpening, setSheetOpening] = useState(0);
  const recheckLocationRef = useRef(location.recheck);
  useEffect(() => {
    recheckLocationRef.current = location.recheck;
  }, [location.recheck]);
  useFocusEffect(
    useCallback(() => {
      setFocused(true);
      setSheetOpening((opening) => opening + 1);
      recheckLocationRef.current?.();
      return () => setFocused(false);
    }, []),
  );
  // Screen clock (#669): a cached live answer is re-aged between refetches, and when they fail.
  const nowMs = useNowTick(30_000);
  const fixedAt = location.fixedAt ?? null;
  // A phone in its holder: read again on this clock while the map is on screen, no watcher.
  useEffect(() => {
    if (focused && fixedAt !== null && nowMs - fixedAt > LOCATION_REREAD_AFTER_MS) {
      recheckLocationRef.current?.();
    }
  }, [focused, fixedAt, nowMs]);
  // Past this age the position no longer says where the driver is: no dot, and no distance from it.
  const currentPosition =
    fixedAt === null || nowMs - fixedAt <= LOCATION_FIX_CURRENT_MS ? location.position : null;
  const [searchCenter, setSearchCenter] = useState<LatLng | null>(null);
  const [viewCenter, setViewCenter] = useState<LatLng>(DEFAULT_MAP_CENTER);
  // Zoom of the view the user settled on; null until the first move.
  const [viewZoom, setViewZoom] = useState<number | null>(null);
  const { width: windowWidth } = useWindowDimensions();
  const [selectedSpotId, setSelectedSpotId] = useState<string | null>(null);
  // The search that listed the selected spot, and the one whose selected spot is gone (PG-24).
  const [selectionListedIn, setSelectionListedIn] = useState<string | null>(null);
  const [spotGoneIn, setSpotGoneIn] = useState<string | null>(null);
  // The place that is searched wider (PG-7), and how high the empty sheet reaches.
  const [widenedArea, setWidenedArea] = useState<string | null>(null);
  const [areaStatusReach, setAreaStatusReach] = useState(0);
  // The place chosen from the search: marked on the map until another search or a clear.
  const [pickedPlace, setPickedPlace] = useState<GeocodeResult | null>(null);
  const [selectedMunicipalId, setSelectedMunicipalId] = useState<string | null>(null);
  const [permissionDismissed, setPermissionDismissed] = useState(false);
  // The day the plan banner was closed on: this tab stays mounted, and the next day has its own plan.
  const [bannerClosedOn, setBannerClosedOn] = useState<string | null>(null);
  const [promptVisible, setPromptVisible] = useState(false);
  const [municipalFilterSheetOpen, setMunicipalFilterSheetOpen] = useState(false);
  // Location failures are explained (#683): the notice stays until dismissed or a fix arrives.
  const [locationNoticeDismissed, setLocationNoticeDismissed] = useState(false);
  const [approximateNoticeDismissed, setApproximateNoticeDismissed] = useState(false);
  // The map could not render (no WebGL2, load failure): results are listed instead (#683).
  const [mapFailed, setMapFailed] = useState(false);
  // Or because the person asked for them as a list.
  const [listOpen, setListOpen] = useState(false);
  // Bumped on every map ready: a reloaded map document starts empty, so the marker effects
  // below send everything again (#683 review).
  const [mapRevision, setMapRevision] = useState(0);
  const [topOverlayHeight, setTopOverlayHeight] = useState(0);
  const listButton = useListButtonRoom(insets.top + 8 + topOverlayHeight);
  // The search results panel closes as a place is picked: it is not space the cards keep.
  const [searchPanelSpace, setSearchPanelSpace] = useState(0);
  // Kept in the layout phase, so a camera move in the same commit's effects already uses it.
  useLayoutEffect(() => {
    const cards = Math.max(0, topOverlayHeight - searchPanelSpace);
    framePaddingRef.current = { top: insets.top + 8 + cards + 16, bottom: 0 };
  }, [insets.top, topOverlayHeight, searchPanelSpace]);

  const assistant = useSmartParkingAssistant({
    enabled: spaEnabled,
    municipalDiscoveryEnabled: municipalDiscovery,
  });

  const activeParkingSession = useActiveParkingSession();

  const onQuickSelectDestination = useCallback(
    (destination: Destination, origin: AssistantDestinationOrigin) => {
      assistant.selectAssistantDestination(destination, origin);
    },
    [assistant],
  );

  // Municipal results have their own limit (#683).
  const municipalResultLimit = MUNICIPAL_NEARBY_RESULT_LIMIT;
  const municipalRadiusMeters = municipalFilters.radiusMeters;
  const municipalLayerActive = municipalDiscovery && municipalFilters.layerEnabled;

  // When assistant has a destination, nearby search recenters on it (SPA radius).
  const effectiveSearchCenter = assistant.destination
    ? { lat: assistant.destination.latitude, lng: assistant.destination.longitude }
    : searchCenter;
  const smartReturn = useSmartReturn();

  // Opened from the return notification (#780): the return outcome, parking around the saved home, comes
  // first. The morning prompt waits until the visitor dismisses it or leaves the map; a later open asks.
  const navigation = useNavigation();
  const searchParams = useLocalSearchParams<{ smartReturn?: string; parkedCar?: string }>();
  const returnOutcome = searchParams[SMART_RETURN_OUTCOME_PARAM] === '1';
  const homeLatitude = smartReturn.data?.homeLatitude ?? null;
  const homeLongitude = smartReturn.data?.homeLongitude ?? null;
  const showReturnOutcome =
    returnOutcome && Boolean(smartReturn.data?.enabled) && homeLatitude !== null && homeLongitude !== null;
  // The return notification was sent for a search with this distance: the map asks the same (EN-3).
  const returnDistance = useQuery({ ...myPreferencesQueryOptions(), enabled: showReturnOutcome });
  const returnDistanceSettled =
    !showReturnOutcome || !returnDistance.isPending || returnDistance.fetchStatus === 'paused';
  const usualRadius = assistant.destination
    ? ASSISTANT_RECOMMEND_RADIUS_METERS
    : showReturnOutcome
      ? (returnDistance.data?.preferredRadiusMeters ?? COMMUNITY_SEARCH_RADIUS_METERS)
      : COMMUNITY_SEARCH_RADIUS_METERS;
  // Asked for one place: the next search starts with the usual distance again.
  const areaKey = areaStatusKey(effectiveSearchCenter);
  const widened = areaKey !== null && widenedArea === areaKey && !assistant.destination;
  const communityRadius = widened ? WIDER_SEARCH_RADIUS_METERS : usualRadius;
  const nearby = useNearbySpots(
    returnDistanceSettled || assistant.destination ? effectiveSearchCenter : null,
    communityRadius,
    COMMUNITY_SEARCH_RESULT_LIMIT,
    { active: focused },
  );
  // A spot whose time ran out since the answer is no longer in the list, on the map or counted.
  const nearbyReceivedAt = nearby.dataUpdatedAt;
  const spots = useMemo(
    () =>
      withoutExpiredSpots(nearby.data ?? [], {
        nowMs: serverTimeAt(nowMs),
        receivedAtMs: serverTimeAt(nearbyReceivedAt),
      }),
    [nearby.data, nearbyReceivedAt, nowMs],
  );

  const municipalSearch = {
    center: municipalLayerActive ? effectiveSearchCenter : null,
    radiusMeters: assistant.destination
      ? ASSISTANT_RECOMMEND_RADIUS_METERS
      : widened
        ? WIDER_SEARCH_RADIUS_METERS
        : municipalRadiusMeters,
  };
  const municipalNearby = useNearbyMunicipalFacilities(
    municipalSearch.center,
    municipalSearch.radiusMeters,
    municipalResultLimit,
    { active: focused },
  );
  const roadside = useNearbyRoadsideFacilities(
    municipalSearch.center,
    municipalSearch.radiusMeters,
    municipalResultLimit,
    { active: focused },
  );
  // Cached occupancy ages from the device time the facilities arrived, so device clock skew
  // moves a transition by at most one class width (#669).
  const municipalReceivedAt = useAnswerReceivedAt(municipalNearby);
  const municipalFreshnessClock = useMemo(
    () => ({ nowMs, receivedAtMs: municipalReceivedAt }),
    [nowMs, municipalReceivedAt],
  );
  const municipalFacilitiesRaw = useMemo(
    () => (municipalDiscovery ? withRoadside(municipalNearby.data ?? [], roadside.facilities) : []),
    [municipalDiscovery, municipalNearby.data, roadside.facilities],
  );
  // The limit is one of the car park answer: streets do not count against it.
  const municipalListLimit =
    municipalResultLimit + municipalFacilitiesRaw.length - (municipalNearby.data?.length ?? 0);

  const municipalPipeline = useMemo(
    () =>
      applyMunicipalMapFilters(municipalFacilitiesRaw, municipalFilters, {
        selectedId: selectedMunicipalId,
        resultLimit: municipalListLimit,
        clock: municipalFreshnessClock,
      }),
    [
      municipalFacilitiesRaw,
      municipalFilters,
      selectedMunicipalId,
      municipalListLimit,
      municipalFreshnessClock,
    ],
  );
  const municipalFacilities = municipalPipeline.facilities;

  // Read through refs, so the focus effect below is stable and its cleanup runs only on leaving the map.
  const navigationRef = useRef(navigation);
  const returnOutcomeRef = useRef(returnOutcome);
  useEffect(() => {
    navigationRef.current = navigation;
    returnOutcomeRef.current = returnOutcome;
  }, [navigation, returnOutcome]);
  const endReturnOutcome = useCallback(() => {
    navigationRef.current.setParams({ [SMART_RETURN_OUTCOME_PARAM]: undefined } as never);
  }, []);
  useFocusEffect(
    useCallback(
      () => () => {
        if (returnOutcomeRef.current) {
          endReturnOutcome();
        }
      },
      [endReturnOutcome],
    ),
  );
  // The outcome belongs to the open it came from: it also ends when the app goes to the background, so
  // the next open asks, and when the local day changes (below).
  useEffect(() => {
    const subscription = AppState.addEventListener('change', (state) => {
      if (state === 'background' && returnOutcomeRef.current) {
        endReturnOutcome();
      }
    });
    return () => subscription.remove();
  }, [endReturnOutcome]);
  const smartReturnMutations = useSmartReturnMutations();

  const located = useRef(false);
  // Only the last known position so far, or a locate that found none: the fix that arrives later
  // still moves the map, unless the user has moved it, picked a place or opened a pin since.
  const pendingLocate = useRef(false);
  const stayHere = useCallback(() => {
    located.current = true;
    pendingLocate.current = false;
    endLocate();
  }, [endLocate]);
  useEffect(() => {
    if (!locateFailed) return;
    located.current = false;
    pendingLocate.current = true;
  }, [locateFailed]);
  useEffect(() => {
    if (location.position && !located.current && !assistant.destination && !showReturnOutcome) {
      if (location.provisional) {
        pendingLocate.current = true;
      } else {
        stayHere();
      }
      moveCamera({ ...location.position, zoom: LOCATED_ZOOM });
      setSearchCenter(location.position);
      setViewCenter(location.position);
    }
    // `fixedAt`: a late fix close to the earlier position counts as well.
  }, [
    assistant.destination,
    location.position,
    location.provisional,
    fixedAt,
    showReturnOutcome,
    moveCamera,
    stayHere,
  ]);

  const centredReturnHome = useRef<string | null>(null);
  useEffect(() => {
    if (!showReturnOutcome || homeLatitude === null || homeLongitude === null) {
      if (!returnOutcome) centredReturnHome.current = null;
      return;
    }
    const key = `${homeLatitude}:${homeLongitude}`;
    if (centredReturnHome.current === key) return;
    centredReturnHome.current = key;
    located.current = true;
    const home = { lat: homeLatitude, lng: homeLongitude };
    moveCamera({ ...home, zoom: LOCATED_ZOOM });
    setSearchCenter(home);
    setViewCenter(home);
  }, [showReturnOutcome, returnOutcome, homeLatitude, homeLongitude, moveCamera]);

  // The way back to the car: the quick action here, or the bar on another tab.
  const showParkedCar = useCallback(() => {
    const session = activeParkingSession.data;
    if (
      session?.status !== 'ACTIVE' ||
      !isValidParkingDestination(session.latitude, session.longitude)
    ) {
      return;
    }
    trackReturnToCarStarted();
    const car = { lat: session.latitude, lng: session.longitude };
    setListOpen(false);
    stayHere();
    moveCamera({ ...car, zoom: LOCATED_ZOOM });
    setViewCenter(car);
    // A map that has not found the driver yet looks for places around the car.
    setSearchCenter((current) => current ?? car);
  }, [activeParkingSession.data, moveCamera, stayHere]);
  const parkedCarAsked = searchParams[SHOW_PARKED_CAR_PARAM] === '1';
  // One press moves the map once, also when the record is read again before the route has changed.
  const parkedCarShown = useRef(false);
  useEffect(() => {
    if (!parkedCarAsked) {
      parkedCarShown.current = false;
      return;
    }
    if (parkedCarShown.current) return;
    parkedCarShown.current = true;
    navigationRef.current.setParams({ [SHOW_PARKED_CAR_PARAM]: undefined } as never);
    showParkedCar();
  }, [parkedCarAsked, showParkedCar]);

  const approximateLocation = Boolean(location.approximate);
  useEffect(() => {
    mapRef.current?.setUserLocation(currentPosition, { approximate: approximateLocation });
  }, [currentPosition, approximateLocation, mapRevision]);

  useEffect(() => {
    if (!focused) return;
    mapRef.current?.setSpots(toMapSpotMarkers(spots, t));
  }, [spots, t, mapRevision, focused]);

  useEffect(() => {
    if (!municipalDiscovery || !focused) {
      return;
    }
    if (!municipalFilters.layerEnabled) {
      mapRef.current?.setMunicipalFacilities([]);
      mapRef.current?.setSelectedMunicipal(null);
      return;
    }
    const markers = toMapMunicipalMarkers(municipalFacilities, {
      unnamedLabel: t('map.municipal.unnamed'),
      occupancyLabels: municipalOccupancyLabels(t),
      accessLabels: municipalAccessLabels(t),
      sourceText: (line) => municipalSourceText(line, t),
      clock: municipalFreshnessClock,
    });
    mapRef.current?.setMunicipalFacilities(markers);
  }, [
    municipalDiscovery,
    municipalFilters.layerEnabled,
    municipalFacilities,
    municipalFreshnessClock,
    t,
    mapRevision,
    focused,
  ]);

  // A selection whose item is not in a settled answer is closed, so it cannot reopen by itself
  // when a later search brings the item back.
  const spotsSettled = nearby.isSuccess && !nearby.isPlaceholderData && !nearby.isFetching;
  const spotSearchKey = `${areaKey}/${communityRadius}`;
  if (selectedSpotId) {
    const isSelected = (spot: PublicSpot) => spot.id === selectedSpotId;
    const listedIn = `${spotSearchKey}/${selectedSpotId}`;
    const listed = spots.find(isSelected);
    if (listed) {
      // One's own spot goes without a word: its owner is not on the way there, and may have ended it.
      const watched = !nearby.isPlaceholderData && listed.viewerOwnsSpot !== true;
      if (watched && selectionListedIn !== listedIn) setSelectionListedIn(listedIn);
    } else if (spotsSettled || nearby.data?.some(isSelected)) {
      setSelectedSpotId(null);
      // A driver may be on the way there: say it. A search elsewhere only leaves the spot out.
      if (selectionListedIn === listedIn) setSpotGoneIn(spotSearchKey);
    }
  }
  if (spotGoneIn !== null && (selectedSpotId || selectedMunicipalId)) {
    setSpotGoneIn(null);
  }
  const municipalSettled =
    municipalNearby.isSuccess &&
    !municipalNearby.isPlaceholderData &&
    !municipalNearby.isFetching &&
    roadside.settled;
  if (
    selectedMunicipalId &&
    municipalSettled &&
    !municipalFacilitiesRaw.some((facility) => facility.id === selectedMunicipalId)
  ) {
    setSelectedMunicipalId(null);
  }

  // After the markers, also on a map reload: a reloaded document starts with nothing selected (#723).
  useEffect(() => {
    mapRef.current?.setSelected(selectedSpotId);
  }, [selectedSpotId, mapRevision]);

  const selectedSpot = useMemo(
    () => spots.find((spot) => spot.id === selectedSpotId) ?? null,
    [spots, selectedSpotId],
  );

  const selectedMunicipal: MunicipalFacility | null = useMemo(() => {
    if (!selectedMunicipalId || !municipalFilters.layerEnabled) return null;
    // One searched by its name opens also where the filters hide its pin.
    const listed =
      selectedMunicipalId === pickedPlace?.facilityId ? municipalFacilitiesRaw : municipalFacilities;
    return listed.find((facility) => facility.id === selectedMunicipalId) ?? null;
  }, [
    municipalFacilities,
    municipalFacilitiesRaw,
    municipalFilters.layerEnabled,
    pickedPlace,
    selectedMunicipalId,
  ]);

  useEffect(() => {
    if (!municipalDiscovery) {
      return;
    }
    mapRef.current?.setSelectedMunicipal(selectedMunicipal?.id ?? null);
  }, [municipalDiscovery, selectedMunicipal?.id, mapRevision]);

  // A car park chosen by its name stands there with its own pin: the flag would lie over it.
  const flaggedPlace = municipalFacilities.some(({ id }) => id === pickedPlace?.facilityId)
    ? null
    : pickedPlace;
  // Assistant destination marker + recommendation highlights (flag-off: the chosen place, if any).
  useEffect(() => {
    if (!spaEnabled || !assistant.destination) {
      mapRef.current?.setDestinationMarker(
        flaggedPlace
          ? { lat: flaggedPlace.lat, lng: flaggedPlace.lng, label: flaggedPlace.primary }
          : null,
      );
      mapRef.current?.setRecommendedHighlights(null);
      return;
    }
    mapRef.current?.setDestinationMarker({
      lat: assistant.destination.latitude,
      lng: assistant.destination.longitude,
      label: t('assistant.destinationMarkerA11y', { label: assistant.destination.label }),
    });
    const top = assistant.topCandidate;
    mapRef.current?.setRecommendedHighlights({
      communityIds: assistant.recommendedCommunityIds,
      municipalIds: assistant.recommendedMunicipalIds,
      topCommunityId: top?.channel === 'COMMUNITY_SPOT' ? top.refId : null,
      topMunicipalId: top?.channel === 'MUNICIPAL_FACILITY' ? top.refId : null,
    });
  }, [
    assistant.destination,
    assistant.recommendedCommunityIds,
    assistant.recommendedMunicipalIds,
    assistant.topCandidate,
    spaEnabled,
    t,
    mapRevision,
    flaggedPlace,
  ]);

  // Active parked-car marker (ParkingSession) — independent of SPA destination.
  useEffect(() => {
    const session = activeParkingSession.data;
    if (!session || session.status !== 'ACTIVE') {
      mapRef.current?.setParkedCarMarker(null);
      return;
    }
    if (!Number.isFinite(session.latitude) || !Number.isFinite(session.longitude)) {
      mapRef.current?.setParkedCarMarker(null);
      return;
    }
    mapRef.current?.setParkedCarMarker({
      lat: session.latitude,
      lng: session.longitude,
      label: t('parkedCar.markerA11y'),
    });
  }, [activeParkingSession.data, t, mapRevision]);

  // Reframe map when destination is confirmed / hydrated.
  const lastFlownDestKey = useRef<string | null>(null);
  useEffect(() => {
    if (!spaEnabled || !assistant.destination) {
      lastFlownDestKey.current = null;
      return;
    }
    const key = `${assistant.destination.latitude}:${assistant.destination.longitude}`;
    if (lastFlownDestKey.current === key) return;
    lastFlownDestKey.current = key;
    const target = {
      lat: assistant.destination.latitude,
      lng: assistant.destination.longitude,
    };
    moveCamera({ ...target, zoom: LOCATED_ZOOM });
    setSearchCenter(target);
    setViewCenter(target);
  }, [assistant.destination, spaEnabled, moveCamera]);

  // `nowMs` ticks every 30 s and is read again when the app is active, so the prompt is checked on each
  // new day and at the morning hour without a long timer: a backgrounded app or a sleeping phone does
  // not delay it, and a day that starts as `UNKNOWN`, like the one before, is asked too (#737).
  const promptDay = todayKey(new Date(nowMs));
  const promptHourReached = new Date(nowMs).getHours() >= MORNING_PROMPT_FROM_HOUR;
  // The day the return outcome started is read from the clock (#788), not from `nowMs`: a warm app
  // opened from the notification can render the tap before `nowMs` is read again for the new day. Only
  // a later day ends the outcome, so a tick still from an earlier day does not.
  const returnOutcomeDay = useRef<string | null>(null);
  useEffect(() => {
    if (!returnOutcome) {
      returnOutcomeDay.current = null;
    } else if (returnOutcomeDay.current === null) {
      returnOutcomeDay.current = todayKey();
    } else if (promptDay > returnOutcomeDay.current) {
      endReturnOutcome();
    }
  }, [returnOutcome, promptDay, endReturnOutcome]);
  useEffect(() => {
    const settings = smartReturn.data;
    if (
      showReturnOutcome ||
      !promptHourReached ||
      !settings?.enabled ||
      settings.homeLatitude === null ||
      settings.todayStatus !== 'UNKNOWN'
    ) {
      return;
    }
    void readJson<string>('sr-prompt-shown').then((shown) => {
      if (shown !== todayKey()) {
        setPromptVisible(true);
      }
    });
  }, [smartReturn.data, promptDay, promptHourReached, showReturnOutcome]);

  const dismissPrompt = useCallback(() => {
    setPromptVisible(false);
    void writeJson('sr-prompt-shown', todayKey());
  }, []);

  const searchHere = useCallback(() => {
    stayHere();
    setSelectedSpotId(null);
    setSelectedMunicipalId(null);
    setSearchCenter(viewCenter);
  }, [stayHere, viewCenter]);

  const locate = useCallback(async () => {
    // A second press waits for the same answer.
    if (locating) return;
    setLocationNoticeDismissed(false);
    const position = await findMe({ pressed: false });
    // None: the location notice says why (#683). None as well when the user has moved on.
    if (!position) return;
    located.current = true;
    pendingLocate.current = false;
    setSelectedSpotId(null);
    setSelectedMunicipalId(null);
    moveCamera({ ...position, zoom: LOCATED_ZOOM });
    setSearchCenter(position);
    setViewCenter(position);
  }, [findMe, locating, moveCamera]);

  const pickPlace = useCallback((place: GeocodeResult) => {
    const target = { lat: place.lat, lng: place.lng };
    const facilityId = municipalDiscovery ? place.facilityId : null;
    stayHere();
    setPickedPlace(place);
    setSelectedSpotId(null);
    // A car park opens as its card once the search around it has answered, and as its page where
    // the map shows no car parks.
    setSelectedMunicipalId((municipalLayerActive && facilityId) || null);
    setSheetOpening((opening) => opening + 1);
    moveCamera({ ...target, zoom: LOCATED_ZOOM });
    setSearchCenter(target);
    setViewCenter(target);
    if (facilityId && !municipalLayerActive) {
      router.push({ pathname: '/(main)/facilities/[id]', params: { id: facilityId } });
    }
  }, [moveCamera, municipalDiscovery, municipalLayerActive, router, stayHere]);

  const searchWider = () => {
    if (!effectiveSearchCenter) return;
    // The driver stays with this place: a position that arrives later does not take the map away.
    stayHere();
    setWidenedArea(areaKey);
    moveCamera({ ...effectiveSearchCenter, zoom: WIDER_SEARCH_ZOOM });
  };

  const showCoveredCity = () => {
    // A first position that arrives later must not take the map away again.
    stayHere();
    setPickedPlace(null);
    moveCamera({ ...DEFAULT_MAP_CENTER, zoom: DEFAULT_MAP_ZOOM });
    setSearchCenter(DEFAULT_MAP_CENTER);
    setViewCenter(DEFAULT_MAP_CENTER);
  };

  const clearPickedPlace = useCallback(() => {
    setPickedPlace(null);
    // Without a position the search stays here, and its answer would still open the card of this place.
    setSelectedMunicipalId((id) => (id === pickedPlace?.facilityId ? null : id));
    const position = location.position;
    if (position) {
      setSelectedSpotId(null);
      setSelectedMunicipalId(null);
      moveCamera({ ...position, zoom: LOCATED_ZOOM });
      setSearchCenter(position);
      setViewCenter(position);
    }
  }, [location.position, moveCamera, pickedPlace]);

  const selectSpot = useCallback(
    (id: string) => {
      stayHere();
      setSelectedMunicipalId(null);
      setSelectedSpotId(id);
      setSheetOpening((opening) => opening + 1);
      if (spaEnabled && assistant.destination) {
        const match = assistant.recommendations.data?.candidates.find(
          (c) => c.channel === 'COMMUNITY_SPOT' && c.refId === id,
        );
        if (match) assistant.selectCandidate(match);
      }
    },
    [assistant, spaEnabled, stayHere],
  );

  const selectMunicipal = useCallback(
    (id: string) => {
      stayHere();
      setSelectedSpotId(null);
      setSelectedMunicipalId(id);
      setSheetOpening((opening) => opening + 1);
      trackProductEvent('facility_preview_opened', { selectionOrigin: 'map' });
      if (spaEnabled && assistant.destination) {
        const match = assistant.recommendations.data?.candidates.find(
          (c) => c.channel === 'MUNICIPAL_FACILITY' && c.refId === id,
        );
        if (match) assistant.selectCandidate(match);
      }
    },
    [assistant, spaEnabled, stayHere],
  );

  // A saved car park opens as its card where the map shows it, and as its page everywhere else: the list leaves out
  // one that is far away, that the filters hide, or that İZUM's own record stands for.
  const onQuickFavouriteParking = useCallback(
    (facilityId: string) => {
      setSelectedSpotId(null);
      const shown =
        !municipalNearby.isPlaceholderData &&
        municipalFacilities.some((facility) => facility.id === facilityId);
      if (shown) {
        stayHere();
        setSelectedMunicipalId(facilityId);
        setSheetOpening((opening) => opening + 1);
        return;
      }
      setSelectedMunicipalId(null);
      router.push({ pathname: '/(main)/facilities/[id]', params: { id: facilityId } });
    },
    [municipalFacilities, municipalNearby.isPlaceholderData, router, stayHere],
  );

  const clearSelection = useCallback(() => {
    setSelectedSpotId(null);
    setSelectedMunicipalId(null);
    if (spaEnabled) assistant.selectCandidate(null);
  }, [assistant, spaEnabled]);

  const onSelectRecommendation = useCallback(
    (candidate: ParkingCandidate) => {
      assistant.selectCandidate(candidate);
      if (candidate.channel === 'COMMUNITY_SPOT') {
        setSelectedMunicipalId(null);
        setSelectedSpotId(candidate.refId);
        moveCamera({
          lat: candidate.latitude,
          lng: candidate.longitude,
          zoom: LOCATED_ZOOM,
        });
      } else {
        setSelectedSpotId(null);
        if (municipalDiscovery && municipalFilters.layerEnabled) {
          setSelectedMunicipalId(candidate.refId);
        } else if (municipalDiscovery) {
          setSelectedMunicipalId(null);
          router.push({
            pathname: '/(main)/facilities/[id]',
            params: { id: candidate.refId },
          });
        }
        moveCamera({
          lat: candidate.latitude,
          lng: candidate.longitude,
          zoom: LOCATED_ZOOM,
        });
      }
    },
    [assistant, municipalDiscovery, municipalFilters.layerEnabled, router, moveCamera],
  );

  const movedAway =
    !assistant.destination &&
    searchCenter !== null &&
    haversineMeters(viewCenter, searchCenter) >
      searchAreaThresholdMeters(viewCenter.lat, viewZoom, windowWidth);

  // Until a nearby query has data, loading, errors, rate limits and offline are told apart from
  // "nothing here" (#683). A view-limit error keeps its own card.
  const communityLoad = useSteadyLoad(nearby, spotSearchKey);
  const carParkLoad = useSteadyLoad(
    municipalNearby,
    `${areaStatusKey(municipalSearch.center)}/${municipalSearch.radiusMeters}`,
  );
  const viewLimited = isViewLimitCode(communityLoad.code);
  const communityState = communityLoad.state;
  const communityLoadFailed =
    effectiveSearchCenter !== null &&
    !viewLimited &&
    communityState !== 'ready' &&
    communityState !== 'loading';
  // An empty list says "none here" only once the streets have answered too.
  const municipalLoad =
    carParkLoad.state === 'ready' && municipalFacilitiesRaw.length === 0 ? roadside : carParkLoad;
  const municipalState = municipalLoad.state;
  // A failed background refetch keeps the cached results (TanStack keeps `data`), so the map
  // still shows them: say they could not be refreshed and offer a retry (#669). With no data
  // the load-failure states above apply instead.
  const spotsRefreshFailed = nearby.isError && nearby.data !== undefined && !viewLimited;
  const municipalRefreshFailed =
    municipalLayerActive && municipalNearby.isError && municipalNearby.data !== undefined;
  /** Resolves to whether it failed again. */
  const retryRefresh = async () => {
    const answers = await Promise.all([
      spotsRefreshFailed ? nearby.refetch() : null,
      municipalRefreshFailed ? municipalNearby.refetch() : null,
    ]);
    return answers.some((answer) => answer?.isError);
  };

  const distanceFrom = currentPosition ?? effectiveSearchCenter;
  const selectedDistance =
    selectedSpot && distanceFrom
      ? haversineMeters(distanceFrom, { lat: selectedSpot.latitude, lng: selectedSpot.longitude })
      : null;
  // The driver may have taken it: the map can be read again before their claim is answered, and that
  // answer can get lost. Then the parking record names the spot.
  const claiming = useIsMutating({ mutationKey: parkingKeys.claimSpot() }) > 0;
  const parkedThere = selectionListedIn === `${spotSearchKey}/${activeParkingSession.data?.spotId}`;
  const showSpotGone =
    spotGoneIn === spotSearchKey && !claiming && !parkedThere && !selectedSpot && !selectedMunicipal;
  const nearestOther = useMemo(() => {
    if (!showSpotGone || !distanceFrom) return null;
    let nearest: { id: string; at: LatLng; distanceMeters: number } | null = null;
    for (const spot of spots) {
      // One's own spot and one that may be taken are no place to send a driver to.
      if (spot.viewerOwnsSpot === true || spotCommunityWarning(spot)) continue;
      const at = { lat: spot.latitude, lng: spot.longitude };
      const distanceMeters = haversineMeters(distanceFrom, at);
      if (!nearest || distanceMeters < nearest.distanceMeters) {
        nearest = { id: spot.id, at, distanceMeters };
      }
    }
    return nearest;
  }, [showSpotGone, distanceFrom, spots]);
  const selectedMunicipalDistance =
    selectedMunicipal && distanceFrom
      ? haversineMeters(distanceFrom, {
          lat: selectedMunicipal.latitude,
          lng: selectedMunicipal.longitude,
        })
      : null;

  // After a refused request the location notice explains it instead (#683 review).
  const showPermissionCard =
    location.status !== 'granted' &&
    location.error == null &&
    !permissionDismissed &&
    searchCenter === null &&
    !assistant.destination;
  // No position to search around (#683): permission refused or dismissed, or no fix. Searching
  // the visible area is then offered without moving the map first.
  const locationUnusable =
    location.position === null &&
    (location.error != null || locateFailed || location.status === 'denied' || permissionDismissed);
  const needsAreaSearch =
    !assistant.destination && searchCenter === null && locationUnusable && !showPermissionCard;
  const locationNoticeReason =
    !locating &&
    !locationNoticeDismissed &&
    !showPermissionCard &&
    !assistant.destination &&
    (searchCenter === null || locateFailed)
      ? (location.error ?? (locateFailed ? 'unavailable' : null))
      : null;
  // A rough position (approximate permission) is not a reliable search centre: say so and keep
  // the area search at hand.
  const showApproximateNotice =
    approximateLocation &&
    location.position !== null &&
    locationNoticeReason === null &&
    !approximateNoticeDismissed &&
    !assistant.destination;
  const showEmptyCard =
    !showPermissionCard &&
    !viewLimited &&
    effectiveSearchCenter !== null &&
    nearby.isSuccess &&
    // Still the answer of the place left behind; a wider search says so in the card.
    (!nearby.isPlaceholderData || widened) &&
    spots.length === 0 &&
    !selectedSpot &&
    !selectedMunicipal &&
    !assistant.destination;
  // MMAP-18: closed for this search centre only; the locate button follows the sheet itself.
  const areaStatus = useAreaStatusDismissal(areaKey);
  const areaStatusShown = showEmptyCard && !areaStatus.dismissed;
  const widerSearch = !widened
    ? usualRadius < WIDER_SEARCH_RADIUS_METERS
      ? 'offered'
      : undefined
    : nearby.isPlaceholderData
      ? 'searching'
      : 'empty';
  const noCityNear =
    effectiveSearchCenter !== null &&
    municipalFacilitiesRaw.length === 0 &&
    isFarFromCoveredCities(effectiveSearchCenter);
  const showBanner =
    Boolean(smartReturn.data?.enabled) &&
    (smartReturn.data?.todayStatus === 'LEFT_BY_CAR' ||
      smartReturn.data?.todayStatus === 'RETURN_CHECK_IN_PROGRESS') &&
    bannerClosedOn !== promptDay;

  const radiusLabel = formatRadius(communityRadius, locale);

  const sheetOpen = Boolean(selectedSpot || selectedMunicipal);
  const showMunicipalSummary =
    municipalLayerActive && effectiveSearchCenter != null && !showPermissionCard && !sheetOpen;
  const showRecommendations =
    spaEnabled && assistant.destination != null && !assistant.searchOpen;

  // Offline and too many requests read the same for both searches: one notice stands for both.
  const communityFailure = communityLoadFailed ? failureOf(communityState) : null;
  const municipalFailure =
    municipalLayerActive && effectiveSearchCenter !== null ? failureOf(municipalState) : null;
  const commonFailure = [communityFailure, municipalFailure].find(isCommonFailure) ?? null;
  const retryFailed = () => {
    if (communityFailure) communityLoad.retry();
    if (municipalFailure) municipalLoad.retry();
  };

  const listChosen = listOpen && !mapFailed && !showRecommendations;
  const listShown = mapFailed || listChosen;
  useCloseOnBack(listChosen && focused, () => setListOpen(false));
  // The cards over the list scroll away with it; over the map they stay.
  const listScroll = useSharedValue(0);
  const withList = useAnimatedStyle(() => ({ transform: [{ translateY: -listScroll.value }] }));
  const buttonsBottom = areaStatusShown
    ? Math.max(FAB_ABOVE_EMPTY, areaStatusReach + 12)
    : BUTTONS_BOTTOM;

  return (
    <View style={styles.container}>
      <MapSurface
        ref={mapRef}
        initialCenter={DEFAULT_MAP_CENTER}
        initialZoom={DEFAULT_MAP_ZOOM}
        covered={listShown}
        onReady={(info) => {
          // Every new document starts at the default view: put back the camera the user had,
          // including a move that was queued for a document that died before it booted. A
          // queued move that this boot ran (the first fly to the user) is left to finish.
          if (cameraRef.current && !info?.cameraCommandsFlushed) {
            mapRef.current?.jumpTo({ ...cameraRef.current, silent: true });
          }
          setMapFailed(false);
          setMapRevision((revision) => revision + 1);
        }}
        // When the first view has loaded, as on the web: earlier pins do not change this event.
        onLoad={() => trackProductEvent('map_ready')}
        onError={(code) => {
          setMapFailed(true);
          trackProductEvent('map_init_failed', { mapErrorCode: mapBridgeErrorToCode(code) });
        }}
        onSpotTap={selectSpot}
        onMunicipalTap={municipalLayerActive ? selectMunicipal : undefined}
        onMapTap={clearSelection}
        onMoveEnd={(event) => {
          cameraRef.current = { lat: event.lat, lng: event.lng, zoom: event.zoom };
          setViewCenter({ lat: event.lat, lng: event.lng });
          setViewZoom(event.zoom);
          // Only a move the user made ends the wait for a late fix; the app's own moves do not.
          if (pendingLocate.current && event.byGesture) stayHere();
        }}
        style={styles.map}
      />

      {listShown ? (
        <MapListFallback
          chosen={listChosen}
          facilities={municipalFacilities}
          freshnessClock={municipalFreshnessClock}
          spots={spots}
          distanceFrom={distanceFrom}
          topInset={insets.top + 16 + topOverlayHeight}
          bottomInset={buttonsBottom + BUTTONS_HEIGHT + 16}
          scroll={listScroll}
          searched={effectiveSearchCenter !== null}
          communityState={communityState}
          viewLimited={viewLimited}
          municipalState={municipalLayerActive ? municipalState : null}
          stateSaid={communityLoadFailed || municipalLayerActive}
          viewLimitSaid={policy.data !== undefined}
          onRetryLoad={retryFailed}
          onRetryMap={() => mapRef.current?.retry()}
          onOpenSpot={(spotId) =>
            router.push({ pathname: '/(main)/spots/[id]', params: { id: spotId } })
          }
          onOpenFacility={(facility, distanceMeters) => {
            if (!hasFacilityDetailPage(facility)) {
              selectMunicipal(facility.id);
              return;
            }
            router.push({
              pathname: '/(main)/facilities/[id]',
              params: {
                id: facility.id,
                ...(distanceMeters != null
                  ? { distanceMeters: String(Math.round(distanceMeters)) }
                  : {}),
              },
            });
          }}
        />
      ) : null}

      <Animated.View
        style={[styles.topOverlay, { top: insets.top + 8 }, withList]}
        pointerEvents="box-none"
        testID="map-top-overlay"
        onLayout={(event) => setTopOverlayHeight(event.nativeEvent.layout.height)}
      >
        <MapSearchOverlay
          radiusChip={radiusLabel}
          showSearchArea={
            movedAway || needsAreaSearch || (approximateLocation && !assistant.destination)
          }
          onSearchArea={searchHere}
          onLocate={locate}
          onPickPlace={pickPlace}
          selectedPlace={pickedPlace}
          onClearPlace={clearPickedPlace}
          near={viewCenter}
          closeOnBack={focused}
          onPanelSpaceChange={setSearchPanelSpace}
        />
        {spaEnabled ? (
          <AssistantEntryControl
            onPress={() => {
              trackAssistantOpened();
              assistant.openSearch();
            }}
          />
        ) : null}
        {spaEnabled && !assistant.destination ? (
          <QuickActionsRow
            enabled={spaEnabled}
            visible
            onSelectDestination={onQuickSelectDestination}
            onParkedCar={showParkedCar}
            onSelectFavouriteParking={onQuickFavouriteParking}
          />
        ) : null}
        {municipalDiscovery ? (
          <View style={styles.municipalChrome} pointerEvents="box-none">
            <View style={styles.entries} pointerEvents="box-none">
              <MunicipalFilterEntry
                filters={municipalFilters}
                onPress={() => setMunicipalFilterSheetOpen(true)}
              />
              {listShown || sheetOpen || showRecommendations ? null : (
                <MapListEntry fits={listButton.fits} onPress={() => setListOpen(true)} />
              )}
            </View>
            <MunicipalSummaryBanner
              visible={
                showMunicipalSummary &&
                (municipalFailure === null || municipalFailure !== commonFailure)
              }
              summary={municipalPipeline.summary}
              emptyReason={municipalPipeline.emptyReason}
              resultLimitReached={municipalPipeline.resultLimitReached}
              resultLimit={municipalResultLimit}
              state={municipalState}
              onRetry={municipalLoad.retry}
              showReset={hasActiveMunicipalMapFilters(municipalFilters)}
              onResetFilters={resetMunicipalFilters}
            />
          </View>
        ) : null}
        {showReturnOutcome ? (
          <SmartReturnOutcomeBanner
            onPress={() => router.push('/(main)/smart-return')}
            onDismiss={endReturnOutcome}
          />
        ) : showBanner && smartReturn.data ? (
          <SmartReturnBanner
            settings={smartReturn.data}
            onPress={() => router.push('/(main)/smart-return')}
            onDismiss={() => setBannerClosedOn(promptDay)}
          />
        ) : null}
        <ActiveParkingSessionBanner />
        <PlaceJustLeftCard onScreen={focused} />
        <ParkHereStartControl
          key={parkHereUserId}
          location={location}
          mapView={{ ...viewCenter, zoom: viewZoom }}
        />
        {showPermissionCard ? (
          <LocationPermissionCard
            canAskAgain={location.canAskAgain}
            onAllow={() => void locate()}
            onOpenSettings={() => void Linking.openSettings()}
            onDismiss={() => setPermissionDismissed(true)}
          />
        ) : null}
        {locationNoticeReason ? (
          <LocationUnavailableCard
            reason={locationNoticeReason}
            onOpenSettings={
              locationNoticeReason === 'denied' && !location.canAskAgain
                ? () => void Linking.openSettings()
                : undefined
            }
            onDismiss={() => setLocationNoticeDismissed(true)}
          />
        ) : null}
        {showApproximateNotice ? (
          <LocationUnavailableCard
            reason="approximate"
            onOpenSettings={() => void Linking.openSettings()}
            onDismiss={() => setApproximateNoticeDismissed(true)}
          />
        ) : null}
        {showSpotGone ? (
          <SpotGoneCard
            nearestMeters={nearestOther?.distanceMeters ?? null}
            onOpenNearest={() => {
              if (!nearestOther) return;
              selectSpot(nearestOther.id);
              moveCamera({
                ...nearestOther.at,
                zoom: Math.max(viewZoom ?? LOCATED_ZOOM, LOCATED_ZOOM),
              });
            }}
            onDismiss={() => setSpotGoneIn(null)}
          />
        ) : null}
        {commonFailure ? (
          <DiscoveryErrorCard
            key="common"
            message={t(discoveryFailureCopyKey(commonFailure, 'map.list.error'))}
            onRetry={retryFailed}
          />
        ) : null}
        {communityFailure && communityFailure !== commonFailure ? (
          <DiscoveryErrorCard
            key="community"
            message={t(discoveryFailureCopyKey(communityFailure, 'map.community.loadError'))}
            retryAccessibilityLabel={t('map.community.retryA11y')}
            onRetry={communityLoad.retry}
          />
        ) : null}
        {spotsRefreshFailed || municipalRefreshFailed ? (
          <MapRefreshFailedCard onRetry={retryRefresh} />
        ) : null}
        {viewLimited && policy.data ? (
          <ViewLimitCard
            level={policy.data.currentLevel}
            limit={policy.data.dailyViewLimit}
            onLevelUp={() => router.push('/(main)/impact')}
          />
        ) : null}
      </Animated.View>
      {listShown ? <MapListTopEdge /> : null}

      {!sheetOpen && !showRecommendations ? (
        <View
          style={[styles.buttons, { bottom: buttonsBottom }]}
          pointerEvents="box-none"
          testID="map-locate-column"
          onLayout={listButton.onRowLayout}
        >
          {mapFailed ? null : (
            <MapListToggle
              open={listOpen}
              fits={listButton.fits}
              onPress={() => setListOpen((open) => !open)}
            />
          )}
          <IconButton
            icon="crosshairs-gps"
            size={BUTTONS_HEIGHT}
            variant="surface"
            elevated
            // Also while the first position is on its way.
            busy={
              locating ||
              (location.status === 'granted' && location.position === null && location.error == null)
            }
            accessibilityLabel={t('share.location.useMyLocation')}
            onPress={() => void locate()}
          />
        </View>
      ) : null}

      <MapAreaStatusSheet
        visible={showEmptyCard}
        radiusLabel={radiusLabel}
        lastRefreshedAt={nearby.dataUpdatedAt ? new Date(nearby.dataUpdatedAt) : null}
        onShare={() => openShareSheet('map-empty-cta')}
        wider={widerSearch}
        onSearchWider={searchWider}
        onShowCity={noCityNear ? showCoveredCity : undefined}
        onReach={setAreaStatusReach}
        closeOnBack={focused}
        dismissed={areaStatus.dismissed}
        onDismiss={areaStatus.dismiss}
      />

      {showRecommendations && assistant.destination ? (
        <RecommendationsSheet
          destination={assistant.destination}
          recommendations={assistant.recommendations}
          selectedCandidateId={assistant.candidateId}
          onSelectCandidate={onSelectRecommendation}
          onChangeDestination={() => assistant.openSearch()}
          onClearDestination={() => {
            clearSelection();
            assistant.clearDestination();
          }}
          suppressed={sheetOpen}
          closeOnBack={focused}
          parkHereEnabled={
            activeParkingSession.data?.status !== 'ACTIVE' && !activeParkingSession.isPending
          }
        />
      ) : null}

      <SpotSheet
        key={`spot-${sheetOpening}`}
        spot={selectedSpot}
        distanceMeters={selectedDistance}
        onClose={() => setSelectedSpotId(null)}
        onClaimed={() => {
          setSelectedSpotId(null);
          setSpotGoneIn(null);
        }}
        closeOnBack={focused}
        onOpenDetail={(spotId) => {
          setSelectedSpotId(null);
          router.push({ pathname: '/(main)/spots/[id]', params: { id: spotId } });
        }}
      />

      {municipalDiscovery ? (
        <MunicipalFacilitySheet
          key={`facility-${sheetOpening}`}
          facility={selectedMunicipal}
          distanceMeters={selectedMunicipalDistance}
          freshnessClock={municipalFreshnessClock}
          onClose={() => setSelectedMunicipalId(null)}
          closeOnBack={focused}
          parkHereEnabled={
            Boolean(activeParkingSession.data?.status !== 'ACTIVE') &&
            !activeParkingSession.isPending
          }
          onOpenDetail={(facilityId) => {
            trackProductEvent('facility_detail_opened', { selectionOrigin: 'map' });
            setSelectedMunicipalId(null);
            router.push({
              pathname: '/(main)/facilities/[id]',
              params: {
                id: facilityId,
                ...(selectedMunicipalDistance != null
                  ? { distanceMeters: String(Math.round(selectedMunicipalDistance)) }
                  : {}),
              },
            });
          }}
        />
      ) : null}

      {municipalDiscovery ? (
        <MunicipalFilterSheet
          visible={municipalFilterSheetOpen}
          onClose={() => setMunicipalFilterSheetOpen(false)}
          filters={municipalFilters}
          onLayerEnabledChange={onLayerEnabledChange}
          onSourceChange={setMunicipalSource}
          onOccupancyChange={setMunicipalOccupancy}
          onRadiusChange={setMunicipalRadiusMeters}
          onReset={resetMunicipalFilters}
        />
      ) : null}

      {spaEnabled ? (
        <DestinationSearchSheet
          open={assistant.searchOpen}
          onClose={() => assistant.closeSearch()}
          onSelect={(item) => assistant.confirmDestination(item)}
          near={viewCenter}
        />
      ) : null}

      <MorningPromptModal
        // The return outcome comes first, also over a prompt already open or about to open (#780).
        visible={promptVisible && !showReturnOutcome}
        defaultTime={
          smartReturn.data?.defaultReturnTime ??
          (smartReturn.data?.todayExpectedReturnAt
            ? formatClock(smartReturn.data.todayExpectedReturnAt)
            : '18:00')
        }
        submitting={
          smartReturnMutations.leftByCar.isPending || smartReturnMutations.notByCar.isPending
        }
        // Marked as shown only once the answer is saved; the modal shows a failure (#682).
        onYes={(hours, minutes) =>
          smartReturnMutations.leftByCar.mutateAsync(todayAt(hours, minutes)).then(dismissPrompt)
        }
        onNo={() => smartReturnMutations.notByCar.mutateAsync().then(dismissPrompt)}
        onDismiss={dismissPrompt}
      />
    </View>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1 },
  map: { position: 'absolute', top: 0, left: 0, right: 0, bottom: 0 },
  topOverlay: { position: 'absolute', left: 12, right: 12, maxWidth: PAGE_MAX_WIDTH, gap: 8 },
  municipalChrome: { gap: 8 },
  entries: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
  buttons: { position: 'absolute', right: 14, flexDirection: 'row', alignItems: 'center', gap: 10 },
});
