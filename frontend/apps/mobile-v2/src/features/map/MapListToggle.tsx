import { useCallback, useState } from 'react';
import { StyleSheet, type LayoutChangeEvent } from 'react-native';
import { MaterialCommunityIcons } from '@expo/vector-icons';
import { AppText } from '@/components/ui/AppText';
import { PressableScale } from '@/components/ui/PressableScale';
import { useScreenReaderOn } from '@/hooks/useScreenReaderOn';
import { useT } from '@/i18n/LocaleProvider';
import { radius, shadows } from '@/theme/tokens';
import { useTheme } from '@/theme/ThemeProvider';

const HEIGHT = 48;

/**
 * Whether the cards over the map, which end at `cardsEnd`, leave the list button free, and the
 * layout handler for the row at the bottom of the map in which it stands.
 */
export function useListButtonRoom(cardsEnd: number) {
  const [rowTop, setRowTop] = useState(Infinity);
  const onRowLayout = useCallback((event: LayoutChangeEvent) => {
    const { y, height } = event.nativeEvent.layout;
    // From the lower edge, on which the row stands: very large text makes the button and with it the row higher,
    // so its upper edge would move with the button and let it come and go without end.
    setRowTop(y + height - HEIGHT);
  }, []);
  return { fits: cardsEnd <= rowTop, onRowLayout };
}

/**
 * The map's results as a list, and the way back at the same place. Pins have no order a screen
 * reader could follow; the list goes by distance.
 */
export function MapListToggle({
  open,
  fits,
  onPress,
}: {
  open: boolean;
  /**
   * False where the cards over the map reach down to the button, as on a small screen with large
   * text: there only a screen reader gets it, which goes by order and not by place.
   */
  fits: boolean;
  onPress: () => void;
}) {
  const t = useT();
  const { colors } = useTheme();
  const readerOn = useScreenReaderOn();
  if (!open && !fits && !readerOn) return null;
  const label = t(open ? 'map.list.close' : 'map.list.open');
  return (
    <PressableScale
      onPress={onPress}
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityHint={open ? undefined : t('map.list.openHint')}
      testID="map-list-toggle"
      style={[styles.pill, shadows.ambientSoft, { backgroundColor: colors.surface }]}
    >
      <MaterialCommunityIcons
        name={open ? 'map-outline' : 'format-list-bulleted'}
        size={20}
        color={colors.onSurface}
      />
      <AppText variant="bodySm" style={styles.label}>
        {label}
      </AppText>
    </PressableScale>
  );
}

/**
 * The same way in where the cards leave that button no room: smaller, in a row that they have in any
 * case, so that they get no higher. Not for a screen reader, which has the button there too.
 */
export function MapListEntry({ fits, onPress }: { fits: boolean; onPress: () => void }) {
  const t = useT();
  const { colors } = useTheme();
  const readerOn = useScreenReaderOn();
  if (fits || readerOn) return null;
  return (
    <PressableScale
      onPress={onPress}
      // Drawn 30 dp high, as the filters beside it on the driver's map.
      hitSlop={8}
      accessibilityRole="button"
      accessibilityLabel={t('map.list.open')}
      accessibilityHint={t('map.list.openHint')}
      testID="map-list-entry"
      style={[styles.entry, { backgroundColor: colors.surfaceContainer1 }]}
    >
      <MaterialCommunityIcons name="format-list-bulleted" size={16} color={colors.primaryInk} />
      <AppText variant="labelSm" numberOfLines={1}>
        {t('map.list.open')}
      </AppText>
    </PressableScale>
  );
}

const styles = StyleSheet.create({
  // As high as the locate button beside it.
  pill: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    minHeight: HEIGHT,
    paddingHorizontal: 14,
    borderRadius: radius.pill,
  },
  label: { fontFamily: 'Inter_600SemiBold' },
  entry: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    paddingHorizontal: 12,
    paddingVertical: 7,
    borderRadius: radius.pill,
  },
});
