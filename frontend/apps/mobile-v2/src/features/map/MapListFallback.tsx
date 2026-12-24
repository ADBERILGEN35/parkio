import { useEffect } from 'react';
import { Pressable, StyleSheet, View } from 'react-native';
import Animated, { useAnimatedScrollHandler, type SharedValue } from 'react-native-reanimated';
import { MaterialCommunityIcons } from '@expo/vector-icons';
import { haversineMeters, type LatLng, type MunicipalFreshnessClock } from '@parkio/geo';
import type { MunicipalFacility, PublicSpot } from '@parkio/types';
import { AppText } from '@/components/ui/AppText';
import { Button } from '@/components/ui/Button';
import { SpokenText } from '@/components/ui/Spoken';
import { useReaderFocus } from '@/components/ui/announce';
import { municipalOccupancyState, OCCUPANCY_STATE_KEYS } from '@/features/municipal/occupancyState';
import { presentMunicipalFacility } from '@/features/municipal/presentMunicipalFacility';
import { useLocale, useT } from '@/i18n/LocaleProvider';
import { useNowTick } from '@/components/spots/FreshnessRing';
import { isOpenSpot, spotCommunityWarning } from '@/components/spots/statusVisuals';
import { formatDistance, formatShortDuration, remainingMs } from '@/lib/time';
import { serverTimeAt } from '@/services/serverClock';
import { useTheme } from '@/theme/ThemeProvider';
import {
  discoveryFailureCopyKey,
  type DiscoveryFailureKind,
  type DiscoveryLoadState,
} from './discoveryQueryState';

export interface MapListFallbackProps {
  /** Municipal facilities after the map's filters. */
  facilities: readonly MunicipalFacility[];
  /** Screen clock and the facilities' receive time (#669): ages cached live occupancy. */
  freshnessClock?: MunicipalFreshnessClock;
  spots: readonly PublicSpot[];
  /** Origin for distances (the user's position, else the search center). */
  distanceFrom: LatLng | null;
  onOpenFacility: (facility: MunicipalFacility, distanceMeters: number | null) => void;
  onOpenSpot: (spotId: string) => void;
  onRetryMap: () => void;
  /** The person asked for the list; the map is in order. */
  chosen?: boolean;
  /** Space taken by the search overlay above the list, and by the buttons over its end. */
  topInset: number;
  bottomInset?: number;
  /** How far the list is scrolled: the overlay moves along, so that the rows get its room. */
  scroll?: SharedValue<number>;
  /**
   * Where each layer's read stands (#683 review); null for a layer that is off. Only a search
   * that answered with nothing reads "no results".
   */
  searched: boolean;
  communityState: DiscoveryLoadState | null;
  /**
   * The daily view limit hides community spots until tomorrow (#723). The list says so instead
   * of the community read's rate-limit copy; municipal results are not limited.
   */
  viewLimited?: boolean;
  municipalState: DiscoveryLoadState | null;
  onRetryLoad: () => void;
  /** The cards above the list say the same of the reads, and of the view limit: said once is enough. */
  stateSaid?: boolean;
  viewLimitSaid?: boolean;
}

/**
 * Results as a list by distance, in the map's place: when the person chooses it, and when the map
 * cannot render (#683, MAP-11), for example without WebGL2, which it needs. Web keeps a result list
 * beside its map. Rows open the detail screens, which need no map.
 */
export function MapListFallback({
  facilities,
  freshnessClock,
  spots,
  distanceFrom,
  onOpenFacility,
  onOpenSpot,
  onRetryMap,
  chosen = false,
  topInset,
  bottomInset = 32,
  scroll,
  searched,
  communityState,
  viewLimited = false,
  municipalState,
  onRetryLoad,
  stateSaid = false,
  viewLimitSaid = false,
}: MapListFallbackProps) {
  const t = useT();
  const { locale } = useLocale();
  const { colors } = useTheme();
  const titleRef = useReaderFocus(chosen);
  const onScroll = useAnimatedScrollHandler((event) => {
    scroll?.set(event.contentOffset.y);
  });
  // The overlay comes back to its place with the map.
  useEffect(() => () => scroll?.set(0), [scroll]);
  // Minutes are enough for "time left" in a row; the map's rings tick, the list does not need to.
  const now = serverTimeAt(useNowTick(60_000));

  const distanceTo = (point: LatLng): number | null =>
    distanceFrom ? haversineMeters(distanceFrom, point) : null;
  const line = (parts: (string | null)[]) => parts.filter(Boolean).join(' · ');
  // The server orders by distance from the search centre; the rows show the distance from the
  // user, so they are ordered by that (rows without a distance keep their order, last).
  const byShownDistance = <T,>(items: readonly T[], point: (item: T) => LatLng) =>
    items
      .map((item, index) => ({ item, index, distance: distanceTo(point(item)) }))
      .sort(
        (a, b) =>
          (a.distance ?? Number.POSITIVE_INFINITY) - (b.distance ?? Number.POSITIVE_INFINITY) ||
          a.index - b.index,
      );
  const facilityRows = byShownDistance(facilities, (facility) => ({
    lat: facility.latitude,
    lng: facility.longitude,
  }));
  const spotRows = byShownDistance(spots, (spot) => ({ lat: spot.latitude, lng: spot.longitude }));
  const layerStates = [viewLimited ? null : communityState, municipalState].filter(
    (state): state is DiscoveryLoadState => state != null,
  );
  const failure = layerStates.find(
    (state): state is DiscoveryFailureKind => state !== 'ready' && state !== 'loading',
  );
  const loading = layerStates.includes('loading');
  const hasResults = facilities.length > 0 || spots.length > 0;

  return (
    <View style={[styles.host, { backgroundColor: colors.background }]} testID="map-list-fallback">
      <Animated.ScrollView
        onScroll={onScroll}
        scrollEventThrottle={16}
        contentContainerStyle={[styles.content, { paddingTop: topInset, paddingBottom: bottomInset }]}
      >
        <View style={styles.header}>
          <AppText ref={titleRef} variant="titleMd" accessible accessibilityRole="header">
            {t('map.list.title')}
          </AppText>
          {chosen ? null : (
            <>
              <SpokenText variant="bodySm" color={colors.onSurfaceVariant}>
                {t('map.list.body')}
              </SpokenText>
              <Button
                label={t('map.list.retryMap')}
                variant="tonal"
                size="sm"
                icon="refresh"
                onPress={onRetryMap}
              />
            </>
          )}
        </View>

        {!searched ? (
          <AppText variant="bodyMd" color={colors.onSurfaceVariant}>
            {t('map.list.idle')}
          </AppText>
        ) : failure ? (
          <View style={styles.notice}>
            <SpokenText variant="bodyMd" color={colors.onSurface} spoken={!stateSaid}>
              {t(discoveryFailureCopyKey(failure, 'map.list.error'))}
            </SpokenText>
            <Button
              label={t('map.state.retry')}
              variant="tonal"
              size="sm"
              testID="map-list-retry"
              onPress={onRetryLoad}
            />
          </View>
        ) : !hasResults && loading ? (
          <SpokenText variant="bodyMd" color={colors.onSurfaceVariant} spoken={!stateSaid}>
            {t('map.list.loading')}
          </SpokenText>
        ) : !hasResults && !viewLimited ? (
          <SpokenText variant="bodyMd" color={colors.onSurfaceVariant} spoken={!stateSaid}>
            {t('map.list.empty')}
          </SpokenText>
        ) : null}

        {searched && viewLimited ? (
          <SpokenText
            variant="bodyMd"
            color={colors.onSurface}
            spoken={!viewLimitSaid}
            testID="map-list-view-limit"
          >
            {t('map.list.viewLimit')}
          </SpokenText>
        ) : null}

        {facilities.length > 0 ? (
          <View style={styles.section}>
            <AppText variant="labelMd" uppercase color={colors.onSurfaceVariant}>
              {t('map.list.municipalSection')}
            </AppText>
            {facilityRows.map(({ item: facility, distance }) => {
              const presented = presentMunicipalFacility(facility, freshnessClock);
              const title = presented.displayName?.trim() || t('map.municipal.unnamed');
              // Only a current reading (live or aging) may give a count, as on the facility sheet.
              const current = presented.occupancyKind === 'live' || presented.occupancyKind === 'aging';
              const spaces =
                !current || presented.availableSpaces == null
                  ? null
                  : presented.capacityTotal != null
                    ? t('map.municipal.spacesAvailable', {
                        available: presented.availableSpaces,
                        capacity: presented.capacityTotal,
                      })
                    : t('map.municipal.availableOnly', { available: presented.availableSpaces });
              const subtitle = line([
                distance != null ? formatDistance(distance, locale) : null,
                t(OCCUPANCY_STATE_KEYS[municipalOccupancyState(presented)]),
                spaces,
                presented.accessClassification
                  ? t(`map.municipal.access.${presented.accessClassification}`)
                  : null,
              ]);
              return (
                <Pressable
                  key={facility.id}
                  accessibilityRole="button"
                  accessibilityLabel={`${title}, ${subtitle}`}
                  onPress={() => onOpenFacility(facility, distance)}
                  style={({ pressed }) => [
                    styles.row,
                    { backgroundColor: colors.surfaceContainer1 },
                    pressed && styles.pressed,
                  ]}
                >
                  <MaterialCommunityIcons name="parking" size={20} color={colors.secondary} />
                  <View style={styles.rowLabels}>
                    <AppText variant="bodyMd">{title}</AppText>
                    <AppText variant="bodySm" color={colors.onSurfaceVariant}>
                      {subtitle}
                    </AppText>
                  </View>
                  <MaterialCommunityIcons name="chevron-right" size={20} color={colors.outline} />
                </Pressable>
              );
            })}
          </View>
        ) : null}

        {spots.length > 0 ? (
          <View style={styles.section}>
            <AppText variant="labelMd" uppercase color={colors.onSurfaceVariant}>
              {t('map.list.communitySection')}
            </AppText>
            {spotRows.map(({ item: spot, distance }) => {
              const title = spot.addressText?.trim() || t('map.community.markerA11y');
              const warning = spotCommunityWarning(spot);
              const timeLeft =
                isOpenSpot(spot) && spot.expiresAt
                  ? t('spot.remaining', {
                      time: formatShortDuration(remainingMs(spot.expiresAt, now), locale),
                    })
                  : null;
              const subtitle = line([
                distance != null ? formatDistance(distance, locale) : null,
                warning ? t(`spot.warningShort.${warning}`) : t(`status.${spot.status}`),
                timeLeft,
              ]);
              return (
                <Pressable
                  key={spot.id}
                  accessibilityRole="button"
                  accessibilityLabel={`${title}, ${subtitle}`}
                  onPress={() => onOpenSpot(spot.id)}
                  style={({ pressed }) => [
                    styles.row,
                    { backgroundColor: colors.surfaceContainer1 },
                    pressed && styles.pressed,
                  ]}
                >
                  <MaterialCommunityIcons name="map-marker-outline" size={20} color={colors.primaryInk} />
                  <View style={styles.rowLabels}>
                    <AppText variant="bodyMd">{title}</AppText>
                    <AppText variant="bodySm" color={colors.onSurfaceVariant}>
                      {subtitle}
                    </AppText>
                  </View>
                  <MaterialCommunityIcons name="chevron-right" size={20} color={colors.outline} />
                </Pressable>
              );
            })}
          </View>
        ) : null}
      </Animated.ScrollView>
    </View>
  );
}

const styles = StyleSheet.create({
  host: { ...StyleSheet.absoluteFill },
  content: { paddingHorizontal: 16, gap: 16 },
  header: { gap: 8, alignItems: 'flex-start' },
  notice: { gap: 8, alignItems: 'flex-start' },
  section: { gap: 8 },
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
    paddingHorizontal: 14,
    paddingVertical: 12,
    borderRadius: 14,
  },
  rowLabels: { flex: 1, gap: 2 },
  pressed: { opacity: 0.7 },
});
