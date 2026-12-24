import { Linking, Platform, ScrollView, StyleSheet, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import * as Application from 'expo-application';
import { MaterialCommunityIcons } from '@expo/vector-icons';
import { PAGE_MAX_WIDTH } from '@/components/layout/pageColumn';
import { AppText } from '@/components/ui/AppText';
import { Button } from '@/components/ui/Button';
import { useT } from '@/i18n/LocaleProvider';
import { useClientUpdateStore } from '@/state/clientUpdateStore';
import { useTheme } from '@/theme/ThemeProvider';

/** The app's page in Google Play; in the browser on a phone without the store app. */
async function openStorePage(): Promise<void> {
  const page = `details?id=${Application.applicationId}`;
  await Linking.openURL(`market://${page}`)
    .catch(() => Linking.openURL(`https://play.google.com/store/apps/${page}`))
    .catch(() => undefined);
}

/**
 * Takes the place of every screen once the server says that it no longer serves this version (426
 * `CLIENT_UPDATE_REQUIRED`): every other request would fail too, with a message about something
 * else. "Try again" brings the screens back, for a rule that has been taken back meanwhile; if it
 * still holds, their first request leads here again.
 */
export function UpdateRequiredScreen() {
  const { colors } = useTheme();
  const t = useT();
  const setRequired = useClientUpdateStore((s) => s.setRequired);
  // iPhones get the button once the app has its page in the App Store.
  const hasStoreButton = Platform.OS === 'android';

  return (
    <SafeAreaView style={[styles.safe, { backgroundColor: colors.background }]}>
      <ScrollView contentContainerStyle={styles.center} alwaysBounceVertical={false}>
        <View style={[styles.iconBubble, { backgroundColor: colors.surfaceContainer1 }]}>
          <MaterialCommunityIcons name="cellphone-arrow-down" size={34} color={colors.primaryInk} />
        </View>
        <AppText variant="headlineMd" align="center" accessibilityRole="header">
          {t('update.required.title')}
        </AppText>
        <AppText variant="bodyMd" align="center" color={colors.onSurfaceVariant}>
          {t('update.required.body')}
        </AppText>
      </ScrollView>
      <View style={styles.actions}>
        {hasStoreButton ? (
          <Button label={t('update.required.openStore')} onPress={() => void openStorePage()} />
        ) : null}
        <Button
          label={t('common.retry')}
          variant={hasStoreButton ? 'ghost' : 'tonal'}
          onPress={() => setRequired(false)}
        />
      </View>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  safe: { flex: 1, padding: 24 },
  center: { flexGrow: 1, alignItems: 'center', justifyContent: 'center', gap: 12 },
  actions: { gap: 4, width: '100%', maxWidth: PAGE_MAX_WIDTH, alignSelf: 'center' },
  iconBubble: {
    width: 72,
    height: 72,
    borderRadius: 36,
    alignItems: 'center',
    justifyContent: 'center',
    marginBottom: 6,
  },
});
