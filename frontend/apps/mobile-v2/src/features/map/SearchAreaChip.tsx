import { Pressable, StyleSheet } from 'react-native';
import { MaterialCommunityIcons } from '@expo/vector-icons';
import { AppText } from '@/components/ui/AppText';
import { Glass } from '@/components/ui/Glass';
import { useT } from '@/i18n/LocaleProvider';
import { useTheme } from '@/theme/ThemeProvider';

/** "Bu bölgede ara": offered on both maps once the view has left the searched place. */
export function SearchAreaChip({ onPress }: { onPress: () => void }) {
  const t = useT();
  const { colors, mode } = useTheme();
  return (
    <Pressable
      onPress={onPress}
      // Drawn 28 dp high.
      hitSlop={8}
      accessibilityRole="button"
      accessibilityLabel={t('map.searchThisArea')}
    >
      <Glass radius={999} contentStyle={styles.content}>
        <MaterialCommunityIcons name="refresh" size={14} color={colors.primaryInk} />
        <AppText variant="labelSm" color={mode === 'dark' ? colors.primaryFixedDim : colors.primary}>
          {t('map.searchThisArea')}
        </AppText>
      </Glass>
    </Pressable>
  );
}

const styles = StyleSheet.create({
  content: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
    paddingHorizontal: 11,
    paddingVertical: 7,
  },
});
