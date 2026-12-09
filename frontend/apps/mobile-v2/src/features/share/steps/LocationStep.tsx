import { useEffect, useRef, useState } from 'react';
import { Keyboard, Linking, Pressable, StyleSheet, View } from 'react-native';
import { MaterialCommunityIcons } from '@expo/vector-icons';
import { DEFAULT_MAP_CENTER, DEFAULT_PICKER_ZOOM, LOCATED_ZOOM } from '@parkio/geo';
import type { GeocodeResult } from '@parkio/types';
import { AppText } from '@/components/ui/AppText';
import { Button } from '@/components/ui/Button';
import { Card } from '@/components/ui/Card';
import { Chip } from '@/components/ui/Chip';
import { TextField } from '@/components/ui/TextField';
import { MapSurface, type MapSurfaceHandle } from '@/features/map/MapSurface';
import { useLocation, usePlaceSearch } from '@/features/map/hooks';
import { useT } from '@/i18n/LocaleProvider';
import { placeFullText, placeSecondaryLine } from '@/lib/placeText';
import { useTheme } from '@/theme/ThemeProvider';
import { useShareDraftStore } from '../state/shareDraftStore';

/** GPS accuracy worse than this asks the user to wait / adjust by hand. */
const LOW_ACCURACY_M = 35;
/** The address search shows at most this many suggestions. */
const MAX_SUGGESTIONS = 5;

export interface LocationStepProps {
  /**
   * Scrolls the wizard so that content `y` (relative to this step) is at the top: the address
   * field and its suggestions must stay above the keyboard.
   */
  onRevealAddress?: (y: number) => void;
}

/** One row per distinct place text: the provider can return the same name several times. */
function distinctPlaces(places: GeocodeResult[]): GeocodeResult[] {
  const seen = new Set<string>();
  return places.filter((place) => {
    const key = `${place.primary}|${place.secondary ?? ''}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

/**
 * Step 2 — pinpoint + address (brief §12.5.5–6, and the flow gap this app
 * closes): GPS-accuracy gate, center-pin map adjust, free-text address, and a
 * place search whose picks move the pin.
 */
export function LocationStep({ onRevealAddress }: LocationStepProps = {}) {
  const theme = useTheme();
  const t = useT();
  const { colors } = theme;
  const mapRef = useRef<MapSurfaceHandle>(null);
  // Read again on return to the app: a permission granted in Settings then places the pin.
  const device = useLocation({ refreshOnResume: true });

  const location = useShareDraftStore((s) => s.location);
  const manualEdited = useShareDraftStore((s) => s.manualLocationEdited);
  const storedPinSource = useShareDraftStore((s) => s.pinSource);
  const addressText = useShareDraftStore((s) => s.addressText);
  const gpsAccuracy = useShareDraftStore((s) => s.gpsAccuracy);
  const setLocation = useShareDraftStore((s) => s.setLocation);
  const setAddressText = useShareDraftStore((s) => s.setAddressText);
  const pickAddress = useShareDraftStore((s) => s.pickAddress);
  const setGpsAccuracy = useShareDraftStore((s) => s.setGpsAccuracy);

  const [searchQuery, setSearchQuery] = useState('');
  const places = usePlaceSearch(searchQuery);
  const seededRef = useRef(false);
  // The step asks for the permission by itself once; a denial changes the status and must not ask again.
  const askedRef = useRef(false);
  // What placed the pin, for the card. The server's manual flag stays set once the pin was moved
  // by hand. A draft saved before the source was stored falls back to that flag.
  const pinSource = storedPinSource ?? (manualEdited ? 'manual' : 'gps');
  // A stored pin keeps its stored accuracy; only a fix taken for the pin may replace it.
  const followDeviceRef = useRef(location === null);
  const deviceAccuracyRef = useRef(device.accuracy);
  const [addressFocused, setAddressFocused] = useState(false);
  const addressYRef = useRef(0);

  // Seed from device GPS when the draft has no location yet.
  useEffect(() => {
    if (seededRef.current) {
      return;
    }
    if (location) {
      seededRef.current = true;
      mapRef.current?.jumpTo({ lat: location.latitude, lng: location.longitude, zoom: LOCATED_ZOOM, silent: true });
      return;
    }
    if (device.status !== 'granted') {
      if (askedRef.current) return;
      askedRef.current = true;
    }
    void (async () => {
      const position = device.status === 'granted' ? await device.refresh() : await device.request();
      // The user may have dragged the map or picked an address while the fix was on its way.
      if (seededRef.current || !followDeviceRef.current || useShareDraftStore.getState().location) {
        return;
      }
      if (position) {
        seededRef.current = true;
        setLocation({ latitude: position.lat, longitude: position.lng });
        setGpsAccuracy(device.accuracy);
        mapRef.current?.flyTo({ ...position, zoom: LOCATED_ZOOM, silent: true });
      }
    })();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [device.status]);

  useEffect(() => {
    deviceAccuracyRef.current = device.accuracy;
    if (followDeviceRef.current) {
      setGpsAccuracy(device.accuracy);
    }
  }, [device.accuracy, setGpsAccuracy]);

  const goToMyLocation = async () => {
    followDeviceRef.current = true;
    const position = device.status === 'granted' ? await device.refresh() : await device.request();
    if (position) {
      setLocation({ latitude: position.lat, longitude: position.lng }, { source: 'gps' });
      // An unchanged accuracy does not run the effect above; a changed one corrects this there.
      setGpsAccuracy(deviceAccuracyRef.current);
      mapRef.current?.flyTo({ ...position, zoom: LOCATED_ZOOM, silent: true });
    }
  };

  const pickPlace = (place: GeocodeResult) => {
    setSearchQuery('');
    seededRef.current = true;
    followDeviceRef.current = false;
    pickAddress(placeFullText(place), { latitude: place.lat, longitude: place.lng });
    Keyboard.dismiss();
    mapRef.current?.flyTo({ lat: place.lat, lng: place.lng, zoom: LOCATED_ZOOM, silent: true });
  };

  const accuracyState = (() => {
    if (!location) {
      return { tone: colors.onSurfaceVariant, icon: 'crosshairs-question' as const, label: t('share.gps.searching') };
    }
    if (pinSource === 'gps' && gpsAccuracy !== null && gpsAccuracy > LOW_ACCURACY_M) {
      return {
        tone: colors.tertiary,
        icon: 'crosshairs-gps' as const,
        label: t('share.gps.low', { m: Math.round(gpsAccuracy) }),
        hint: t('share.gps.lowHint'),
      };
    }
    if (pinSource === 'manual') {
      return { tone: colors.primary, icon: 'gesture-tap' as const, label: t('share.location.manualEdited') };
    }
    if (pinSource === 'address') {
      return { tone: colors.primary, icon: 'map-marker-check-outline' as const, label: t('share.location.addressPicked') };
    }
    return {
      tone: colors.secondary,
      icon: 'crosshairs-gps' as const,
      label:
        gpsAccuracy === null
          ? t('share.gps.located')
          : t('share.gps.good', { m: Math.round(gpsAccuracy) }),
    };
  })();

  const suggestions =
    places.data && searchQuery.trim().length >= 3
      ? distinctPlaces(places.data).slice(0, MAX_SUGGESTIONS)
      : [];
  const showSuggestions = suggestions.length > 0;

  // The keyboard covers the lower half of the screen: keep the field and its suggestions above it.
  useEffect(() => {
    if (!addressFocused || !onRevealAddress) {
      return;
    }
    const reveal = () => onRevealAddress(addressYRef.current);
    reveal();
    const subscription = Keyboard.addListener('keyboardDidShow', reveal);
    return () => subscription.remove();
  }, [addressFocused, showSuggestions, onRevealAddress]);

  const mapCenter = location
    ? { lat: location.latitude, lng: location.longitude }
    : (device.position ?? DEFAULT_MAP_CENTER);

  return (
    <View style={styles.container}>
      <AppText variant="titleMd">{t('share.location.title')}</AppText>

      {/* GPS gate */}
      <Card tone={1} padding={12}>
        <View style={styles.gpsRow}>
          <MaterialCommunityIcons name={accuracyState.icon} size={20} color={accuracyState.tone} />
          <View style={styles.gpsLabels}>
            <AppText variant="bodySm" color={accuracyState.tone}>
              {accuracyState.label}
            </AppText>
            {'hint' in accuracyState && accuracyState.hint ? (
              <AppText variant="labelSm" color={colors.onSurfaceVariant}>
                {accuracyState.hint}
              </AppText>
            ) : null}
          </View>
        </View>
      </Card>

      {/* Center-pin map */}
      <View style={styles.mapWrap}>
        <MapSurface
          ref={mapRef}
          initialCenter={mapCenter}
          initialZoom={location ? LOCATED_ZOOM : DEFAULT_PICKER_ZOOM}
          interactiveSpots={false}
          onMoveEnd={(event) => {
            if (event.byGesture) {
              seededRef.current = true;
              followDeviceRef.current = false;
              setLocation({ latitude: event.lat, longitude: event.lng }, { manual: true });
            }
          }}
          style={styles.map}
        />
        {/* Fixed center teardrop pin (bottom tip = the exact point). */}
        <View pointerEvents="none" style={styles.pinWrap}>
          <MaterialCommunityIcons name="map-marker" size={40} color={colors.primary} style={styles.pin} />
          <View style={[styles.pinDot, { backgroundColor: colors.primary }]} />
        </View>
        <View style={styles.mapActions} pointerEvents="box-none">
          <Chip
            icon="crosshairs-gps"
            label={t('share.location.useMyLocation')}
            onPress={() => void goToMyLocation()}
          />
        </View>
      </View>
      <AppText variant="labelSm" color={colors.onSurfaceVariant}>
        {t('share.location.adjustHint')}
      </AppText>

      {/* Address entry + search-driven suggestions */}
      <View
        style={styles.addressBlock}
        onLayout={(event) => {
          addressYRef.current = event.nativeEvent.layout.y;
        }}
      >
        <TextField
          label={t('share.location.address')}
          placeholder={t('share.location.addressPlaceholder')}
          helper={t('share.location.addressHelper')}
          value={addressText}
          onChangeText={(value) => {
            setAddressText(value);
            setSearchQuery(value);
          }}
          onFocus={() => setAddressFocused(true)}
          onBlur={() => setAddressFocused(false)}
          leadingIcon="map-search-outline"
          maxLength={512}
        />
        {showSuggestions ? (
          <Card tone={1} padding={6}>
            {suggestions.map((place) => (
              <Pressable
                key={place.id}
                onPress={() => pickPlace(place)}
                accessibilityRole="button"
                accessibilityLabel={place.primary}
                style={({ pressed }) => [styles.placeRow, pressed && { opacity: 0.6 }]}
              >
                <MaterialCommunityIcons name="map-marker-outline" size={17} color={colors.onSurfaceVariant} />
                <View style={styles.placeLabels}>
                  <AppText variant="bodySm" numberOfLines={1}>
                    {place.primary}
                  </AppText>
                  {placeSecondaryLine(place) ? (
                    <AppText variant="labelSm" color={colors.onSurfaceVariant} numberOfLines={1}>
                      {placeSecondaryLine(place)}
                    </AppText>
                  ) : null}
                </View>
                <MaterialCommunityIcons name="arrow-top-left" size={15} color={colors.outline} />
              </Pressable>
            ))}
          </Card>
        ) : null}
      </View>

      {device.status === 'denied' && !location ? (
        <Button
          // Named by what a press does: the system dialog while it can still be shown, else Settings.
          label={device.canAskAgain ? t('common.allow') : t('map.permission.openSettings')}
          variant="tonal"
          size="md"
          // A permanent denial answers the request at once, with no dialog: only Settings can grant it.
          onPress={() => void (device.getCanAskAgain() ? device.request() : Linking.openSettings())}
        />
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  container: { gap: 10 },
  addressBlock: { gap: 10 },
  gpsRow: { flexDirection: 'row', alignItems: 'center', gap: 10 },
  gpsLabels: { flex: 1, gap: 1 },
  mapWrap: { height: 260, borderRadius: 20, overflow: 'hidden' },
  map: { flex: 1 },
  pinWrap: {
    position: 'absolute',
    top: 0,
    left: 0,
    right: 0,
    bottom: 0,
    alignItems: 'center',
    justifyContent: 'center',
  },
  pin: { marginBottom: 32 },
  pinDot: { width: 5, height: 5, borderRadius: 2.5, marginTop: -34, opacity: 0.5 },
  mapActions: { position: 'absolute', bottom: 10, left: 10 },
  placeRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    paddingHorizontal: 8,
    paddingVertical: 8,
  },
  placeLabels: { flex: 1 },
});
