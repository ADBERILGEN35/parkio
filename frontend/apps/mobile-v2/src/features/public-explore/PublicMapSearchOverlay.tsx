import { useEffect, useState } from 'react';
import { Keyboard, Pressable, ScrollView, StyleSheet, TextInput, View } from 'react-native';
import { MaterialCommunityIcons } from '@expo/vector-icons';
import type { LatLng } from '@parkio/geo';
import type { GeocodeResult } from '@parkio/types';
import { AppText } from '@/components/ui/AppText';
import { Button } from '@/components/ui/Button';
import { Glass } from '@/components/ui/Glass';
import { IconButton } from '@/components/ui/IconButton';
import { Skeleton } from '@/components/ui/Skeleton';
import { Spoken, SpokenText } from '@/components/ui/Spoken';
import { sentences } from '@/components/ui/announce';
import { discoveryLoadState } from '@/features/map/discoveryQueryState';
import { useCloseOnBack } from '@/features/map/useCloseOnBack';
import { OnlyCarParksNote } from '@/features/places/OnlyCarParksNote';
import { PLACE_QUERY_MAX_LENGTH } from '@/features/places/placeQueryLimits';
import { isPublicSearchRateLimited } from '@/features/public-explore/isPublicSearchRateLimited';
import { usePublicPlaceSearch } from '@/features/public-explore/usePublicPlaceSearch';
import { useT } from '@/i18n/LocaleProvider';
import { placeRows } from '@/lib/placeText';
import { fonts } from '@/theme/tokens';
import { useTheme } from '@/theme/ThemeProvider';

export interface PublicMapSearchOverlayProps {
  selectedDestination: GeocodeResult | null;
  onPickPlace: (place: GeocodeResult) => void;
  onClearDestination: () => void;
  onLocate: () => void;
  /** The centre of the map in view: places around it come first. */
  near?: LatLng | null;
  /** True while the autocomplete panel is open (suppress discovery chrome). */
  onSearchActiveChange?: (active: boolean) => void;
  /** Android Back closes the open panel; false while Explore is not on screen. */
  closeOnBack?: boolean;
}

/**
 * Public Explore search — same glass pill / panel language as {@link MapSearchOverlay},
 * but public geocoding only (no recents / favourites / private geocoding).
 */
export function PublicMapSearchOverlay({
  selectedDestination,
  onPickPlace,
  onClearDestination,
  onLocate,
  near,
  onSearchActiveChange,
  closeOnBack = true,
}: PublicMapSearchOverlayProps) {
  const theme = useTheme();
  const t = useT();
  const { colors } = theme;
  const [query, setQuery] = useState('');
  const [focused, setFocused] = useState(false);
  const places = usePublicPlaceSearch(query, near);

  useEffect(() => {
    onSearchActiveChange?.(focused);
  }, [focused, onSearchActiveChange]);

  const pick = (place: GeocodeResult) => {
    setQuery('');
    setFocused(false);
    Keyboard.dismiss();
    onPickPlace(place);
  };

  const closePanel = () => {
    setQuery('');
    setFocused(false);
    Keyboard.dismiss();
  };
  useCloseOnBack(focused && closeOnBack, closePanel);

  // Open panel: clear the text, then close it; the chosen destination stays. Closed: the X clears it.
  const clearOrClose = () => {
    if (query.length > 0) {
      setQuery('');
      return;
    }
    if (focused) {
      closePanel();
      return;
    }
    if (selectedDestination) {
      onClearDestination();
    }
  };

  const showPanel = focused;
  const trimmedLive = query.trim();
  const waitingForMinLength = trimmedLive.length > 0 && trimmedLive.length < 3;
  const searching = trimmedLive.length >= 3;
  const rateLimited = searching && isPublicSearchRateLimited(places.error);
  const loadState = discoveryLoadState(places);
  const offline = searching && loadState === 'offline';
  const transportError = offline || (searching && places.isError && !rateLimited);
  const nothingFound = searching && loadState === 'ready' && !places.isFetching;
  // Repeated provider hits are one row (VM-N3).
  const results = searching ? placeRows(places.data ?? [], t('assistant.titleFallback.offStreet')) : [];
  const empty = nothingFound && results.length === 0;

  const inputValue =
    focused || query.length > 0
      ? query
      : selectedDestination?.primary ?? '';

  return (
    <View style={styles.host} pointerEvents="box-none">
      <Glass radius={999} style={styles.pill} contentStyle={styles.pillContent}>
        <MaterialCommunityIcons name="magnify" size={20} color={colors.onSurfaceVariant} />
        <TextInput
          value={inputValue}
          onChangeText={(text) => {
            setQuery(text);
            if (!focused) setFocused(true);
          }}
          onFocus={() => setFocused(true)}
          placeholder={t('publicExplore.search.placeholder')}
          placeholderTextColor={colors.outline}
          maxLength={PLACE_QUERY_MAX_LENGTH}
          style={[styles.input, { color: colors.onSurface, fontFamily: fonts.regular }]}
          returnKeyType="search"
          accessibilityLabel={t('publicExplore.search.placeholder')}
        />
        {focused || selectedDestination || query.length > 0 ? (
          <IconButton
            icon="close"
            size={32}
            variant="glassless"
            accessibilityLabel={
              selectedDestination && query.length === 0 && !focused
                ? t('publicExplore.search.clearDestination')
                : t('common.close')
            }
            onPress={clearOrClose}
          />
        ) : (
          <IconButton
            icon="crosshairs-gps"
            size={32}
            variant="glassless"
            accessibilityLabel={t('share.location.useMyLocation')}
            onPress={onLocate}
          />
        )}
      </Glass>

      {showPanel ? (
        <Glass radius={20} style={styles.panel} contentStyle={styles.panelContent}>
          {waitingForMinLength ? (
            <AppText variant="bodySm" color={colors.onSurfaceVariant} style={styles.panelHeading}>
              {t('publicExplore.search.minLengthHint')}
            </AppText>
          ) : null}

          {searching && (places.isFetching || loadState === 'loading') ? (
            <View testID="public-search-loading" style={styles.loadingBlock}>
              <Skeleton height={18} width="80%" />
              <Skeleton height={18} width="60%" />
            </View>
          ) : null}

          {rateLimited ? (
            <SpokenText variant="bodySm" color={colors.onSurface} style={styles.panelHeading}>
              {t('publicExplore.search.rateLimited')}
            </SpokenText>
          ) : null}

          {transportError ? (
            <SpokenText variant="bodySm" color={colors.onSurface} style={styles.panelHeading}>
              {t(offline ? 'map.state.offline' : 'publicExplore.search.error')}
            </SpokenText>
          ) : null}

          {empty ? (
            <Spoken
              style={styles.panelHeading}
              message={sentences(t('publicExplore.search.noResults'), t('map.search.checkSpelling'))}
            >
              <AppText variant="bodySm" color={colors.onSurface}>
                {t('publicExplore.search.noResults')}
              </AppText>
              <AppText variant="bodySm" color={colors.onSurfaceVariant}>
                {t('map.search.checkSpelling')}
              </AppText>
            </Spoken>
          ) : null}
          {/* An empty answer can also be a provider outage the server could not report. */}
          {transportError || empty ? (
            <Button
              label={t('map.state.retry')}
              size="sm"
              variant="tonal"
              style={styles.retry}
              onPress={() => void places.refetch()}
            />
          ) : null}

          {results.length > 0 ? (
            <ScrollView keyboardShouldPersistTaps="handled" style={styles.results}>
              {places.onlyCarParks && !places.isFetching ? (
                <OnlyCarParksNote onRetry={() => void places.refetch()} />
              ) : null}
              {results.map(({ place, line }) => (
                <Pressable
                  key={place.id}
                  onPress={() => pick(place)}
                  accessibilityRole="button"
                  accessibilityLabel={[place.primary.trim(), line].filter(Boolean).join(', ')}
                  style={({ pressed }) => [styles.resultRow, pressed && { opacity: 0.6 }]}
                >
                  <MaterialCommunityIcons
                    name="map-marker-outline"
                    size={18}
                    color={colors.onSurfaceVariant}
                  />
                  <View style={styles.resultLabels}>
                    <AppText variant="bodyMd" numberOfLines={1}>
                      {place.primary}
                    </AppText>
                    {line ? (
                      <AppText variant="bodySm" color={colors.onSurfaceVariant} numberOfLines={1}>
                        {line}
                      </AppText>
                    ) : null}
                  </View>
                </Pressable>
              ))}
            </ScrollView>
          ) : null}

          {!searching && !waitingForMinLength ? (
            <AppText variant="bodySm" color={colors.onSurfaceVariant} style={styles.panelHeading}>
              {t('publicExplore.search.placeholder')}
            </AppText>
          ) : null}
        </Glass>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  host: { gap: 8 },
  pill: {},
  pillContent: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingLeft: 14,
    paddingRight: 6,
    height: 48,
    gap: 8,
  },
  input: { flex: 1, fontSize: 15, paddingVertical: 8 },
  panel: { maxHeight: 320 },
  panelContent: { padding: 12 },
  panelHeading: { paddingHorizontal: 4, paddingBottom: 6 },
  retry: { alignSelf: 'flex-start', marginHorizontal: 4, marginBottom: 6 },
  loadingBlock: { gap: 10, padding: 8 },
  results: {},
  resultRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    paddingVertical: 9,
    paddingHorizontal: 4,
  },
  resultLabels: { flex: 1, gap: 1 },
});
