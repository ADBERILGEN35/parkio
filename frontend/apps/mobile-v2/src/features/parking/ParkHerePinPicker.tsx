import { useRef, useState } from 'react';
import { Keyboard, Modal, Pressable, ScrollView, StyleSheet, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { MaterialCommunityIcons } from '@expo/vector-icons';
import { DEFAULT_PICKER_ZOOM, LOCATED_ZOOM, type LatLng } from '@parkio/geo';
import type { GeocodeResult } from '@parkio/types';
import { PAGE_MAX_WIDTH } from '@/components/layout/pageColumn';
import { AppText } from '@/components/ui/AppText';
import { Button } from '@/components/ui/Button';
import { Card } from '@/components/ui/Card';
import { KeyboardSpace } from '@/components/ui/KeyboardSpace';
import { ScreenHeader } from '@/components/ui/ScreenHeader';
import { TextField } from '@/components/ui/TextField';
import { useAnnounceOnIos } from '@/components/ui/announce';
import { useKeyboardShown } from '@/components/ui/useKeyboardShown';
import { MapSurface, type MapSurfaceHandle } from '@/features/map/MapSurface';
import { discoveryFailureCopyKey, discoveryLoadState } from '@/features/map/discoveryQueryState';
import { usePlaceSearch } from '@/features/map/hooks';
import { PLACE_QUERY_MAX_LENGTH } from '@/features/places/placeQueryLimits';
import { useLocale, useT } from '@/i18n/LocaleProvider';
import { placeRows } from '@/lib/placeText';
import { formatDistance } from '@/lib/time';
import { useTheme } from '@/theme/ThemeProvider';
import { UNCLEAR_ATTEMPT_RESEND_MS, type StartParkingSessionControls } from './useStartParkingSession';

/** The search shows at most this many places. */
const MAX_PLACES = 5;

/** What the driver has on the map behind: the picker opens there. */
export type MapView = LatLng & { zoom?: number | null };

/** `name` is there for a place chosen from the search, until the pin is moved. */
export type MarkedPlace = LatLng & { name?: string };

export interface ParkHerePinPickerProps {
  visible: boolean;
  /** The position that was too rough to save by itself: marked from the start. */
  rough: StartParkingSessionControls['roughPlace'];
  mapView: MapView;
  saving: boolean;
  /** Why the last save did not work. */
  error: string | null;
  onSave: (place: MarkedPlace) => void;
  onClose: () => void;
}

/** Asks the driver where the car is when the phone cannot say it well enough (D-P18). */
export function ParkHerePinPicker({ visible, onClose, ...picker }: ParkHerePinPickerProps) {
  return (
    <Modal
      visible={visible}
      animationType="slide"
      statusBarTranslucent
      navigationBarTranslucent
      onRequestClose={onClose}
    >
      {/* Mounted with each opening, so nothing of a closed choice is left. */}
      <Picker onClose={onClose} {...picker} />
    </Modal>
  );
}

function Picker({
  rough,
  mapView,
  saving,
  error,
  onSave,
  onClose,
}: Omit<ParkHerePinPickerProps, 'visible'>) {
  const theme = useTheme();
  const t = useT();
  const { locale } = useLocale();
  const { colors } = theme;
  const mapRef = useRef<MapSurfaceHandle>(null);
  const typing = useKeyboardShown();
  // The question stays the one the picker was opened with. After a few minutes the driver may have
  // driven on: an old rough position is no longer offered as the car's place.
  const [question] = useState(() => {
    const recent = rough && Date.now() - rough.readAt <= UNCLEAR_ATTEMPT_RESEND_MS ? rough : null;
    const start: LatLng | null = recent ? { lat: recent.latitude, lng: recent.longitude } : null;
    return {
      accuracy: recent?.accuracy ?? null,
      start,
      center: { lat: mapView.lat, lng: mapView.lng },
      zoom: Math.max(mapView.zoom ?? 0, DEFAULT_PICKER_ZOOM),
    };
  });
  const [place, setPlace] = useState<MarkedPlace | null>(question.start);
  const [query, setQuery] = useState('');
  const places = usePlaceSearch(query, place ?? question.center);

  const searching = query.trim().length >= 3;
  const rows = searching ? placeRows(places.data ?? [], t('assistant.titleFallback.offStreet')).slice(0, MAX_PLACES) : [];
  const searchState = discoveryLoadState(places);
  const searchNotice = (() => {
    if (!searching || searchState === 'loading') return null;
    if (rows.length > 0) return places.onlyCarParks ? t('map.search.onlyCarParks') : null;
    return searchState === 'ready'
      ? `${t('map.noPlaceResults')}\n${t('map.search.checkSpelling')}`
      : t(discoveryFailureCopyKey(searchState, 'map.search.error'));
  })();
  const markedNotice = place && place !== question.start ? t('parkingSession.start.pinSet') : null;
  useAnnounceOnIos(searchNotice);
  useAnnounceOnIos(markedNotice);
  useAnnounceOnIos(error);

  const pick = (result: GeocodeResult) => {
    const chosen = { lat: result.lat, lng: result.lng };
    setQuery('');
    setPlace({ ...chosen, name: result.primary });
    Keyboard.dismiss();
    mapRef.current?.flyTo({ ...chosen, zoom: LOCATED_ZOOM, silent: true });
  };

  return (
    <SafeAreaView style={[styles.safe, { backgroundColor: colors.background }]}>
      <ScreenHeader title={t('parkingSession.start.pinTitle')} onBack={onClose} />
      <KeyboardSpace ios testID="park-here-pin-keyboard">
        {/* Only the words and the search scroll: a drag on the map always moves the map. */}
        <ScrollView
          style={styles.search}
          contentContainerStyle={styles.searchContent}
          keyboardShouldPersistTaps="handled"
        >
          <AppText variant="bodySm" color={colors.onSurfaceVariant}>
            {question.accuracy === null
              ? t('parkingSession.start.pinHint')
              : t('parkingSession.start.pinInaccurate', {
                  accuracy: formatDistance(question.accuracy, locale),
                })}
          </AppText>
          <TextField
            label={t('parkingSession.start.pinSearch')}
            value={query}
            onChangeText={setQuery}
            leadingIcon="map-search-outline"
            maxLength={PLACE_QUERY_MAX_LENGTH}
            autoCorrect={false}
            editable={!saving}
          />
          {searchNotice ? (
            <AppText variant="bodySm" color={colors.onSurfaceVariant} accessibilityLiveRegion="polite">
              {searchNotice}
            </AppText>
          ) : null}
          {rows.length > 0 ? (
            <Card tone={1} padding={6}>
              {rows.map(({ place: result, line }) => (
                <Pressable
                  key={result.id}
                  onPress={() => pick(result)}
                  accessibilityRole="button"
                  accessibilityLabel={[result.primary.trim(), line].filter(Boolean).join(', ')}
                  style={({ pressed }) => [styles.row, pressed && { opacity: 0.6 }]}
                >
                  <MaterialCommunityIcons
                    name="map-marker-outline"
                    size={17}
                    color={colors.onSurfaceVariant}
                  />
                  <View style={styles.rowLabels}>
                    <AppText variant="bodySm">{result.primary}</AppText>
                    {line ? (
                      <AppText variant="labelSm" color={colors.onSurfaceVariant}>
                        {line}
                      </AppText>
                    ) : null}
                  </View>
                </Pressable>
              ))}
            </Card>
          ) : null}
        </ScrollView>
        {/* The place on its way to the server is the one under the pin. */}
        <View
          style={[styles.mapWrap, typing && styles.mapWhileTyping]}
          pointerEvents={saving ? 'none' : 'auto'}
        >
          <MapSurface
            ref={mapRef}
            // Read again by a map that has to restart (dark mode, a renderer the system ended).
            initialCenter={place ? { lat: place.lat, lng: place.lng } : question.center}
            initialZoom={place ? LOCATED_ZOOM : question.zoom}
            interactiveSpots={false}
            onMoveEnd={(event) => {
              // Not for the move that a resized map reports.
              if (event.byGesture) setPlace({ lat: event.lat, lng: event.lng });
            }}
            style={styles.map}
          />
          {/* The tip stands on the centre of the map, the point that is saved. */}
          <View pointerEvents="none" style={styles.pin}>
            <MaterialCommunityIcons name="map-marker" size={40} color={colors.primary} />
          </View>
        </View>
        {/* The keyboard leaves room for the search and its answers only. */}
        {typing ? null : (
          <View style={styles.footer}>
            {markedNotice ? (
              <AppText variant="bodySm" color={colors.onSurfaceVariant} accessibilityLiveRegion="polite">
                {markedNotice}
              </AppText>
            ) : null}
            {error ? (
              // A toast would stay behind this modal window.
              <AppText
                variant="bodySm"
                color={colors.error}
                accessibilityRole="alert"
                accessibilityLiveRegion="polite"
              >
                {error}
              </AppText>
            ) : null}
            <Button
              label={t('parkingSession.start.pinSave')}
              disabled={!place}
              loading={saving}
              wrapLabel
              onPress={() => {
                if (place) onSave(place);
              }}
            />
          </View>
        )}
      </KeyboardSpace>
    </SafeAreaView>
  );
}

/** The map is as wide as the window; words, search and button keep to a page's width, as elsewhere. */
const column = { width: '100%', maxWidth: PAGE_MAX_WIDTH, alignSelf: 'center' } as const;

const styles = StyleSheet.create({
  safe: { flex: 1 },
  search: { flexGrow: 0, flexShrink: 1 },
  searchContent: { ...column, padding: 16, paddingTop: 4, gap: 12 },
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    minHeight: 44,
    paddingHorizontal: 8,
    paddingVertical: 8,
  },
  rowLabels: { flex: 1, gap: 1 },
  mapWrap: { flex: 1, minHeight: 140, marginHorizontal: 16, borderRadius: 20, overflow: 'hidden' },
  mapWhileTyping: { minHeight: 0 },
  map: { flex: 1 },
  pin: {
    position: 'absolute',
    top: 0,
    left: 0,
    right: 0,
    // The tip is at 22/24 of the 40 dp icon, 16.7 dp under its middle (MM-4).
    bottom: 33,
    alignItems: 'center',
    justifyContent: 'center',
  },
  footer: { ...column, padding: 16, gap: 12 },
});
