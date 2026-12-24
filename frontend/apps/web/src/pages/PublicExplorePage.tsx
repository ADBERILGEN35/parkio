import { isParkioApiError } from '@parkio/api-client';
import type { MunicipalFacility } from '@parkio/types';
import { cn, Icon, MapSearchSkeleton } from '@parkio/ui';
import { haversineMeters, isValidLatLng } from '@parkio/geo';
import { useQuery } from '@tanstack/react-query';
import { lazy, Suspense, useCallback, useEffect, useId, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Link, useNavigate } from 'react-router-dom';
import { useParkioSdk } from '@/app/AppRuntimeContext';
import { usePublicAuthState } from '@/auth/usePublicAuthState';
import { useRequireAuth } from '@/components/auth/useRequireAuth';
import { BrandMark } from '@/components/brand/BrandMark';
import { PlaceSearch } from '@/components/map/PlaceSearch';
import { SelectedMunicipalFacilityPreview } from '@/components/map/SelectedMunicipalFacilityPreview';
import { HelpMenu } from '@/components/product/HelpMenu';
import {
  APPROXIMATE_POSITION_METERS,
  DEFAULT_MAP_CENTER,
  DEFAULT_MAP_ZOOM,
  DEFAULT_PICKER_ZOOM,
  LOCATED_ZOOM,
  type LatLng,
} from '@/components/map/mapConfig';
import {
  acquireBrowserPosition,
  type BrowserGeolocationFailure,
} from '@/components/parking/acquireBrowserPosition';
import { frontendConfig } from '@/config/env';
import { carParkName, carParkSelectedText } from '@/lib/carParkKind';
import { withFailedStylesheets } from '@/lib/chunkReload';
import { outsideCoveredCities } from '@/lib/coveredCities';
import { focusIsLost } from '@/lib/focusIsLost';
import { GEOCODING_FETCH_LIMIT, type GeocodeResult } from '@/lib/geocoding';
import {
  publicExploreAnswerTime,
  toMunicipalFacilityFromPublicExplore,
} from '@/lib/publicExploreFacilityAdapter';
import { PUBLIC_EXPLORE_LIMIT, PUBLIC_EXPLORE_RADIUS_METERS } from '@/lib/publicExploreScope';
import { municipalOccupancyText } from '@/lib/municipalOccupancyText';
import { hasFacilityPage } from '@/lib/roadsideInventory';
import { useAreaSearchOffer } from '@/lib/useAreaSearchOffer';
import { useDiscoveryClock } from '@/lib/useDiscoveryClock';
import { DESKTOP_QUERY, useMediaQuery } from '@/lib/useMediaQuery';
import { useVisibleMapCenter } from '@/lib/useVisibleMapCenter';
import { PUBLIC_AUTOCOMPLETE_DEBOUNCE_MS } from '@/lib/usePlaceAutocomplete';
import { usePreviewFocus } from '@/lib/usePreviewFocus';
import { AUTH_LIFECYCLE_DESTINATIONS, getRoutePath } from '@/routing/route-manifest';

const NearbySpotsMap = lazy(
  withFailedStylesheets(() =>
    import('@/components/map/NearbySpotsMap').then((m) => ({ default: m.NearbySpotsMap })),
  ),
);

/** CL-F20: one automatic retry after a failed public query; after that the visitor retries. */
const PUBLIC_EXPLORE_QUERY_RETRIES = 1;
/** How often an open page asks again, as the phone app does; TanStack Query pauses it in a hidden tab. */
const PUBLIC_EXPLORE_REFRESH_MS = 60_000;

/** Destination framing: enough context for nearby municipal markers without over-zoom. */
const DESTINATION_ZOOM = DEFAULT_PICKER_ZOOM;
/** Only a browser without the service is to blame for it: a position can come at the next press. */
const GEO_FEEDBACK_KEYS = {
  denied: 'map:geoDenied',
  unsupported: 'map:geoUnavailable',
  timeout: 'map:geoFailed',
  unavailable: 'map:geoFailed',
} as const satisfies Record<BrowserGeolocationFailure, string>;
/** The markers of a map whose style never loaded: none (stable, so the map's memoised layers do not churn). */
const NO_MAP_FACILITIES: MunicipalFacility[] = [];

interface SelectedDestination {
  id: string;
  label: string;
  lat: number;
  lng: number;
  /** Set for a car park that was found by its name. */
  facilityId?: string | null;
}

/**
 * Anonymous public product surface — same MapLibre product map as authenticated
 * {@link MapPage}, reviewed municipal public data (provider-agnostic DTO), detail/actions via AuthGate.
 * Access boundary: docs/architecture/public-explore-access-boundary.md (preview anonymous;
 * full detail AuthGate is intended, not a regression).
 *
 * Distance ownership: only {@link userLocation} (successful browser geolocation)
 * may drive preview distance. {@link discoveryOrigin} is for API scope/map framing
 * and must never be treated as the visitor's position.
 * {@link selectedDestination} is the searched place and must never become userLocation.
 *
 * Locate rule: pressing locate clears selectedDestination and rediscovers around user, unless the
 * visitor has searched elsewhere before the position came.
 *
 * Area rule: moving the map requests nothing. It offers "search this area", and only that button
 * moves the search, with the same limits, to the middle of the map; it clears selectedDestination too.
 *
 * Marker semantics (preserved): municipal = green parking pin; community blue P only
 * when authenticated (public payload is aggregate-only — no anonymous precise pins).
 *
 * Count invariant: displayed visible count == renderable green marker count.
 *
 * Failures (CL-F20): the map and search stay when the public query fails. An alert explains it and
 * offers a retry. After a failed refresh the car parks stay too, and the alert says they may be old.
 * When the map style never loads, the facilities are listed instead, under an alert.
 */
export function PublicExplorePage() {
  const { publicExploreApi, publicGeocodingApi } = useParkioSdk();
  const { t } = useTranslation(['explore', 'navigation', 'map']);
  const navigate = useNavigate();
  const { requireAuth, authGate } = useRequireAuth();
  const publicAuth = usePublicAuthState();
  // Ages cached live occupancy on the markers and the preview (#669).
  const nowMs = useDiscoveryClock();
  const [selectedId, setSelectedId] = useState<string | null>(null);
  // On a desktop the preview opens on the left and covers none of the map controls.
  const isDesktop = useMediaQuery(DESKTOP_QUERY);
  const [mapCenter, setMapCenter] = useState<LatLng>(DEFAULT_MAP_CENTER);
  const [mapZoom, setMapZoom] = useState(DEFAULT_MAP_ZOOM);
  // Bumped by each successful locate: the map returns to the user and is framed again even when
  // the position is the one it already had and the user has only panned away.
  const [recenterRequest, setRecenterRequest] = useState(0);
  // Place search prefers the area the user is looking at, wherever they panned the map (#811).
  const { visibleCenter, onViewCenterChange } = useVisibleMapCenter(mapCenter);
  /** API discovery / map framing origin (defaults to Konak; not user position). */
  const [discoveryOrigin, setDiscoveryOrigin] = useState<LatLng>(DEFAULT_MAP_CENTER);
  /** Real browser geolocation only — null until locate succeeds. */
  const [userLocation, setUserLocation] = useState<LatLng | null>(null);
  /** The zoom for that position: a street, or the city when the position is only approximate. */
  const [userLocationZoom, setUserLocationZoom] = useState(LOCATED_ZOOM);
  /** Searched destination — independent of userLocation. */
  const [selectedDestination, setSelectedDestination] = useState<SelectedDestination | null>(
    null,
  );
  /** Remount search when locate clears destination so the field resets. */
  const [searchResetKey, setSearchResetKey] = useState(0);
  const [locating, setLocating] = useState(false);
  /**
   * Only the last question counts, as on /map: a chosen destination, "search this area" and the next
   * press of locate raise the number, and a position asked for before that moves nothing any more.
   */
  const questionRef = useRef(0);
  /** The visitor has gone to the search field, typed or searched since they pressed locate: that comes after it. */
  const fieldUsedRef = useRef(false);
  const noteFieldUse = () => {
    fieldUsedRef.current = true;
  };
  /** CL-F20: the map style has not loaded, so the facilities are listed instead. */
  const [mapUnavailable, setMapUnavailable] = useState(false);
  /** Where the map shows its own notices and its "load again" button: below the search, not under it. */
  const [mapNoticeTarget, setMapNoticeTarget] = useState<HTMLElement | null>(null);
  const listHeadingId = useId();
  const mapUnavailableTitleId = useId();
  /**
   * CL-F20: the outcome of the last Retry the user pressed, with the update time of the data or error
   * it produced. It is announced only while the page still shows that outcome, so a later load never
   * repeats it (review R2-N3). `revision` is the search it belongs to.
   */
  const [retryOutcome, setRetryOutcome] = useState<{
    kind: 'succeeded' | 'failed';
    at: number;
    revision: string;
  } | null>(null);
  /**
   * CL-F20: incremented when a Retry the user pressed succeeds, or the map loads after all; the
   * results then take the focus. A failed Retry requests nothing, so a later, unrelated load cannot
   * move the focus (review R2-N2).
   */
  const [resultsFocusRequest, setResultsFocusRequest] = useState(0);
  /** "Search this area" was pressed: the button goes, and the results it brings take the focus. */
  const areaSearchPendingRef = useRef(false);
  const summaryRef = useRef<HTMLDivElement>(null);
  const emptyStatusRef = useRef<HTMLParagraphElement>(null);
  const retryRef = useRef<HTMLButtonElement | null>(null);
  /** A refresh can take the alert away under a focused Retry button: the results then take the focus. */
  const attachRetry = useCallback((button: HTMLButtonElement) => {
    retryRef.current = button;
    return () => {
      retryRef.current = null;
      if (document.activeElement === button) setResultsFocusRequest((count) => count + 1);
    };
  }, []);
  const listFallbackRef = useRef<HTMLElement>(null);
  /** The search and discovery stack over the top of the map: framing and fanned markers stay below it. */
  const topOverlayRef = useRef<HTMLDivElement>(null);
  const [locationFeedback, setLocationFeedback] = useState<string | null>(null);
  /** Autocomplete open — hide competing discovery chrome (presentation only). */
  const [searchInteractionActive, setSearchInteractionActive] = useState(false);

  const publicSearchFn = useCallback(
    (query: string, signal: AbortSignal, near?: LatLng | null) =>
      publicGeocodingApi.searchPlacesResponse(query, GEOCODING_FETCH_LIMIT, signal, near),
    [publicGeocodingApi],
  );

  const query = useQuery({
    queryKey: [
      'public-explore',
      'facilities',
      discoveryOrigin.lat,
      discoveryOrigin.lng,
      PUBLIC_EXPLORE_RADIUS_METERS,
      PUBLIC_EXPLORE_LIMIT,
    ],
    queryFn: ({ client, queryKey, signal }) =>
      publicExploreApi.list({
        lat: discoveryOrigin.lat,
        lng: discoveryOrigin.lng,
        radiusMeters: PUBLIC_EXPLORE_RADIUS_METERS,
        limit: PUBLIC_EXPLORE_LIMIT,
        again: client.getQueryData(queryKey) !== undefined,
        signal,
      }),
    enabled: frontendConfig.features.publicExplore,
    staleTime: 30_000,
    refetchInterval: PUBLIC_EXPLORE_REFRESH_MS,
    retry: PUBLIC_EXPLORE_QUERY_RETRIES,
  });

  const answerTime = publicExploreAnswerTime(query.dataUpdatedAt, query.data?.generatedAt);
  const freshnessClock = useMemo(() => ({ nowMs, receivedAtMs: answerTime }), [nowMs, answerTime]);

  /** Only facilities with usable coordinates may count or render as green pins. */
  const municipalFacilities = useMemo(
    () =>
      (query.data?.facilities ?? [])
        .slice(0, PUBLIC_EXPLORE_LIMIT)
        .map(toMunicipalFacilityFromPublicExplore)
        .filter((facility) => isValidLatLng(facility.latitude, facility.longitude)),
    [query.data],
  );
  const municipalHiddenCount = query.data?.municipalHiddenCount ?? 0;
  const communitySpotCountInScope = query.data?.communitySpotCountInScope ?? null;
  const selected =
    municipalFacilities.find((facility) => facility.id === selectedId) ?? null;
  // A refresh no longer holds the selected car park: its card is gone, and so is the selection, which
  // keeps the map's buttons away on a phone.
  if (selectedId !== null && selected === null && query.data !== undefined) setSelectedId(null);
  const clearSelection = useCallback(() => setSelectedId(null), []);
  const resultsTop = useCallback(() => summaryRef.current ?? emptyStatusRef.current ?? listFallbackRef.current, []);
  const { pageRef, previewRef, attachPreview, rememberKeyboardPress, moveFocusToPreview, closePreview } = usePreviewFocus({
    cardKey: selected?.id ?? null,
    onClose: clearSelection,
    fallback: resultsTop,
  });
  const selectFacility = useCallback(
    (id: string | null) => {
      setSelectedId(id);
      if (id !== null) moveFocusToPreview();
      // The card scrolls in a low window: for the next car park it starts at the title again.
      const card = previewRef.current?.firstElementChild;
      if (card) card.scrollTop = 0;
    },
    [moveFocusToPreview, previewRef],
  );
  const selectedDistanceMeters =
    selected && userLocation
      ? haversineMeters(userLocation, {
          lat: selected.latitude,
          lng: selected.longitude,
        })
      : null;

  // A car park has its own pin, which the flag would cover.
  const destinationMarker = useMemo(
    () =>
      selectedDestination && !municipalFacilities.some(({ id }) => id === selectedDestination.facilityId)
        ? {
            latitude: selectedDestination.lat,
            longitude: selectedDestination.lng,
            label: selectedDestination.label,
          }
        : null,
    [municipalFacilities, selectedDestination],
  );

  // The map frames the first answer to each search. A refresh may bring other car parks, but it must
  // not move the camera away from what the visitor is looking at.
  const searchRevision = `${recenterRequest}:${discoveryOrigin.lat.toFixed(6)},${discoveryOrigin.lng.toFixed(6)}`;
  const [frame, setFrame] = useState<{ revision: string; points: LatLng[] }>({ revision: '', points: [] });
  const searchFramed = frame.revision === searchRevision;
  if (!searchFramed && query.data !== undefined) {
    setFrame({
      revision: searchRevision,
      points: municipalFacilities.map((facility) => ({ lat: facility.latitude, lng: facility.longitude })),
    });
  }

  const { area: searchableArea, onViewSettled } = useAreaSearchOffer(
    discoveryOrigin,
    // The page moves the map twice: to the searched place, then to the frame of an answer with car parks.
    `${searchRevision}:${searchFramed && frame.points.length > 0}`,
    PUBLIC_EXPLORE_RADIUS_METERS,
  );
  const handleViewCenterChange = useCallback(
    (view: LatLng, viewWidthMeters: number, byUser: boolean) => {
      onViewCenterChange(view);
      onViewSettled(view, viewWidthMeters, byUser);
    },
    [onViewCenterChange, onViewSettled],
  );

  const flagOff = !frontendConfig.features.publicExplore;
  const hardUnavailable = flagOff;
  const showMap = frontendConfig.features.publicExplore;
  // Without a connection a new search is neither loading nor answered: it is still pending.
  const discoverySettled = !query.isPending && !query.isFetching;
  /**
   * CL-F20: from the first failure until the query succeeds. In TanStack Query v5 a refetch of a
   * query without data resets it to pending, so isError alone would unmount the alert, and the
   * focused Retry button with it, for as long as the retry runs.
   */
  const queryFailed = query.errorUpdatedAt > query.dataUpdatedAt;
  // Whether the last failure was an answer: the query forgets its error while a retry runs.
  const [serverRefused, setServerRefused] = useState(false);
  if (query.error && serverRefused !== isParkioApiError(query.error)) setServerRefused(!serverRefused);
  // A failed refresh keeps the answer before it: the list stays, and the alert says it may be old.
  const showListFallback = mapUnavailable && query.data !== undefined;
  const listFallbackEmpty = showListFallback && municipalFacilities.length === 0;
  const showEmpty =
    query.data !== undefined && !queryFailed && municipalFacilities.length === 0 && !showListFallback;
  const outsideCities = outsideCoveredCities(discoveryOrigin);
  const emptyText = outsideCities
    ? `${t('map:municipal.emptyTitle')}. ${t('map:municipal.coverage')}`
    : t('explore:emptyMunicipal');
  const retryStatus =
    retryOutcome?.kind === 'succeeded' && query.isSuccess && query.dataUpdatedAt === retryOutcome.at
      ? t('explore:retrySucceeded')
      : retryOutcome?.kind === 'failed' && queryFailed && query.errorUpdatedAt === retryOutcome.at
        ? t('explore:retryFailed')
        : '';
  // The number of car parks, once for each answer. Not where a Retry brought it, which says so itself.
  const answeredByRetry = retryOutcome?.kind === 'succeeded' && retryOutcome.revision === searchRevision;
  const resultsStatus =
    municipalFacilities.length > 0 && !answeredByRetry
      ? t('explore:municipalVisible', { count: municipalFacilities.length })
      : '';

  const retryQuery = () => {
    if (query.isFetching) return;
    setRetryOutcome(null);
    void query.refetch().then((result) => {
      if (result.isSuccess) {
        setRetryOutcome({ kind: 'succeeded', at: result.dataUpdatedAt, revision: searchRevision });
        setResultsFocusRequest((count) => count + 1);
      } else if (result.isError) {
        setRetryOutcome({ kind: 'failed', at: result.errorUpdatedAt, revision: searchRevision });
      }
    });
  };

  useEffect(() => {
    if (resultsFocusRequest === 0) return;
    (listFallbackRef.current ?? summaryRef.current ?? emptyStatusRef.current)?.focus();
  }, [resultsFocusRequest]);

  useEffect(() => {
    if (!areaSearchPendingRef.current || !discoverySettled) return;
    areaSearchPendingRef.current = false;
    if (!focusIsLost()) return;
    (summaryRef.current ?? emptyStatusRef.current ?? retryRef.current)?.focus();
  }, [discoverySettled, discoveryOrigin]);

  const openContributeGate = useCallback(() => {
    if (requireAuth('/upload', 'contribute')) {
      navigate('/upload');
    }
  }, [navigate, requireAuth]);

  const clearDestination = useCallback(() => {
    // Text without a chosen place was not searched, so deleting it does not move the search.
    if (!selectedDestination) return;
    setSelectedDestination(null);
    setSelectedId(null);
    if (userLocation) {
      setDiscoveryOrigin(userLocation);
      setMapCenter(userLocation);
      setMapZoom(userLocationZoom);
    } else {
      setDiscoveryOrigin(DEFAULT_MAP_CENTER);
      setMapCenter(DEFAULT_MAP_CENTER);
      setMapZoom(DEFAULT_MAP_ZOOM);
    }
  }, [selectedDestination, userLocation, userLocationZoom]);

  const selectDestination = useCallback((result: GeocodeResult, byKey: boolean) => {
    const { facilityId } = result;
    const next: SelectedDestination = {
      id: result.id,
      label: result.primary,
      lat: result.lat,
      lng: result.lng,
      facilityId,
    };
    questionRef.current += 1;
    // Never assign destination coordinates to userLocation.
    setSelectedDestination(next);
    setDiscoveryOrigin({ lat: next.lat, lng: next.lng });
    setMapCenter({ lat: next.lat, lng: next.lng });
    setMapZoom(DESTINATION_ZOOM);
    setSelectedId(facilityId ?? null);
    // The card is what was asked for, and on a phone the keyboard of the field would cover it. After a press on the
    // suggestion the field is not the way back either: that keyboard would open again.
    if (facilityId) moveFocusToPreview(byKey ? (document.activeElement as HTMLElement | null) : null, true);
    setLocationFeedback(null);
  }, [moveFocusToPreview]);

  const searchArea = (next: LatLng) => {
    areaSearchPendingRef.current = true;
    questionRef.current += 1;
    // The results are for the area on the map now, not for the place searched before.
    setSelectedDestination(null);
    setSearchResetKey((key) => key + 1);
    setMapCenter(next);
    setDiscoveryOrigin(next);
    setSelectedId(null);
    setLocationFeedback(null);
  };

  const searchThisArea = () => {
    if (!searchableArea) return;
    searchArea({
      lat: Number(searchableArea.lat.toFixed(6)),
      lng: Number(searchableArea.lng.toFixed(6)),
    });
  };

  /** From a place without car park data to a city that has it. */
  const showCoveredCity = () => {
    searchArea(DEFAULT_MAP_CENTER);
    setMapZoom(DEFAULT_MAP_ZOOM);
    setRecenterRequest((request) => request + 1);
  };

  const locate = useCallback(async () => {
    const question = ++questionRef.current;
    fieldUsedRef.current = false;
    setLocating(true);
    setLocationFeedback(null);
    const result = await acquireBrowserPosition({
      enableHighAccuracy: false,
      timeout: 10_000,
      maximumAge: 0,
    });
    setLocating(false);
    if (question !== questionRef.current) return;
    if (!result.ok) {
      setLocationFeedback(t(GEO_FEEDBACK_KEYS[result.reason]));
      return;
    }
    const next: LatLng = {
      lat: Number(result.latitude.toFixed(6)),
      lng: Number(result.longitude.toFixed(6)),
    };
    const approximate = result.accuracy > APPROXIMATE_POSITION_METERS;
    const zoom = approximate ? DEFAULT_MAP_ZOOM : LOCATED_ZOOM;
    if (approximate) setLocationFeedback(t('map:geoApproximate'));
    // Locate means "parking around me" — clear any active destination.
    setSelectedDestination(null);
    if (!fieldUsedRef.current) setSearchResetKey((key) => key + 1);
    setUserLocation(next);
    setUserLocationZoom(zoom);
    setMapCenter(next);
    setMapZoom(zoom);
    setRecenterRequest((request) => request + 1);
    setDiscoveryOrigin(next);
    setSelectedId(null);
  }, [t]);

  return (
    <div
      ref={pageRef}
      onClickCapture={rememberKeyboardPress}
      className="relative h-dvh overflow-hidden bg-background text-on-background"
      data-testid="public-explore-product"
    >
      {/* Product-family top chrome (AppShell DesktopNav visual language). */}
      {/* On a phone the header and the map start below the offline banner's room (OfflineBanner). */}
      <header className="absolute inset-x-0 top-[var(--parkio-offline-inset,0px)] z-50 h-[var(--parkio-desktop-nav-height)] md:top-0 border-b border-outline-variant/20 bg-surface/70 shadow-sm backdrop-blur-xl">
        <div className="mx-auto flex h-full max-w-7xl items-center justify-between gap-sm px-md">
          <Link
            to="/explore"
            className="flex shrink-0 items-center gap-xs text-headline-md font-bold text-primary no-underline"
            aria-label={t('navigation:homeAria')}
          >
            <BrandMark size={28} className="select-none" />
            {/* With enlarged text the name would push the way to sign in out of a phone's window. */}
            <span className="tight:hidden">{t('navigation:brand')}</span>
          </Link>
          <div className="flex items-center gap-sm">
            <HelpMenu />
            {/* A signed-in tab can be here too: a direct load restores the session (#811), and a
                restore can succeed after the waiting page sent the tab here (#739). It gets the way
                into the app. While the load's restore runs, neither link shows. */}
            {publicAuth === 'restoring' ? null : (
              <Link
                to={
                  publicAuth === 'signed-in'
                    ? getRoutePath(AUTH_LIFECYCLE_DESTINATIONS.authenticatedDefault)
                    : '/login'
                }
                className="rounded-full px-md py-sm text-label-md font-semibold text-primary hover:bg-primary/10"
              >
                {publicAuth === 'signed-in' ? t('explore:goToMap') : t('explore:signIn')}
              </Link>
            )}
          </div>
        </div>
      </header>

      <main className="absolute inset-x-0 bottom-0 top-[calc(var(--parkio-desktop-nav-height)+var(--parkio-offline-inset,0px))] z-0 overflow-hidden md:top-[var(--parkio-desktop-nav-height)]">
        <h1 className="sr-only">{t('explore:title')}</h1>
        {hardUnavailable ? (
          <div className="flex h-full items-center justify-center p-lg">
            <div
              role="status"
              className="max-w-lg rounded-3xl border border-outline-variant/30 bg-surface-container-low p-lg"
            >
              <h2 className="m-0 text-title-lg text-on-surface">{t('explore:unavailableTitle')}</h2>
              <p className="m-0 mt-xs text-body-md text-on-surface-variant">
                {t('explore:unavailableBody')}
              </p>
            </div>
          </div>
        ) : null}

        {showMap ? (
          <>
            <div
              ref={topOverlayRef}
              className={cn(
                'pointer-events-none absolute inset-x-0 top-0 z-30 flex flex-col items-stretch gap-sm px-md pt-md md:max-w-[27.5rem] md:items-start',
                // Scrolls where the list or enlarged text leaves the share button no room. Not while the
                // reader searches: the suggestions hang below the field and would be cut off.
                !searchInteractionActive &&
                  (showListFallback
                    ? 'max-h-full overflow-y-auto pb-md'
                    : 'tight:max-h-full tight:overflow-y-auto [@media(max-height:19.99rem)]:max-h-full [@media(max-height:19.99rem)]:overflow-y-auto'),
              )}
            >
              <div
                onFocus={noteFieldUse}
                onInput={noteFieldUse}
                onSubmit={noteFieldUse}
                data-testid="public-explore-destination-search"
                className="pointer-events-auto w-full max-w-full rounded-2xl bg-surface-container-lowest/95 p-sm shadow-sm ring-1 ring-outline-variant/25 backdrop-blur-sm md:w-[25rem]"
              >
                <PlaceSearch
                  key={searchResetKey}
                  compact
                  label={t('explore:destinationSearchLabel')}
                  placeholder={t('explore:destinationSearchPlaceholder')}
                  searchFn={publicSearchFn}
                  debounceMs={PUBLIC_AUTOCOMPLETE_DEBOUNCE_MS}
                  retry={false}
                  near={visibleCenter}
                  questionRef={questionRef}
                  showClear
                  clearLabel={t('explore:destinationSearchClear')}
                  onSelect={selectDestination}
                  onClear={clearDestination}
                  onInteractionChange={setSearchInteractionActive}
                />
              </div>

              {queryFailed ? (
                <div
                  role="alert"
                  data-testid="public-explore-query-error"
                  className="pointer-events-auto w-full max-w-full rounded-2xl bg-surface-container-lowest/95 p-md shadow-sm ring-1 ring-outline-variant/25 backdrop-blur-sm md:w-[25rem]"
                >
                  {query.data === undefined ? (
                    <>
                      <h2 className="m-0 text-title-sm font-semibold text-on-surface">
                        {t('explore:unavailableTitle')}
                      </h2>
                      <p className="m-0 mt-xs text-body-sm text-on-surface-variant">
                        {t(serverRefused ? 'explore:queryErrorServer' : 'explore:queryErrorBody')}
                      </p>
                    </>
                  ) : (
                    <p className="m-0 text-body-sm text-on-surface">{t('map:discovery.refreshFailed')}</p>
                  )}
                  {/* aria-disabled, not disabled: a disabled button would drop the keyboard focus. */}
                  <button
                    ref={attachRetry}
                    type="button"
                    data-testid="public-explore-retry"
                    onClick={retryQuery}
                    aria-disabled={query.isFetching || undefined}
                    aria-busy={query.isFetching || undefined}
                    className="mt-sm inline-flex min-h-11 items-center gap-xs rounded-full bg-primary px-md py-sm text-label-md font-semibold text-on-primary transition-colors hover:bg-primary/90 focus:outline-none focus-visible:ring-2 focus-visible:ring-primary focus-visible:ring-offset-2 aria-disabled:cursor-progress aria-disabled:opacity-60"
                  >
                    <Icon
                      name="refresh"
                      className={`text-[1.125rem] leading-none${query.isFetching ? ' motion-safe:animate-spin' : ''}`}
                    />
                    {t('explore:retry')}
                  </button>
                </div>
              ) : null}
              <p role="status" data-testid="public-explore-retry-status" className="sr-only">
                {retryStatus}
              </p>
              <p role="status" data-testid="public-explore-results-status" className="sr-only">
                {resultsStatus}
              </p>

              <div
                ref={setMapNoticeTarget}
                className={cn(
                  'pointer-events-auto w-full empty:hidden md:w-[25rem]',
                  searchInteractionActive && 'hidden',
                )}
              />

              {/* Discovery chrome — suppressed while autocomplete is actively open. */}
              {!searchInteractionActive ? (
                <>
              {/* Coherent discovery stack — visible count + optional membership teasers. */}
              {municipalFacilities.length > 0 ? (
                <div
                  ref={summaryRef}
                  tabIndex={-1}
                  data-testid="public-explore-discovery-summary"
                  className="pointer-events-auto inline-flex max-w-full flex-col gap-1.5 rounded-2xl focus:outline-none focus-visible:ring-2 focus-visible:ring-primary"
                >
                  <div className="inline-flex max-w-full items-center gap-1.5 tight:flex-wrap rounded-2xl bg-surface-container-lowest/95 px-md py-sm text-label-md text-on-surface shadow-sm ring-1 ring-outline-variant/25 backdrop-blur-sm">
                    <Icon
                      name="garage"
                      className="shrink-0 text-[1.125rem] leading-none text-secondary"
                    />
                    <span className="min-w-0 truncate font-medium tight:whitespace-normal">
                      {t('explore:municipalVisible', { count: municipalFacilities.length })}
                    </span>
                    {municipalHiddenCount > 0 ? (
                      <>
                        <span
                          className="shrink-0 text-on-surface-variant/70"
                          aria-hidden="true"
                        >
                          •
                        </span>
                        <button
                          type="button"
                          data-testid="municipal-hidden-teaser"
                          onClick={() => {
                            requireAuth('/map', 'municipalMore');
                          }}
                          className="min-h-6 shrink-0 rounded-full px-1.5 py-0.5 font-semibold text-secondary transition-colors hover:bg-secondary/15 focus:outline-none focus-visible:ring-2 focus-visible:ring-secondary"
                        >
                          {t('explore:municipalMore', { count: municipalHiddenCount })}
                        </button>
                      </>
                    ) : null}
                  </div>
                  {communitySpotCountInScope != null && communitySpotCountInScope >= 3 ? (
                    <button
                      type="button"
                      data-testid="community-aggregate-teaser"
                      onClick={() => {
                        requireAuth('/map', 'community');
                      }}
                      className="inline-flex max-w-full items-center gap-xs self-start rounded-2xl bg-surface-container-lowest/95 px-md py-sm text-label-md font-medium text-tertiary shadow-sm ring-1 ring-outline-variant/25 backdrop-blur-sm transition-colors hover:bg-tertiary/10 focus:outline-none focus-visible:ring-2 focus-visible:ring-tertiary"
                    >
                      <Icon name="groups" className="shrink-0 text-[1.125rem] leading-none" />
                      <span className="min-w-0 truncate tight:whitespace-normal">
                        {t('explore:communityCount', { count: communitySpotCountInScope })}
                      </span>
                    </button>
                  ) : null}
                </div>
              ) : null}
              {query.isPending && !queryFailed ? (
                <p
                  role="status"
                  data-testid="public-explore-loading"
                  className="pointer-events-none m-0 inline-flex max-w-full items-center gap-1.5 self-start rounded-2xl bg-surface-container-lowest/95 px-md py-sm text-label-md font-medium text-on-surface shadow-sm ring-1 ring-outline-variant/25 backdrop-blur-sm"
                >
                  <Icon
                    name="progress_activity"
                    className="shrink-0 text-[1.125rem] leading-none text-secondary motion-safe:animate-spin"
                  />
                  {t('explore:loading')}
                </p>
              ) : null}
              {searchableArea && !mapUnavailable ? (
                <button
                  type="button"
                  data-testid="public-explore-search-area"
                  onClick={searchThisArea}
                  className="pointer-events-auto inline-flex h-11 shrink-0 items-center gap-xs self-start rounded-full bg-surface-container-lowest px-md text-label-md font-semibold text-on-surface shadow-lg transition-colors hover:bg-surface-container focus:outline-none focus-visible:ring-2 focus-visible:ring-primary focus-visible:ring-offset-2"
                >
                  <Icon name="travel_explore" className="text-[1.125rem] leading-none text-primary" />
                  {t('map:searchThisArea')}
                </button>
              ) : null}
              {locationFeedback ? (
                <p
                  role="status"
                  data-testid="public-explore-location-feedback"
                  className="pointer-events-none m-0 max-w-md rounded-2xl bg-surface-container-lowest/95 px-md py-sm text-label-sm text-on-surface-variant shadow-sm"
                >
                  {locationFeedback}
                </p>
              ) : null}
              {showEmpty ? (
                <p
                  ref={emptyStatusRef}
                  tabIndex={-1}
                  role="status"
                  data-testid="public-explore-empty"
                  className="pointer-events-none m-0 max-w-md rounded-2xl bg-surface-container-lowest/95 px-md py-sm text-label-sm text-on-surface-variant shadow-sm focus:outline-none focus-visible:ring-2 focus-visible:ring-primary"
                >
                  {emptyText}
                </p>
              ) : null}
              {showListFallback ? (
                <section
                  ref={listFallbackRef}
                  tabIndex={-1}
                  aria-labelledby={listFallbackEmpty ? mapUnavailableTitleId : listHeadingId}
                  data-testid="public-explore-list-fallback"
                  className="pointer-events-auto w-full max-w-full rounded-2xl bg-surface-container-lowest/95 p-md shadow-sm ring-1 ring-outline-variant/25 backdrop-blur-sm focus:outline-none focus-visible:ring-2 focus-visible:ring-primary md:w-[25rem]"
                >
                  <div role="alert" data-testid="public-explore-map-unavailable">
                    <p id={mapUnavailableTitleId} className="m-0 text-label-md font-semibold text-on-surface">
                      {t('explore:mapUnavailableTitle')}
                    </p>
                    <p className="m-0 mt-0.5 text-label-sm text-on-surface-variant">
                      {listFallbackEmpty ? emptyText : t('explore:mapUnavailableBody')}
                    </p>
                  </div>
                  {listFallbackEmpty ? null : (
                    <>
                      <h2 id={listHeadingId} className="m-0 mt-sm text-label-md font-semibold text-on-surface">
                        {t('explore:listHeading')}
                      </h2>
                      <ul role="list" className="m-0 mt-xs flex max-h-[40vh] list-none flex-col gap-1 overflow-y-auto p-0">
                        {municipalFacilities.map((facility) => (
                          <li key={facility.id}>
                            <button
                              type="button"
                              data-testid="public-explore-list-item"
                              aria-pressed={selectedId === facility.id}
                              onClick={() => selectFacility(facility.id)}
                              className="flex min-h-11 w-full items-center gap-xs rounded-xl px-sm py-xs text-left text-label-md text-on-surface transition-colors hover:bg-secondary/10 focus:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-secondary"
                            >
                              <Icon name="garage" className="shrink-0 text-[1.125rem] leading-none text-secondary" />
                              <span className="flex min-w-0 flex-1 flex-col">
                                <span className="truncate tight:whitespace-normal">
                                  {carParkName(facility, t)}
                                </span>{' '}
                                <span className="text-label-sm text-on-surface-variant">
                                  {municipalOccupancyText(facility, freshnessClock, t).text}
                                </span>
                              </span>
                            </button>
                          </li>
                        ))}
                      </ul>
                    </>
                  )}
                </section>
              ) : null}
              {outsideCities && (showEmpty || listFallbackEmpty) ? (
                <button
                  type="button"
                  onClick={showCoveredCity}
                  className="pointer-events-auto inline-flex h-11 shrink-0 items-center gap-xs self-start rounded-full bg-surface-container-lowest px-md text-label-md font-semibold text-on-surface shadow-lg transition-colors hover:bg-surface-container focus:outline-none focus-visible:ring-2 focus-visible:ring-primary focus-visible:ring-offset-2"
                >
                  <Icon name="travel_explore" className="text-[1.125rem] leading-none text-primary" />
                  {t('map:municipal.showCoveredCity')}
                </button>
              ) : null}
              {/* Contribution discoverability — AuthGate only; registration stays CLOSED. */}
              <button
                type="button"
                data-testid="public-explore-contribute-cta"
                aria-label={t('explore:contributeCtaAria')}
                onClick={openContributeGate}
                className="pointer-events-auto inline-flex max-w-full items-center gap-xs self-start rounded-2xl bg-surface-container-lowest/95 px-md py-sm text-left text-primary shadow-sm ring-1 ring-outline-variant/25 backdrop-blur-sm transition-colors hover:bg-primary/10 focus:outline-none focus-visible:ring-2 focus-visible:ring-primary"
              >
                <Icon name="add_location_alt" className="shrink-0 text-[1.125rem] leading-none" />
                <span className="min-w-0">
                  <span className="block truncate text-label-md font-semibold tight:whitespace-normal">
                    {t('explore:contributeCta')}
                  </span>
                  <span
                    data-testid="public-explore-contribute-support"
                    className="mt-0.5 block truncate text-label-sm font-medium text-on-surface-variant tight:hidden"
                  >
                    {t('explore:contributeSupport')}
                  </span>
                </span>
              </button>
                </>
              ) : null}
            </div>

            <Suspense fallback={<MapSearchSkeleton />}>
              <NearbySpotsMap
                center={mapCenter}
                zoom={mapZoom}
                recenterRequest={recenterRequest}
                spots={[]}
                // While the style has not loaded (CL-F20) the list fallback replaces the map; markers left on the
                // dead map would still take keyboard focus behind that list (WCAG 2.4.11, Asana 1219147334320125).
                municipalFacilities={mapUnavailable ? NO_MAP_FACILITIES : municipalFacilities}
                municipalFreshnessClock={freshnessClock}
                destinationMarker={destinationMarker}
                discoveryFrame={{
                  anchor: discoveryOrigin,
                  points: frame.points,
                  revision: frame.revision,
                  enabled: searchFramed && frame.points.length > 0,
                  // The search around the position keeps that position's zoom, not a street in any case.
                  maxZoom: discoveryOrigin === userLocation ? userLocationZoom : undefined,
                }}
                onPickCenter={() => undefined}
                selectedId={null}
                selectedMunicipalId={selectedId}
                selectionSummary={selected && carParkSelectedText(selected, t)}
                onSelectMunicipalFacility={selectFacility}
                height="100%"
                showFloatingControls={isDesktop || selectedId === null}
                floatingControlsSidebarOpen={false}
                onLocate={() => {
                  void locate();
                }}
                locating={locating}
                ariaLabel={t('explore:mapAria')}
                ariaDescription={t('explore:mapDescription')}
                onStyleUnavailable={() => setMapUnavailable(true)}
                onStyleRecovered={() => {
                  setMapUnavailable(false);
                  if (focusIsLost()) setResultsFocusRequest((count) => count + 1);
                }}
                tileNoticeTarget={mapNoticeTarget}
                fanOutMunicipalMarkers
                topOverlayRef={topOverlayRef}
                onViewCenterChange={handleViewCenterChange}
              />
            </Suspense>

            {selected ? (
              // No higher than the page: in a low window the card scrolls, so that its title and close button stay in reach.
              <div ref={attachPreview} className="pointer-events-none absolute inset-x-0 bottom-0 z-40 flex max-h-full flex-col p-md pb-[max(1rem,env(safe-area-inset-bottom))] tight:max-h-[70%] md:inset-x-auto md:bottom-md md:left-md md:right-auto md:max-h-[calc(100%-32px)] md:w-[23.75rem] md:p-0">
                <SelectedMunicipalFacilityPreview
                  className="thin-scrollbar overflow-y-auto overscroll-contain"
                  facility={selected}
                  distanceMeters={selectedDistanceMeters}
                  freshnessClock={freshnessClock}
                  onClose={() => closePreview()}
                  onViewDetails={() => {
                    // Without a page of its own the signed-in map shows it.
                    requireAuth(hasFacilityPage(selected) ? `/facilities/${selected.id}` : '/map', 'facilityDetail');
                  }}
                />
              </div>
            ) : null}
          </>
        ) : null}
      </main>

      {authGate}
    </div>
  );
}
