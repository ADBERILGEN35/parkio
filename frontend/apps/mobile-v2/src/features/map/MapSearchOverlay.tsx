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
import { OnlyCarParksNote } from '@/features/places/OnlyCarParksNote';
import { PLACE_QUERY_MAX_LENGTH } from '@/features/places/placeQueryLimits';
import { useT } from '@/i18n/LocaleProvider';
import { placeRows, placeSecondaryLine } from '@/lib/placeText';
import { fonts } from '@/theme/tokens';
import { useTheme } from '@/theme/ThemeProvider';
import { discoveryFailureCopyKey, discoveryLoadState } from './discoveryQueryState';
import { usePlaceSearch, useRecentSearches } from './hooks';
import { SearchAreaChip } from './SearchAreaChip';
import { useCloseOnBack } from './useCloseOnBack';

export interface MapSearchOverlayProps {
  /** How far around the search centre the map asks. */
  radiusChip: string | null;
  showSearchArea: boolean;
  onSearchArea: () => void;
  onLocate: () => void;
  onPickPlace: (place: GeocodeResult) => void;
  /** The place last chosen from the results: named in the box until it is cleared. */
  selectedPlace?: GeocodeResult | null;
  onClearPlace?: () => void;
  /** The centre of the map in view: places around it come first. */
  near?: LatLng | null;
  /** Android Back closes the open panel; false while the map is not on screen. */
  closeOnBack?: boolean;
  /**
   * Height the open results panel adds to the overlay (0 when closed): the map frames a picked
   * place without it, although the panel is still measured when the pick moves the map.
   */
  onPanelSpaceChange?: (space: number) => void;
}

/**
 * Floating glass search pill + typeahead panel (pen `Pa3rs` + map chips row).
 * Collapsed: pill + radius chip + "Bu bölgede ara". Focused: expanding panel
 * with results / recent searches.
 */
export function MapSearchOverlay({
  radiusChip,
  showSearchArea,
  onSearchArea,
  onLocate,
  onPickPlace,
  selectedPlace = null,
  onClearPlace,
  near,
  closeOnBack = true,
  onPanelSpaceChange,
}: MapSearchOverlayProps) {
  const theme = useTheme();
  const t = useT();
  const { colors } = theme;
  const [query, setQuery] = useState('');
  const [focused, setFocused] = useState(false);
  const places = usePlaceSearch(query, near);
  const { recent, push } = useRecentSearches();

  const closePanel = () => {
    setQuery('');
    setFocused(false);
    Keyboard.dismiss();
  };
  useCloseOnBack(focused && closeOnBack, closePanel);

  const pick = (place: GeocodeResult) => {
    push(place);
    setQuery('');
    setFocused(false);
    Keyboard.dismiss();
    onPickPlace(place);
  };

  const showPanel = focused;
  useEffect(() => {
    if (!showPanel) onPanelSpaceChange?.(0);
  }, [showPanel, onPanelSpaceChange]);
  const showingRecent = query.trim().length < 3;
  // Repeated provider hits are one row (VM-N3); recent picks are already one each.
  const results = showingRecent
    ? recent.map((place) => ({ place, line: placeSecondaryLine(place) }))
    : placeRows(places.data ?? [], t('assistant.titleFallback.offStreet'));
  // Only a successful empty answer is "no results" (#683): a failure says what went wrong.
  const searchState = showingRecent ? 'ready' : discoveryLoadState(places);
  const searchFailed = searchState !== 'ready' && searchState !== 'loading';

  return (
    <View style={styles.host} pointerEvents="box-none">
      <Glass radius={999} style={styles.pill} contentStyle={styles.pillContent}>
        <MaterialCommunityIcons name="magnify" size={20} color={colors.onSurfaceVariant} />
        <TextInput
          value={focused ? query : (selectedPlace?.primary ?? '')}
          onChangeText={setQuery}
          onFocus={() => setFocused(true)}
          placeholder={t('map.searchPlaceholder')}
          placeholderTextColor={colors.outline}
          maxLength={PLACE_QUERY_MAX_LENGTH}
          style={[styles.input, { color: colors.onSurface, fontFamily: fonts.regular }]}
          returnKeyType="search"
          accessibilityLabel={t('map.searchPlaceholder')}
        />
        {focused ? (
          <IconButton
            icon="close"
            size={32}
            variant="glassless"
            accessibilityLabel={t('common.close')}
            onPress={closePanel}
          />
        ) : selectedPlace && onClearPlace ? (
          <IconButton
            icon="close"
            size={32}
            variant="glassless"
            accessibilityLabel={t('map.search.clearPlace')}
            onPress={onClearPlace}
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

      {!showPanel && (
        <View style={styles.chipsRow} pointerEvents="box-none">
          {radiusChip ? (
            <View accessible accessibilityLabel={t('map.radiusChip', { radius: radiusChip })}>
              <Glass radius={999} contentStyle={styles.chipContent}>
                <MaterialCommunityIcons name="radar" size={14} color={colors.primaryInk} />
                <AppText variant="labelSm" tabular color={colors.onSurface}>
                  {radiusChip}
                </AppText>
              </Glass>
            </View>
          ) : null}
          {showSearchArea ? (
            <SearchAreaChip onPress={onSearchArea} />
          ) : null}
        </View>
      )}

      {showPanel && (
        <View
          testID="map-search-panel"
          onLayout={(event) =>
            onPanelSpaceChange?.(event.nativeEvent.layout.height + styles.host.gap)
          }
        >
          <Glass radius={20} style={styles.panel} contentStyle={styles.panelContent}>
            {showingRecent && results.length > 0 ? (
              <AppText variant="labelMd" uppercase color={colors.onSurfaceVariant} style={styles.panelHeading}>
                {t('map.recentSearches')}
              </AppText>
            ) : null}
            {!showingRecent && (places.isFetching || searchState === 'loading') ? (
              <View style={styles.loadingBlock}>
                <Skeleton height={18} width="80%" />
                <Skeleton height={18} width="60%" />
              </View>
            ) : searchFailed ? (
              <View style={styles.errorBlock}>
                <SpokenText variant="bodySm" color={colors.onSurfaceVariant}>
                  {t(discoveryFailureCopyKey(searchState, 'map.search.error'))}
                </SpokenText>
                <Button
                  label={t('map.state.retry')}
                  size="sm"
                  variant="tonal"
                  onPress={() => void places.refetch()}
                />
              </View>
            ) : results.length === 0 && showingRecent ? (
              <AppText variant="bodySm" color={colors.onSurfaceVariant} style={styles.panelHeading}>
                {t('map.searchPlaceholder')}
              </AppText>
            ) : results.length === 0 ? (
              // The server also answers "nothing" while its place provider is down: let the user ask again.
              <View style={styles.errorBlock}>
                <Spoken message={sentences(t('map.noPlaceResults'), t('map.search.checkSpelling'))}>
                  <AppText variant="bodySm" color={colors.onSurface}>
                    {t('map.noPlaceResults')}
                  </AppText>
                  <AppText variant="bodySm" color={colors.onSurfaceVariant}>
                    {t('map.search.checkSpelling')}
                  </AppText>
                </Spoken>
                <Button
                  label={t('map.state.retry')}
                  size="sm"
                  variant="tonal"
                  onPress={() => void places.refetch()}
                />
              </View>
            ) : (
              <ScrollView keyboardShouldPersistTaps="handled" style={styles.results}>
                {!showingRecent && places.onlyCarParks ? (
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
                      name={showingRecent ? 'history' : 'map-marker-outline'}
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
            )}
          </Glass>
        </View>
      )}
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
  chipsRow: { flexDirection: 'row', gap: 8 },
  chipContent: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
    paddingHorizontal: 11,
    paddingVertical: 7,
  },
  panel: { maxHeight: 320 },
  panelContent: { padding: 12 },
  panelHeading: { paddingHorizontal: 4, paddingBottom: 6 },
  loadingBlock: { gap: 10, padding: 8 },
  errorBlock: { gap: 8, padding: 4, alignItems: 'flex-start' },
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
