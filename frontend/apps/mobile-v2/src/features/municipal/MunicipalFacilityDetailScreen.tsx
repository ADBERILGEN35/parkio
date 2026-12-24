import { useCallback, useMemo, useState } from 'react';
import { RefreshControl, ScrollView, StyleSheet, View } from 'react-native';
import { Redirect, useFocusEffect, useLocalSearchParams, useRouter } from 'expo-router';
import { SafeAreaView, useSafeAreaInsets } from 'react-native-safe-area-context';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { MaterialCommunityIcons } from '@expo/vector-icons';
import { NotFoundError, isParkioApiError } from '@parkio/api-client';
import { municipalObservationAgeMs } from '@parkio/geo';
import { appConfig } from '@/config/env';
import { AppText } from '@/components/ui/AppText';
import { Badge } from '@/components/ui/Badge';
import { Button } from '@/components/ui/Button';
import { Card } from '@/components/ui/Card';
import { EmptyState } from '@/components/ui/EmptyState';
import { ScreenHeader } from '@/components/ui/ScreenHeader';
import { Skeleton } from '@/components/ui/Skeleton';
import { SpokenText } from '@/components/ui/Spoken';
import { municipalFacilityDetailQueryOptions } from '@/data/query-options/parking';
import { OPEN_DISCOVERY_REFRESH_MS } from '@/data/query-options/publicExplore';
import {
  buildMunicipalFacilityDetailFields,
  parseFacilityRouteId,
  parseOptionalDistanceMeters,
} from '@/features/municipal/municipalFacilityDetailFields';
import { discoveryFailureCopyKey, discoveryLoadState } from '@/features/map/discoveryQueryState';
import { formatMunicipalUpdatedAgo } from '@/features/municipal/formatMunicipalUpdatedAgo';
import { MunicipalAccessBadge } from '@/features/municipal/MunicipalAccessBadge';
import { openGoogleMapsDirections } from '@/features/municipal/googleMapsDirections';
import { DataSourceCredits } from '@/features/municipal/DataSourceCredits';
import { listedFacility } from '@/features/municipal/listedFacility';
import { municipalSourceText } from '@/features/municipal/municipalSourceText';
import { municipalTermsText } from '@/features/municipal/municipalTerms';
import { FavouriteParkingToggle } from '@/features/places/FavouriteParkingToggle';
import { useWriteToSupport } from '@/features/support/useWriteToSupport';
import { useLocale, useT } from '@/i18n/LocaleProvider';
import { describeApiError } from '@/lib/apiErrors';
import { formatDistance, formatMonth } from '@/lib/time';
import { useToast } from '@/providers/ToastProvider';
import { trackProductEvent } from '@/services/productAnalytics';
import { useAuthStore } from '@/state/authStore';
import { useTheme } from '@/theme/ThemeProvider';
import { useNowTick } from '@/components/spots/FreshnessRing';
import { occupancyBadgeColors } from '@/features/municipal/occupancyBadgeColors';
import {
  AVAILABILITY_SENTENCE_KEYS,
  OCCUPANCY_STATE_ICONS,
  OCCUPANCY_STATE_KEYS,
} from '@/features/municipal/occupancyState';

/**
 * Municipal facility detail — Pencil / Living Signal.
 * Dedicated screen (not spots/[id]). Flag-off → redirect; blank id → not-found.
 * Anonymous / non-authenticated → public Explore (no private GET).
 */
export function MunicipalFacilityDetailScreen() {
  const theme = useTheme();
  const t = useT();
  const toast = useToast();
  const { locale } = useLocale();
  const router = useRouter();
  const insets = useSafeAreaInsets();
  const now = useNowTick(60_000);
  const writeToSupport = useWriteToSupport();
  const params = useLocalSearchParams<{ id?: string | string[]; distanceMeters?: string | string[] }>();
  const { colors } = theme;
  const authStatus = useAuthStore((s) => s.status);

  const facilityId = parseFacilityRouteId(
    Array.isArray(params.id) ? params.id[0] : params.id,
  );
  const distanceMeters = parseOptionalDistanceMeters(
    Array.isArray(params.distanceMeters) ? params.distanceMeters[0] : params.distanceMeters,
  );

  const municipalDiscovery = appConfig.features.municipalDiscovery;
  const authenticated = authStatus === 'authenticated';

  // MMAP-13: the counts are read again every minute while this screen is on top, and on a pull.
  const [focused, setFocused] = useState(true);
  useFocusEffect(
    useCallback(() => {
      setFocused(true);
      return () => setFocused(false);
    }, []),
  );
  const queryClient = useQueryClient();
  const detailQuery = useQuery({
    ...municipalFacilityDetailQueryOptions(facilityId),
    // Hard gate: never call private facility detail before auth.
    enabled: authenticated && municipalDiscovery && facilityId.length > 0,
    retry: false,
    refetchInterval: focused ? OPEN_DISCOVERY_REFRESH_MS : false,
    // Opened from the map the page starts with the record of the list, with its age, and asks for its own all the
    // same. A placeholder would go when that request fails; without a connection the record is all there is (PF-11).
    initialData: () => listedFacility(queryClient, facilityId)?.facility,
    initialDataUpdatedAt: () => listedFacility(queryClient, facilityId)?.updatedAt,
    refetchOnMount: 'always',
  });
  const [pulling, setPulling] = useState(false);
  const refreshOnPull = useCallback(async () => {
    setPulling(true);
    try {
      await detailQuery.refetch();
    } finally {
      setPulling(false);
    }
  }, [detailQuery]);

  const openInGoogleMaps = useCallback(async () => {
    const facility = detailQuery.data;
    if (!facility) return;
    const result = await openGoogleMapsDirections(facility.latitude, facility.longitude);
    if (result !== 'opened') {
      toast.show(t('map.municipal.openInMapsFailed'), 'error');
    }
  }, [detailQuery.data, t, toast]);

  const backToMap = useCallback(() => {
    trackProductEvent('returned_to_map');
    // Replacing would put a second map on the one this page was opened from.
    if (router.canGoBack()) router.back();
    else router.replace('/(main)/(tabs)/map');
  }, [router]);

  // The screen clock, anchored on when the detail arrived, ages a cached live answer (#669).
  const freshnessClock = useMemo(
    () => ({ nowMs: now, receivedAtMs: detailQuery.dataUpdatedAt }),
    [now, detailQuery.dataUpdatedAt],
  );

  const fields = useMemo(() => {
    if (!detailQuery.data) return null;
    return buildMunicipalFacilityDetailFields(detailQuery.data, {
      unnamedLabel: t('map.municipal.unnamed'),
      distanceMeters,
      clock: freshnessClock,
    });
  }, [detailQuery.data, distanceMeters, freshnessClock, t]);

  if (authStatus === 'anonymous') {
    return <Redirect href="/(public)/explore" />;
  }

  if (authStatus === 'bootstrapping' || authStatus === 'suspended') {
    return (
      <SafeAreaView style={[styles.safe, { backgroundColor: colors.background }]} edges={['top']}>
        <ScreenHeader title={t('map.municipal.detail.title')} onBack={backToMap} />
        <View style={styles.loading}>
          <Skeleton height={24} width="60%" />
          <Skeleton height={16} width="40%" />
        </View>
      </SafeAreaView>
    );
  }

  if (!municipalDiscovery) {
    return <Redirect href="/(main)/(tabs)/map" />;
  }

  // Paused (offline) and rate-limited reads get their own copy, not an endless skeleton or a
  // raw server message (#683). An id the client refused is a not-found link.
  const loadState = discoveryLoadState(detailQuery);
  const isNotFound =
    facilityId.length === 0 ||
    detailQuery.error instanceof NotFoundError ||
    (isParkioApiError(detailQuery.error) && detailQuery.error.status === 404) ||
    loadState === 'invalid_link';

  const showLoading = facilityId.length > 0 && loadState === 'loading';
  const showError =
    facilityId.length > 0 &&
    !detailQuery.data &&
    !isNotFound &&
    (detailQuery.isError || loadState === 'offline');
  const showNotFound = isNotFound && !showLoading;
  // Gone while a pull or a press asks again, so that a second failure is a new message.
  const refreshFailed = detailQuery.isError && !pulling;
  const errorBody =
    loadState === 'offline' || loadState === 'rate_limited'
      ? t(discoveryFailureCopyKey(loadState, 'map.municipal.detail.errorBody'))
      : describeApiError(detailQuery.error, t).message || t('map.municipal.detail.errorBody');

  const occupancy = fields?.occupancyState ?? 'static';
  const occupancyLabel = t(OCCUPANCY_STATE_KEYS[occupancy]);
  const sourceLine = municipalSourceText(fields?.sourceLine ?? null, t);
  const listMonth = formatMonth(fields?.sourceListDate ?? '', locale);
  const terms = fields ? municipalTermsText(fields.terms, t) : { hours: null, price: null };
  const sentenceKey = AVAILABILITY_SENTENCE_KEYS[occupancy];
  const showNumbers = fields != null && (fields.showLiveMetrics || fields.capacityTotal != null);

  const readingAgeMs = detailQuery.data
    ? municipalObservationAgeMs(detailQuery.data, freshnessClock)
    : null;
  const updatedLabel =
    readingAgeMs != null && fields && (fields.showLiveMetrics || fields.occupancyKind === 'stale_live')
      ? formatMunicipalUpdatedAgo(readingAgeMs, locale, t)
      : null;

  return (
    <SafeAreaView style={[styles.safe, { backgroundColor: colors.background }]} edges={['top']}>
      <ScreenHeader
        title={fields?.title ?? t('map.municipal.detail.title')}
        onBack={backToMap}
      />

      {showLoading ? (
        <View
          style={styles.loading}
          accessibilityRole="progressbar"
          accessibilityLabel={t('common.loading')}
        >
          <Skeleton height={88} radius={16} />
          <Skeleton height={140} radius={16} />
          <Skeleton height={100} radius={16} />
        </View>
      ) : showNotFound ? (
        <EmptyState
          spoken={detailQuery.data !== undefined}
          title={t('map.municipal.detail.notFound')}
          body={t('map.municipal.detail.notFoundBody')}
          ctaLabel={t('common.back')}
          onCtaPress={backToMap}
        />
      ) : showError ? (
        <EmptyState
          title={t('map.municipal.detail.error')}
          body={errorBody}
          ctaLabel={t('common.retry')}
          onCtaPress={() => void detailQuery.refetch()}
        />
      ) : fields ? (
        <ScrollView
          contentContainerStyle={[styles.scroll, { paddingBottom: insets.bottom + 32 }]}
          showsVerticalScrollIndicator={false}
          testID="municipal-detail-scroll"
          refreshControl={
            <RefreshControl
              refreshing={pulling}
              onRefresh={() => void refreshOnPull()}
              tintColor={colors.primary}
              colors={[colors.primary]}
            />
          }
        >
          {refreshFailed ? (
            <Card tone={1} style={styles.card}>
              <SpokenText variant="bodyMd" color={colors.error} accessibilityRole="alert">
                {t('map.municipal.detail.refreshFailed')}
              </SpokenText>
              <Button
                label={t('common.retry')}
                variant="ghost"
                size="md"
                onPress={() => void refreshOnPull()}
              />
            </Card>
          ) : null}
          {/* The whole name: the bar above, which is the heading, cuts a long one. */}
          <Card style={styles.card}>
            <AppText variant="titleLg">{fields.title}</AppText>
            <View style={styles.badgeRow}>
              <Badge
                label={occupancyLabel}
                icon={OCCUPANCY_STATE_ICONS[occupancy]}
                fg={occupancyBadgeColors(occupancy, colors, theme.mode).fg}
                bg={occupancyBadgeColors(occupancy, colors, theme.mode).bg}
                size="sm"
              />
              <MunicipalAccessBadge access={fields.accessClassification} />
              {fields.facilityTypeKey === 'onStreet' ? (
                <Badge
                  label={t('map.municipal.type.onStreet')}
                  icon="road-variant"
                  fg={colors.onSurfaceVariant}
                  bg={colors.surfaceContainer2}
                  size="sm"
                />
              ) : null}
            </View>
            {sourceLine ? (
              <AppText variant="bodySm" color={colors.onSurfaceVariant}>
                {sourceLine}
              </AppText>
            ) : null}
            {listMonth ? (
              <AppText variant="bodySm" color={colors.onSurfaceVariant}>
                {t('map.municipal.listDate', { month: listMonth })}
              </AppText>
            ) : null}
            {fields.distanceMeters != null ? (
              <AppText variant="bodySm" color={colors.onSurfaceVariant}>
                {formatDistance(fields.distanceMeters, locale)}
              </AppText>
            ) : null}
          </Card>

          {sentenceKey || showNumbers ? (
            <Card style={styles.card}>
              <AppText variant="labelMd" uppercase color={colors.onSurfaceVariant}>
                {t('map.municipal.detail.occupancySection')}
              </AppText>

              {sentenceKey ? (
                <AppText variant="bodyMd" color={colors.onSurface}>
                  {t(sentenceKey)}
                </AppText>
              ) : null}
              {showNumbers ? (
                <View style={styles.metricsGrid}>
                  {fields.showLiveMetrics ? (
                    <Metric
                      label={t('map.municipal.detail.available')}
                      value={String(fields.availableSpaces)}
                      emphasis
                      colors={colors}
                    />
                  ) : null}
                  {fields.occupiedSpaces != null ? (
                    <Metric
                      label={t('map.municipal.detail.occupied')}
                      value={String(fields.occupiedSpaces)}
                      colors={colors}
                    />
                  ) : null}
                  {fields.capacityTotal != null ? (
                    <Metric
                      label={t('map.municipal.detail.capacity')}
                      value={String(fields.capacityTotal)}
                      colors={colors}
                    />
                  ) : null}
                </View>
              ) : null}

              {updatedLabel ? (
                <AppText variant="labelSm" color={colors.outline}>
                  {updatedLabel}
                </AppText>
              ) : null}
            </Card>
          ) : null}

          {fields.showLocationSection ? (
            <Card style={styles.card}>
              <AppText variant="labelMd" uppercase color={colors.onSurfaceVariant}>
                {t('map.municipal.detail.locationSection')}
              </AppText>
              {fields.addressText ? (
                <View style={styles.addressRow}>
                  <MaterialCommunityIcons
                    name="map-marker-outline"
                    size={16}
                    color={colors.outline}
                    accessibilityElementsHidden
                  />
                  <AppText variant="bodyMd" color={colors.onSurface} style={styles.flex}>
                    {fields.addressText}
                  </AppText>
                </View>
              ) : null}
              {fields.distanceMeters != null ? (
                <AppText variant="bodySm" color={colors.onSurfaceVariant}>
                  {formatDistance(fields.distanceMeters, locale)}
                </AppText>
              ) : null}
              {fields.canOpenInMaps ? (
                <Button
                  label={t('map.municipal.openInMaps')}
                  variant="tonal"
                  size="md"
                  icon="map-outline"
                  onPress={() => void openInGoogleMaps()}
                  accessibilityHint={t('map.municipal.openInMapsHint')}
                />
              ) : null}
              <FavouriteParkingToggle facilityId={facilityId} />
            </Card>
          ) : null}

          {fields.showFacilityInfoSection || terms.hours || terms.price ? (
            <Card style={styles.card}>
              <AppText variant="labelMd" uppercase color={colors.onSurfaceVariant}>
                {t('map.municipal.detail.infoSection')}
              </AppText>
              {terms.hours ? (
                <InfoRow label={t('map.municipal.detail.hoursLabel')} value={terms.hours} colors={colors} />
              ) : null}
              {terms.price ? (
                <InfoRow label={t('map.municipal.detail.priceLabel')} value={terms.price} colors={colors} />
              ) : null}
              {listMonth && (terms.hours || terms.price) ? (
                <AppText variant="labelSm" color={colors.onSurfaceVariant}>
                  {t('map.municipal.listDate', { month: listMonth })}
                </AppText>
              ) : null}
              {fields.facilityTypeKey ? (
                <InfoRow
                  label={t('map.municipal.detail.typeLabel')}
                  value={t(
                    fields.facilityTypeKey === 'onStreet'
                      ? 'map.municipal.type.onStreet'
                      : 'map.municipal.type.offStreet',
                  )}
                  colors={colors}
                />
              ) : null}
              {fields.operatorName ? (
                <InfoRow
                  label={t('map.municipal.detail.operatorLabel')}
                  value={fields.operatorName}
                  colors={colors}
                />
              ) : null}
            </Card>
          ) : null}

          {sourceLine ? (
            <Card style={styles.card}>
              <AppText variant="labelMd" uppercase color={colors.onSurfaceVariant}>
                {t('map.municipal.detail.sourceSection')}
              </AppText>
              <AppText variant="bodyMd" color={colors.onSurface}>
                {sourceLine}
              </AppText>
              <DataSourceCredits />
            </Card>
          ) : null}
          <Button
            label={t('map.municipal.detail.wrongData')}
            variant="ghost"
            size="md"
            icon="email-outline"
            block
            wrapLabel
            onPress={() =>
              void writeToSupport(
                t('map.municipal.detail.wrongDataSubject', { name: fields.title, id: facilityId }),
              )
            }
          />
        </ScrollView>
      ) : null}
    </SafeAreaView>
  );
}

function Metric({
  label,
  value,
  emphasis,
  colors,
}: {
  label: string;
  value: string;
  emphasis?: boolean;
  colors: ReturnType<typeof useTheme>['colors'];
}) {
  return (
    <View
      style={[styles.metric, { backgroundColor: colors.surfaceContainer1 }]}
      accessible
      accessibilityLabel={`${label}: ${value}`}
    >
      <AppText variant="labelSm" color={colors.onSurfaceVariant}>
        {label}
      </AppText>
      <AppText
        variant={emphasis ? 'countdownLg' : 'titleLg'}
        tabular
        color={emphasis ? colors.primaryInk : colors.onSurface}
      >
        {value}
      </AppText>
    </View>
  );
}

function InfoRow({
  label,
  value,
  colors,
}: {
  label: string;
  value: string;
  colors: ReturnType<typeof useTheme>['colors'];
}) {
  return (
    <View style={styles.infoRow} accessible accessibilityLabel={`${label}: ${value}`}>
      <AppText variant="bodySm" color={colors.onSurfaceVariant}>
        {label}
      </AppText>
      <AppText variant="bodyMd" color={colors.onSurface} style={styles.flex}>
        {value}
      </AppText>
    </View>
  );
}

const styles = StyleSheet.create({
  safe: { flex: 1 },
  loading: { padding: 16, gap: 12 },
  scroll: { padding: 16, gap: 12 },
  card: { gap: 12 },
  badgeRow: { flexDirection: 'row', flexWrap: 'wrap', gap: 6 },
  metricsGrid: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
  metric: {
    minWidth: '30%',
    flexGrow: 1,
    borderRadius: 14,
    paddingHorizontal: 12,
    paddingVertical: 10,
    gap: 4,
  },
  addressRow: { flexDirection: 'row', alignItems: 'flex-start', gap: 6 },
  infoRow: { gap: 2 },
  flex: { flexShrink: 1 },
});
