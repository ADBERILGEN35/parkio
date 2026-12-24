import { StyleSheet, View } from 'react-native';
import { MaterialCommunityIcons } from '@expo/vector-icons';
import { AppText } from '@/components/ui/AppText';
import { useT } from '@/i18n/LocaleProvider';
import { useTheme } from '@/theme/ThemeProvider';

/** Below the ways to a photo: what should not be on it, and what happens to its position data. */
export function PhotoNotes() {
  const t = useT();
  const { colors } = useTheme();
  const notes = [
    { icon: 'eye-off-outline', text: t('share.source.peopleNote') },
    { icon: 'shield-check-outline', text: t('share.source.exifNote') },
  ] as const;
  return (
    <View style={styles.notes}>
      {notes.map(({ icon, text }) => (
        <View key={icon} style={styles.note}>
          <MaterialCommunityIcons name={icon} size={14} color={colors.onSurfaceVariant} />
          <AppText variant="bodySm" color={colors.onSurfaceVariant} style={styles.text}>
            {text}
          </AppText>
        </View>
      ))}
    </View>
  );
}

const styles = StyleSheet.create({
  notes: { alignSelf: 'center', gap: 4 },
  note: { flexDirection: 'row', alignItems: 'center', gap: 6 },
  text: { flexShrink: 1 },
});
