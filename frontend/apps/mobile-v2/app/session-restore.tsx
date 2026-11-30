import { useState } from 'react';
import { StyleSheet, View } from 'react-native';
import { Redirect } from 'expo-router';
import { SafeAreaView } from 'react-native-safe-area-context';
import { MaterialCommunityIcons } from '@expo/vector-icons';
import { AppText } from '@/components/ui/AppText';
import { Button } from '@/components/ui/Button';
import { useT } from '@/i18n/LocaleProvider';
import { retrySessionRestore } from '@/services/auth';
import { useAuthStore } from '@/state/authStore';
import { useTheme } from '@/theme/ThemeProvider';

/**
 * Cold start whose session restore failed transiently (#672): the stored session is kept, and
 * the app waits for it instead of looking signed out. The root layout retries on reconnect and
 * on return to the foreground; the button retries now.
 */
export default function SessionRestoreScreen() {
  const theme = useTheme();
  const t = useT();
  const status = useAuthStore((s) => s.status);
  const [retrying, setRetrying] = useState(false);
  const { colors } = theme;

  if (status !== 'restorePending') {
    return <Redirect href="/" />;
  }

  return (
    <SafeAreaView style={[styles.safe, { backgroundColor: colors.background }]}>
      <View style={styles.center}>
        <View style={[styles.iconBubble, { backgroundColor: colors.surfaceContainer1 }]}>
          <MaterialCommunityIcons name="cloud-sync-outline" size={34} color={colors.primary} />
        </View>
        <AppText variant="headlineMd" align="center">
          {t('auth.restorePending.title')}
        </AppText>
        <AppText variant="bodyMd" align="center" color={colors.onSurfaceVariant}>
          {t('auth.restorePending.body')}
        </AppText>
      </View>
      <Button
        label={t('common.retry')}
        variant="tonal"
        loading={retrying}
        onPress={async () => {
          setRetrying(true);
          try {
            await retrySessionRestore();
          } finally {
            setRetrying(false);
          }
        }}
      />
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  safe: { flex: 1, padding: 24, justifyContent: 'space-between' },
  center: { flex: 1, alignItems: 'center', justifyContent: 'center', gap: 12 },
  iconBubble: {
    width: 72,
    height: 72,
    borderRadius: 36,
    alignItems: 'center',
    justifyContent: 'center',
    marginBottom: 6,
  },
});
