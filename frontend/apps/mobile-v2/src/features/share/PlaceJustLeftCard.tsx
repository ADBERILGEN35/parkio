import { useEffect } from 'react';
import { StyleSheet, View } from 'react-native';
import { MaterialCommunityIcons } from '@expo/vector-icons';
import { AppText } from '@/components/ui/AppText';
import { PageInFront, sentences } from '@/components/ui/announce';
import { Button } from '@/components/ui/Button';
import { Glass } from '@/components/ui/Glass';
import { Spoken } from '@/components/ui/Spoken';
import { useNowTicker } from '@/features/parking/useNowTicker';
import { useT } from '@/i18n/LocaleProvider';
import { useTheme } from '@/theme/ThemeProvider';
import { PLACE_JUST_LEFT_MS, usePlaceJustLeftStore } from './placeJustLeftStore';
import { useShareSheetStore } from './shareSheetStore';

/**
 * Stands where the card of the parked car was, for a few minutes after "I left": nobody knows better that the place
 * is free. Only on the map: iOS does not open the share sheet of the tabs from a page that covers them.
 */
export function PlaceJustLeftCard({
  onScreen,
}: {
  /** The map is in front: on a page that covers it nobody could find what is read out. */
  onScreen: boolean;
}) {
  const { colors } = useTheme();
  const t = useT();
  const place = usePlaceJustLeftStore((s) => s.place);
  const forget = usePlaceJustLeftStore((s) => s.forget);
  const openShareSheet = useShareSheetStore((s) => s.open);
  const sheetOpenForIt = useShareSheetStore((s) => s.visible && s.entry === 'just-left');
  const now = useNowTicker(place !== null, 15_000);
  const over = place !== null && now - place.leftAt >= PLACE_JUST_LEFT_MS;
  useEffect(() => {
    if (over && !sheetOpenForIt) forget();
  }, [forget, over, sheetOpenForIt]);

  if (place === null || over) return null;
  const title = t('share.justLeft.title');
  const body = t('share.justLeft.body');

  return (
    <Glass radius={16} contentStyle={styles.content}>
      <PageInFront.Provider value={onScreen}>
        <Spoken
          key={place.leftAt}
          message={sentences(title, body)}
          testID="place-just-left"
          style={styles.row}
        >
          <View style={[styles.iconBubble, { backgroundColor: colors.primaryFixed }]}>
            <MaterialCommunityIcons name="camera-outline" size={18} color={colors.primaryInk} />
          </View>
          <View style={styles.labels}>
            <AppText variant="bodySm" style={styles.title}>
              {title}
            </AppText>
            <AppText variant="labelSm" color={colors.onSurfaceVariant}>
              {body}
            </AppText>
          </View>
        </Spoken>
      </PageInFront.Provider>
      <View style={styles.actions}>
        <Button
          label={t('share.justLeft.cta')}
          size="sm"
          variant="tonal"
          accessibilityHint={title}
          onPress={() => openShareSheet('just-left')}
        />
        <Button label={t('common.close')} size="sm" variant="ghost" onPress={forget} />
      </View>
    </Glass>
  );
}

const styles = StyleSheet.create({
  content: { paddingVertical: 9, paddingHorizontal: 12, gap: 8 },
  row: { flexDirection: 'row', alignItems: 'center', gap: 10 },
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
