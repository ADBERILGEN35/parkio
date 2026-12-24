import { StyleSheet, View } from 'react-native';
import { Button } from '@/components/ui/Button';
import { SpokenText } from '@/components/ui/Spoken';
import { useT } from '@/i18n/LocaleProvider';
import { useTheme } from '@/theme/ThemeProvider';

/** Above the places of a search that the place provider did not take part in. */
export function OnlyCarParksNote({ onRetry }: { onRetry: () => void }) {
  const t = useT();
  const { colors } = useTheme();
  return (
    <View style={styles.note}>
      <SpokenText variant="bodySm" color={colors.onSurfaceVariant}>
        {t('map.search.onlyCarParks')}
      </SpokenText>
      <Button label={t('map.state.retry')} size="sm" variant="tonal" onPress={onRetry} />
    </View>
  );
}

const styles = StyleSheet.create({
  note: { gap: 8, paddingHorizontal: 4, paddingBottom: 8, alignItems: 'flex-start' },
});
