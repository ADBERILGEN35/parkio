import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { Linking, StyleSheet, useWindowDimensions, View } from 'react-native';
import { useQuery } from '@tanstack/react-query';
import { useFocusEffect, useRouter } from 'expo-router';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import Animated, { useAnimatedStyle, useSharedValue } from 'react-native-reanimated';
import {
  DEFAULT_MAP_CENTER,
  DEFAULT_MAP_ZOOM,
  LOCATED_ZOOM,
  haversineMeters,
  type LatLng,
} from '@parkio/geo';
import type { GeocodeResult, MunicipalFacility } from '@parkio/types';
import { PAGE_MAX_WIDTH } from '@/components/layout/pageColumn';
import { useNowTick } from '@/components/spots/FreshnessRing';
import { AppText } from '@/components/ui/AppText';
import { Button } from '@/components/ui/Button';
import { Glass } from '@/components/ui/Glass';
import { IconButton } from '@/components/ui/IconButton';
import { SpokenText } from '@/components/ui/Spoken';
import { useNews } from '@/components/ui/announce';
import {
  OPEN_DISCOVERY_REFRESH_MS,
  publicExploreQueryOptions,
} from '@/data/query-options/publicExplore';
import { AuthGate } from '@/features/auth/AuthGate';
import type { AuthGateIntent } from '@/features/auth/authGateIntents';
import {
  discoveryFailureKind,
  failureOf,
  type DiscoveryFailureKind,
} from '@/features/map/discoveryQueryState';
import { MapListFallback } from '@/features/map/MapListFallback';
import { MapListEntry, MapListToggle, useListButtonRoom } from '@/features/map/MapListToggle';
import { MapListTopEdge } from '@/features/map/MapListTopEdge';
import { MapSurface, type MapSurfaceHandle } from '@/features/map/MapSurface';
import { MunicipalFacilitySheet } from '@/features/map/MunicipalFacilitySheet';
import { isFarFromCoveredCities } from '@/features/map/coveredCities';
import { useLocation } from '@/features/map/hooks';
import { LOCATION_FIX_CURRENT_MS } from '@/features/map/locationFreshness';
import { SearchAreaChip } from '@/features/map/SearchAreaChip';
import { searchAreaThresholdMeters } from '@/features/map/searchAreaThreshold';
import { useAnswerReceivedAt } from '@/features/map/useAnswerReceivedAt';
import { useCloseOnBack } from '@/features/map/useCloseOnBack';
import { useGoToMyLocation } from '@/features/map/useGoToMyLocation';
import { useSteadyLoad } from '@/features/map/useSteadyLoad';
import {
  municipalAccessLabels,
  toMapMunicipalMarkers,
  type MunicipalMarkerBuildOptions,
} from '@/features/municipal/municipalMapMarker';
import { municipalOccupancyLabels } from '@/features/municipal/occupancyState';
import { municipalSourceText } from '@/features/municipal/municipalSourceText';
import {
  PUBLIC_EXPLORE_LIMIT,
  PUBLIC_EXPLORE_RADIUS_METERS,
} from '@/features/public-explore/constants';
import {
  buildFitDiscoveryFrame,
  discoveryFrameRevision,
} from '@/features/public-explore/fitDiscoveryFrame';
import { PublicExploreContributeCta } from '@/features/public-explore/PublicExploreContributeCta';
import { PublicExploreSummary } from '@/features/public-explore/PublicExploreSummary';
import { PublicExploreUnavailable } from '@/features/public-explore/PublicExploreUnavailable';
import { isPublicExploreOffError } from '@/features/public-explore/publicExploreAvailability';
import { PublicMapSearchOverlay } from '@/features/public-explore/PublicMapSearchOverlay';
import { toRenderablePublicFacilities } from '@/features/public-explore/renderablePublicFacilities';
import { toMunicipalFacilityFromPublicExplore } from '@/features/public-explore/toMunicipalFacilityFromPublicExplore';
import { selectPublicFacilityForPreview } from '@/features/public-explore/selectPublicFacilityForPreview';
import { useT } from '@/i18n/LocaleProvider';
import { useTheme } from '@/theme/ThemeProvider';

/** Results count as "near you" while their origin is this close to the user's position. */
const NEAR_USER_ORIGIN_METERS = 250;
const LOCATION_FIX_TIMEOUT_MS = 10_000;
/** The buttons over the bottom of the map. */
const BUTTONS_HEIGHT = 48;

/**
 * Anonymous public Explore — municipal facilities from public explore +
 * destination search via public geocoding. Never calls private parking/geocoding.
 */
export function PublicExploreScreen() {
  const theme = useTheme();
  const t = useT();
  const router = useRouter();
  const insets = useSafeAreaInsets();
  const location = useLocation({ refreshOnResume: true, fixTimeoutMs: LOCATION_FIX_TIMEOUT_MS });
  // Screen clock (#669): ages cached live occupancy on the markers and the sheet.
  const nowMs = useNowTick(30_000);
  const mapRef = useRef<MapSurfaceHandle>(null);
  const framedRevisionRef = useRef<string | null>(null);
  // The visitor searched the view they had moved to themselves: the answer leaves the camera there.
  const keepCameraRef = useRef(false);
  const { width: windowWidth } = useWindowDimensions();

  const [mapCenter, setMapCenter] = useState<LatLng>(DEFAULT_MAP_CENTER);
  const [mapZoom, setMapZoom] = useState<number | null>(null);
  const [discoveryOrigin, setDiscoveryOrigin] = useState<LatLng>(DEFAULT_MAP_CENTER);
  const [selectedDestination, setSelectedDestination] = useState<GeocodeResult | null>(null);
  const [gpsAdopted, setGpsAdopted] = useState(false);
  const [searchActive, setSearchActive] = useState(false);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  // Every opening mounts a new sheet, so one hidden under the sign-in gate cannot stay stuck.
  const [sheetOpening, setSheetOpening] = useState(0);
  // Bumped on every map ready: a reloaded map document (theme change, retry) starts empty, so
  // the effects below send everything again. Zero until the first document is ready.
  const [mapRevision, setMapRevision] = useState(0);
  const mapReady = mapRevision > 0;
  // Without a map the car parks show as a list in its place, as on the signed-in map (#683), and so
  // they do for a visitor who asks for the list.
  const [mapFailed, setMapFailed] = useState(false);
  const [listOpen, setListOpen] = useState(false);
  const {
    failed: locateFailed,
    searching: locating,
    clear: endLocate,
    locate: findMe,
  } = useGoToMyLocation(location);
  const [topOverlayHeight, setTopOverlayHeight] = useState(0);
  const listButton = useListButtonRoom(insets.top + 8 + topOverlayHeight);
  // The cards over the top of the map must not hide pins (CSS px equal dp in the WebView); a
  // centred place goes in the free part below them, like the fitted frame.
  const frameTopPadding = insets.top + 8 + topOverlayHeight + 16;
  const centrePaddingRef = useRef({ top: frameTopPadding, bottom: 0 });
  useLayoutEffect(() => {
    centrePaddingRef.current = { top: frameTopPadding, bottom: 0 };
  }, [frameTopPadding]);
  const centreOn = useCallback((target: LatLng, zoom: number) => {
    mapRef.current?.flyTo({ ...target, zoom, padding: centrePaddingRef.current, silent: true });
  }, []);
  // Android Back closes the sheet only while Explore is the screen on top.
  const [focused, setFocused] = useState(true);
  useFocusEffect(
    useCallback(() => {
      setFocused(true);
      setSheetOpening((opening) => opening + 1);
      return () => setFocused(false);
    }, []),
  );
  const [authGate, setAuthGate] = useState<{
    intent: AuthGateIntent;
    facilityId?: string;
  } | null>(null);

  const userLocation = location.position;
  const [prevUserLocation, setPrevUserLocation] = useState(userLocation);

  // Promote granted GPS into discovery origin once — never overwrite an active destination.
  // Adjust during render when location changes (React-recommended alternative to syncing effects).
  if (userLocation !== prevUserLocation) {
    setPrevUserLocation(userLocation);
    if (userLocation && !gpsAdopted && !selectedDestination) {
      setGpsAdopted(true);
      setDiscoveryOrigin(userLocation);
      setMapCenter(userLocation);
    }
  }

  // Once the server says it does not offer Explore, that holds for this visit (#679): a late GPS
  // fix moves the origin, and a new request could only fail again, showing the map in between.
  const [serverOff, setServerOff] = useState(false);
  const exploreQuery = useQuery({
    ...publicExploreQueryOptions({
      lat: discoveryOrigin.lat,
      lng: discoveryOrigin.lng,
      radiusMeters: PUBLIC_EXPLORE_RADIUS_METERS,
      limit: PUBLIC_EXPLORE_LIMIT,
    }),
    enabled: !serverOff,
    // Read the counts again while Explore is on screen (MMAP-13); not behind a pushed screen.
    refetchInterval: focused ? OPEN_DISCOVERY_REFRESH_MS : false,
  });
  const serverOffNow = exploreQuery.data === undefined && isPublicExploreOffError(exploreQuery.error);
  if (serverOffNow && !serverOff) {
    setServerOff(true);
  }

  // Cached occupancy ages from the device time the snapshot arrived (#669).
  const receivedAtMs = useAnswerReceivedAt(exploreQuery);
  const freshnessClock = useMemo(
    () => ({ nowMs, receivedAtMs }),
    [nowMs, receivedAtMs],
  );

  // A read that waits for a connection is neither loading nor an empty area.
  const exploreLoad = useSteadyLoad(exploreQuery, `${discoveryOrigin.lat}/${discoveryOrigin.lng}`);
  const exploreFailure: DiscoveryFailureKind | null = exploreQuery.isError
    ? discoveryFailureKind(exploreQuery.error)
    : failureOf(exploreLoad.state);

  const envelope = exploreQuery.data;
  const municipalHiddenCount = envelope?.municipalHiddenCount ?? 0;
  const communitySpotCountInScope = envelope?.communitySpotCountInScope ?? null;
  void envelope?.municipalTotalInScope;

  const renderable = useMemo(
    () => toRenderablePublicFacilities(envelope?.facilities ?? []),
    [envelope?.facilities],
  );

  const municipalFacilities = useMemo(
    () => renderable.map(toMunicipalFacilityFromPublicExplore),
    [renderable],
  );

  const markerOptions = useMemo<MunicipalMarkerBuildOptions>(
    () => ({
      unnamedLabel: t('map.municipal.unnamed'),
      occupancyLabels: municipalOccupancyLabels(t),
      accessLabels: municipalAccessLabels(t),
      sourceText: (line) => municipalSourceText(line, t),
      clock: freshnessClock,
    }),
    [freshnessClock, t],
  );

  const markers = useMemo(
    () => toMapMunicipalMarkers(municipalFacilities, markerOptions),
    [municipalFacilities, markerOptions],
  );

  const selectedFacility: MunicipalFacility | null = useMemo(
    () => selectPublicFacilityForPreview(renderable, selectedId),
    [renderable, selectedId],
  );

  const selectedDistance = useMemo(() => {
    if (!selectedFacility || !userLocation) return null;
    return haversineMeters(userLocation, {
      lat: selectedFacility.latitude,
      lng: selectedFacility.longitude,
    });
  }, [selectedFacility, userLocation]);

  // Push markers + clear community spots (hard anonymity).
  useEffect(() => {
    if (!mapReady) return;
    mapRef.current?.setSpots([]);
    mapRef.current?.setMunicipalFacilities(markers);
    mapRef.current?.setSelectedMunicipal(selectedId);
  }, [mapReady, mapRevision, markers, selectedId]);

  const approximateLocation = Boolean(location.approximate);
  useEffect(() => {
    if (!mapReady) return;
    mapRef.current?.setUserLocation(userLocation, { approximate: approximateLocation });
  }, [mapReady, mapRevision, userLocation, approximateLocation]);

  // A car park chosen by its name stands there with its own pin: the flag would lie over it.
  const flaggedDestination = renderable.some(({ id }) => id === selectedDestination?.facilityId)
    ? null
    : selectedDestination;
  useEffect(() => {
    if (!mapReady) return;
    if (flaggedDestination) {
      mapRef.current?.setDestinationMarker({
        lat: flaggedDestination.lat,
        lng: flaggedDestination.lng,
        label: flaggedDestination.primary,
      });
    } else {
      mapRef.current?.setDestinationMarker(null);
    }
  }, [mapReady, mapRevision, flaggedDestination]);

  // Fit discoveryOrigin (user or destination) + renderable municipal pins; with none, centre
  // the origin, so a place without facilities is not shown over a map of another area.
  const answerSettled =
    !exploreQuery.isFetching && !exploreQuery.isPlaceholderData && exploreQuery.isSuccess;
  // One that is not in the answer must not open by itself when a later search brings it.
  if (selectedId && answerSettled && !renderable.some(({ id }) => id === selectedId)) {
    setSelectedId(null);
  }
  useEffect(() => {
    if (!mapReady || exploreQuery.isFetching) return;
    const revision = discoveryFrameRevision(
      discoveryOrigin,
      markers.map((m) => m.id),
    );
    if (keepCameraRef.current || framedRevisionRef.current === revision) return;
    if (markers.length === 0) {
      if (!answerSettled) return;
      framedRevisionRef.current = revision;
      const isDefault =
        discoveryOrigin.lat === DEFAULT_MAP_CENTER.lat &&
        discoveryOrigin.lng === DEFAULT_MAP_CENTER.lng;
      centreOn(discoveryOrigin, isDefault ? DEFAULT_MAP_ZOOM : LOCATED_ZOOM);
      return;
    }
    const frame = buildFitDiscoveryFrame(
      discoveryOrigin,
      markers.map((m) => ({ lat: m.lat, lng: m.lng })),
      { topPadding: frameTopPadding },
    );
    if (!frame) return;
    framedRevisionRef.current = revision;
    mapRef.current?.fitBounds({ ...frame, silent: true });
    // The overlay height is read when framing, not a reason to frame again.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [mapReady, mapRevision, exploreQuery.isFetching, answerSettled, discoveryOrigin, markers]);

  const applyDiscoveryOrigin = useCallback((origin: LatLng) => {
    setDiscoveryOrigin(origin);
    setMapCenter(origin);
    // A car park chosen for the search before must not open by itself in the next answer.
    setSelectedId(null);
    framedRevisionRef.current = null;
    keepCameraRef.current = false;
  }, []);

  const searchThisArea = useCallback(() => {
    endLocate();
    setSelectedDestination(null);
    // A first fix that arrives now no longer moves the search away from the chosen area.
    setGpsAdopted(true);
    applyDiscoveryOrigin(mapCenter);
    keepCameraRef.current = true;
  }, [applyDiscoveryOrigin, endLocate, mapCenter]);

  const onPickPlace = useCallback(
    (place: GeocodeResult) => {
      endLocate();
      setSelectedDestination(place);
      applyDiscoveryOrigin({ lat: place.lat, lng: place.lng });
      // A car park opens as its card once the search around it has answered.
      setSelectedId(place.facilityId ?? null);
      setSheetOpening((opening) => opening + 1);
    },
    [applyDiscoveryOrigin, endLocate],
  );

  const onClearDestination = useCallback(() => {
    setSelectedDestination(null);
    const origin = userLocation ?? DEFAULT_MAP_CENTER;
    applyDiscoveryOrigin(origin);
    if (userLocation) {
      centreOn(userLocation, LOCATED_ZOOM);
    } else {
      centreOn(DEFAULT_MAP_CENTER, DEFAULT_MAP_ZOOM);
    }
  }, [applyDiscoveryOrigin, centreOn, userLocation]);

  const showCoveredCity = useCallback(() => {
    endLocate();
    setSelectedDestination(null);
    // A first fix that arrives now no longer moves the search away from there.
    setGpsAdopted(true);
    applyDiscoveryOrigin(DEFAULT_MAP_CENTER);
    centreOn(DEFAULT_MAP_CENTER, DEFAULT_MAP_ZOOM);
  }, [applyDiscoveryOrigin, centreOn, endLocate]);

  const locate = useCallback(async () => {
    // A second press waits for the same answer.
    if (locating) return;
    const position = await findMe({ pressed: true });
    // None: what is shown stays (a destination or an earlier fix), and the hint says why.
    if (!position) return;
    // Successful locate clears destination and rediscovers around user.
    setSelectedDestination(null);
    setGpsAdopted(true);
    applyDiscoveryOrigin(position);
    mapRef.current?.setUserLocation(position, { approximate: approximateLocation });
    centreOn(position, LOCATED_ZOOM);
  }, [applyDiscoveryOrigin, approximateLocation, centreOn, findMe, locating]);

  const onMunicipalTap = useCallback((id: string) => {
    setSelectedId(id);
    setSheetOpening((opening) => opening + 1);
  }, []);

  const clearSelection = useCallback(() => {
    setSelectedId(null);
  }, []);

  const openAuthGate = useCallback((intent: AuthGateIntent, resume?: { facilityId?: string }) => {
    setAuthGate({ intent, ...resume });
  }, []);

  const onOpenFacilityDetailGate = useCallback(
    (facilityId: string) => {
      // AuthGate only — never call private facility detail anonymously.
      openAuthGate('facility-detail', { facilityId });
    },
    [openAuthGate],
  );

  const sheetOpen = selectedFacility != null;
  const showDiscoveryChrome = !sheetOpen && !searchActive;
  const movedAway =
    haversineMeters(mapCenter, discoveryOrigin) >
    searchAreaThresholdMeters(mapCenter.lat, mapZoom, windowWidth);
  // With a destination chosen the map shows that place, so the hint appears only to explain a
  // locate that did not work.
  let locationHint: 'prompt' | 'denied' | 'off' | 'unavailable' | null = null;
  if (!searchActive) {
    if (location.status === 'denied') {
      if (!selectedDestination) locationHint = 'denied';
      else if (locateFailed) locationHint = 'off';
    } else if (location.status === 'unknown') {
      if (!selectedDestination) locationHint = 'prompt';
    } else if (locateFailed) {
      locationHint = 'unavailable';
    }
  }
  const locationHintText =
    locationHint === 'denied'
      ? t('publicExplore.location.denied')
      : locationHint === 'off'
        ? t('map.permission.title')
        : locationHint === 'unavailable'
          ? t('publicExplore.location.unavailable')
          : t('publicExplore.location.prompt');
  const hintIsNews = useNews(locationHint === null ? null : locationHintText, searchActive);
  const settingsOnly = location.status === 'denied' && !location.canAskAgain;

  // Truthful summary origin: "near you" only while the results are around the user's position.
  // An old fix (background re-reads failed) no longer says where the user is.
  const fixCurrent =
    location.fixedAt != null && nowMs - location.fixedAt <= LOCATION_FIX_CURRENT_MS;
  const originNearUser =
    userLocation != null &&
    fixCurrent &&
    haversineMeters(userLocation, discoveryOrigin) <= NEAR_USER_ORIGIN_METERS;
  const summaryOrigin =
    selectedDestination == null && userLocation != null && originNearUser
      ? 'user-location'
      : 'area';

  const listShown = mapFailed || listOpen;
  const listChosen = listOpen && !mapFailed;
  useCloseOnBack(listChosen && focused, () => setListOpen(false));
  // The cards over the list scroll away with it; over the map they stay.
  const listScroll = useSharedValue(0);
  const withList = useAnimatedStyle(() => ({ transform: [{ translateY: -listScroll.value }] }));
  const buttonsBottom = insets.bottom + 24;

  // The server does not offer anonymous Explore (#679): say so rather than offer a retry.
  if (serverOff || serverOffNow) {
    return <PublicExploreUnavailable />;
  }

  return (
    <View style={[styles.container, { backgroundColor: theme.colors.background }]}>
      <MapSurface
        ref={mapRef}
        initialCenter={mapCenter}
        initialZoom={mapZoom ?? DEFAULT_MAP_ZOOM}
        interactiveSpots
        covered={listShown}
        onReady={() => {
          framedRevisionRef.current = null;
          // Dragged away before the reload: the new document opens there and is not framed.
          keepCameraRef.current = movedAway;
          // A first fix must then not move the search away from what the map shows.
          if (movedAway) setGpsAdopted(true);
          setMapRevision((revision) => revision + 1);
          setMapFailed(false);
        }}
        onError={() => setMapFailed(true)}
        onMunicipalTap={onMunicipalTap}
        onMapTap={clearSelection}
        onMoveEnd={(event) => {
          setMapCenter({ lat: event.lat, lng: event.lng });
          setMapZoom(event.zoom);
          // After the notice the user has gone on by hand: a late position leaves the map there.
          if (event.byGesture && locateFailed) endLocate();
        }}
        style={styles.map}
      />

      {listShown ? (
        <MapListFallback
          chosen={listChosen}
          facilities={municipalFacilities}
          freshnessClock={freshnessClock}
          spots={[]}
          distanceFrom={userLocation}
          topInset={insets.top + 16 + topOverlayHeight}
          bottomInset={buttonsBottom + BUTTONS_HEIGHT + 16}
          scroll={listScroll}
          searched
          communityState={null}
          municipalState={exploreLoad.state}
          // The summary above the list says where the read stands.
          stateSaid
          onRetryLoad={exploreLoad.retry}
          onRetryMap={() => mapRef.current?.retry()}
          onOpenFacility={(facility) => onMunicipalTap(facility.id)}
          onOpenSpot={() => undefined}
        />
      ) : null}

      <Animated.View
        style={[styles.topOverlay, { top: insets.top + 8 }, withList]}
        pointerEvents="box-none"
        testID="explore-top-overlay"
        onLayout={(event) => setTopOverlayHeight(event.nativeEvent.layout.height)}
      >
        {!searchActive ? (
          <Glass radius={20} style={styles.headerGlass} contentStyle={styles.headerContent}>
            <View style={styles.headerText}>
              <AppText variant="titleMd" accessibilityRole="header">
                {t('publicExplore.title')}
              </AppText>
              <AppText variant="bodySm" color={theme.colors.onSurfaceVariant} numberOfLines={2}>
                {t('publicExplore.subtitle')}
              </AppText>
            </View>
            <View style={styles.headerActions}>
              <Button
                label={t('publicExplore.signIn')}
                variant="tonal"
                size="sm"
                onPress={() => router.push('/(auth)/login')}
              />
              {listShown || sheetOpen ? null : (
                <MapListEntry fits={listButton.fits} onPress={() => setListOpen(true)} />
              )}
            </View>
          </Glass>
        ) : null}

        <PublicMapSearchOverlay
          selectedDestination={selectedDestination}
          onPickPlace={onPickPlace}
          onClearDestination={onClearDestination}
          onLocate={() => void locate()}
          near={mapCenter}
          onSearchActiveChange={setSearchActive}
          closeOnBack={focused}
        />

        <PublicExploreSummary
          visible={showDiscoveryChrome}
          // The same question again, once a minute, is no loading.
          loading={
            exploreLoad.state === 'loading' ||
            (exploreQuery.isFetching && exploreQuery.isPlaceholderData)
          }
          error={exploreFailure}
          visibleCount={markers.length}
          origin={summaryOrigin}
          communitySpotCountInScope={communitySpotCountInScope}
          municipalHiddenCount={municipalHiddenCount}
          onMunicipalHiddenPress={() => openAuthGate('municipal-hidden')}
          onCommunityPress={() => openAuthGate('community-teaser')}
          onRetry={exploreLoad.retry}
          onShowCity={isFarFromCoveredCities(discoveryOrigin) ? showCoveredCity : undefined}
        />

        {showDiscoveryChrome && movedAway ? (
          <View style={styles.searchArea}>
            <SearchAreaChip onPress={searchThisArea} />
          </View>
        ) : null}

        <PublicExploreContributeCta
          visible={showDiscoveryChrome}
          onPress={() => openAuthGate('contribute')}
        />

        {locationHint ? (
          <Glass radius={16} style={styles.locationHint} contentStyle={styles.locationHintContent}>
            <SpokenText
              variant="bodySm"
              color={theme.colors.onSurfaceVariant}
              style={styles.locationHintText}
              spoken={hintIsNews}
            >
              {locationHintText}
            </SpokenText>
            {settingsOnly ? (
              <Button
                label={t('map.permission.openSettings')}
                variant="ghost"
                size="sm"
                onPress={() => void Linking.openSettings()}
              />
            ) : location.status !== 'granted' ? (
              <Button
                label={t('publicExplore.location.allow')}
                variant="ghost"
                size="sm"
                onPress={() => void locate()}
              />
            ) : null}
          </Glass>
        ) : null}
      </Animated.View>
      {listShown ? <MapListTopEdge /> : null}

      {!sheetOpen && !searchActive ? (
        <View
          style={[styles.buttons, { bottom: buttonsBottom }]}
          pointerEvents="box-none"
          testID="explore-buttons"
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
              (location.status === 'granted' && userLocation === null && location.error == null)
            }
            accessibilityLabel={t('share.location.useMyLocation')}
            onPress={() => void locate()}
          />
        </View>
      ) : null}

      <MunicipalFacilitySheet
        key={`facility-${sheetOpening}`}
        facility={selectedFacility}
        distanceMeters={selectedDistance}
        freshnessClock={freshnessClock}
        onClose={clearSelection}
        closeOnBack={focused}
        parkHereEnabled={false}
        openDetailLabel={t('publicExplore.preview.viewDetails')}
        onOpenDetail={onOpenFacilityDetailGate}
      />

      <AuthGate
        visible={authGate != null}
        intent={authGate?.intent ?? 'facility-detail'}
        resume={authGate ? { facilityId: authGate.facilityId } : undefined}
        onDismiss={() => setAuthGate(null)}
      />
    </View>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1 },
  map: { ...StyleSheet.absoluteFill },
  topOverlay: {
    position: 'absolute',
    left: 12,
    right: 12,
    maxWidth: PAGE_MAX_WIDTH,
    gap: 8,
    zIndex: 2,
  },
  searchArea: { alignSelf: 'center' },
  headerGlass: { alignSelf: 'stretch' },
  headerContent: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
    paddingHorizontal: 14,
    paddingVertical: 12,
  },
  headerText: { flex: 1, gap: 2 },
  headerActions: { alignSelf: 'flex-start', alignItems: 'flex-end', gap: 12 },
  locationHint: { alignSelf: 'stretch' },
  locationHintText: { flex: 1 },
  locationHintContent: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    paddingHorizontal: 12,
    paddingVertical: 10,
  },
  buttons: {
    position: 'absolute',
    right: 16,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    zIndex: 2,
  },
});
