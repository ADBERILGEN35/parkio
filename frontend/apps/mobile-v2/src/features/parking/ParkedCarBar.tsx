import { StyleSheet, View } from 'react-native';
import { MaterialCommunityIcons } from '@expo/vector-icons';
import { AppText } from '@/components/ui/AppText';
import { PressableScale } from '@/components/ui/PressableScale';
import { useT } from '@/i18n/LocaleProvider';
import { useTheme } from '@/theme/ThemeProvider';
import { formatElapsedFromStartedAt } from './elapsedDuration';
import { useLastKnownParkedCar } from './parkedCarCopy';
import { useActiveParkingSession } from './useActiveParkingSession';
import { useNowTicker } from './useNowTicker';

/** On the route of the map tab: show the parked car, wherever the map stood. */
export const SHOW_PARKED_CAR_PARAM = 'parkedCar';

export interface ParkedCarBarProps {
  /** The map tab shows the record in a card of its own. */
  hidden: boolean;
  onShowOnMap: () => void;
}

/** The running record on every tab but the map: how long, and the way back to the car (D-P18). */
export function ParkedCarBar({ hidden, onShowOnMap }: ParkedCarBarProps) {
  const theme = useTheme();
  const t = useT();
  const { colors } = theme;
  // Mounted with the tabs, not with each of them: changing the tab asks the server nothing.
  const active = useActiveParkingSession();
  const lastKnown = useLastKnownParkedCar(active);
  const session = active.data?.status === 'ACTIVE' ? active.data : null;
  const now = useNowTicker(!hidden && session !== null);
  if (hidden || (!session && !lastKnown)) {
    return null;
  }
  const elapsed = session ? formatElapsedFromStartedAt(session.startedAt, now) : null;
  // Without an answer of the server nobody knows whether the time still runs.
  const state = elapsed ?? t('parkingSession.lastKnown.offline');
  const name =
    elapsed === null
      ? `${t('parkingSession.active.title')}, ${state}`
      : t('parkingSession.active.a11y', { time: elapsed });

  return (
    <View
      style={[
        styles.strip,
        { backgroundColor: colors.surface, borderTopColor: colors.outlineVariant },
      ]}
    >
      <PressableScale
        accessibilityRole="button"
        accessibilityLabel={`${name}, ${t('parkingSession.active.showOnMap')}`}
        onPress={onShowOnMap}
        style={[styles.bar, { backgroundColor: colors.primaryFixed }]}
        testID="parked-car-bar"
      >
        <MaterialCommunityIcons name="car-outline" size={20} color={colors.primaryInk} />
        <AppText variant="bodySm" tabular style={styles.label}>
          {`${t('parkingSession.active.title')} · ${state}`}
        </AppText>
        <AppText variant="bodySm" color={colors.primaryInk} style={styles.link}>
          {t('parkingSession.active.showOnMap')}
        </AppText>
      </PressableScale>
    </View>
  );
}

const styles = StyleSheet.create({
  strip: {
    borderTopWidth: StyleSheet.hairlineWidth,
    paddingHorizontal: 12,
    paddingTop: 8,
    // The round share button stands 15 dp out of the tab bar below.
    paddingBottom: 18,
  },
  bar: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    alignItems: 'center',
    gap: 8,
    minHeight: 44,
    borderRadius: 14,
    paddingHorizontal: 12,
    paddingVertical: 8,
  },
  label: { flexGrow: 1, flexShrink: 1 },
  link: { flexShrink: 1, fontFamily: 'Inter_600SemiBold' },
});
