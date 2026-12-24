import { StyleSheet, View } from 'react-native';
import { MaterialCommunityIcons } from '@expo/vector-icons';
import { AppText } from '@/components/ui/AppText';
import { Button } from '@/components/ui/Button';
import { useLocale, useT } from '@/i18n/LocaleProvider';
import { formatMoment } from '@/lib/time';
import { useTheme } from '@/theme/ThemeProvider';
import type { ParkedCarCopy } from './parkedCarCopy';
import { useNowTicker } from './useNowTicker';
import { useParkingPlaceActions } from './useParkingPlaceActions';

export interface LastKnownParkedCarProps {
  car: ParkedCarCopy;
  /** Asks the server again, where the app does not do that by itself. */
  onRetry?: () => void;
  retrying?: boolean;
}

/**
 * Where the car is as this phone last knew it, for when the server cannot be asked. Nothing here
 * changes the record: ending it needs the server.
 */
export function LastKnownParkedCar({ car, onRetry, retrying }: LastKnownParkedCarProps) {
  const theme = useTheme();
  const t = useT();
  const { locale } = useLocale();
  const { openPlace } = useParkingPlaceActions();
  // Only the day of the start can change its words.
  const now = useNowTicker(true, 60_000);
  const { colors } = theme;

  return (
    <View style={styles.card} testID="last-known-parked-car">
      <View style={styles.row}>
        <View style={[styles.iconBubble, { backgroundColor: colors.surfaceContainer2 }]}>
          <MaterialCommunityIcons name="car-clock" size={18} color={colors.tertiary} />
        </View>
        <View style={styles.labels}>
          <AppText variant="bodySm" style={styles.title}>
            {t('parkingSession.active.title')}
          </AppText>
          {car.placeName ? <AppText variant="bodySm">{car.placeName}</AppText> : null}
          <AppText variant="labelSm" color={colors.onSurfaceVariant}>
            {t('parkingSession.lastKnown.started', { time: formatMoment(car.startedAt, now, locale) })}
          </AppText>
          <AppText variant="labelSm" color={colors.onSurfaceVariant}>
            {t('parkingSession.lastKnown.offline')}
          </AppText>
        </View>
      </View>
      <View style={styles.actions}>
        <Button
          label={t('parkingSession.history.openPlace')}
          icon="map-marker-outline"
          size="sm"
          variant="tonal"
          wrapLabel
          onPress={() => void openPlace(car)}
        />
        {onRetry ? (
          <Button
            label={t('common.retry')}
            size="sm"
            variant="ghost"
            wrapLabel
            loading={retrying}
            onPress={onRetry}
          />
        ) : null}
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  card: { paddingHorizontal: 12, paddingVertical: 10, gap: 8 },
  row: { flexDirection: 'row', alignItems: 'flex-start', gap: 10 },
  iconBubble: {
    width: 34,
    height: 34,
    borderRadius: 17,
    alignItems: 'center',
    justifyContent: 'center',
  },
  labels: { flex: 1, gap: 1 },
  title: { fontFamily: 'Inter_600SemiBold' },
  actions: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
});
