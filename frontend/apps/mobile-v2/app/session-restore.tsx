import { useState } from 'react';
import { ScrollView, StyleSheet, View } from 'react-native';
import { Redirect } from 'expo-router';
import { SafeAreaView } from 'react-native-safe-area-context';
import { MaterialCommunityIcons } from '@expo/vector-icons';
import { AppText } from '@/components/ui/AppText';
import { Button } from '@/components/ui/Button';
import { Card } from '@/components/ui/Card';
import { LastKnownParkedCar } from '@/features/parking/LastKnownParkedCar';
import { useParkedCarCopy } from '@/features/parking/parkedCarCopy';
import { useT } from '@/i18n/LocaleProvider';
import { retrySessionRestore, signOut } from '@/services/auth';
import { releasePushTokenOnDevice } from '@/services/pushNotifications';
import { useAuthStore } from '@/state/authStore';
import { useTheme } from '@/theme/ThemeProvider';

/**
 * Cold start whose session restore failed transiently (#672): the stored session is kept, and
 * the app waits for it instead of looking signed out. The root layout retries on reconnect and
 * on return to the foreground; the button retries now. Signing out is the way out when the
 * failure lasts (e.g. an auth-service outage): it ends the stored session on the user's choice.
 *
 * A driver who opens the app in a garage gets no further than this, so it says where the car is.
 */
export default function SessionRestoreScreen() {
  const theme = useTheme();
  const t = useT();
  const status = useAuthStore((s) => s.status);
  const parkedCar = useParkedCarCopy();
  const [retrying, setRetrying] = useState(false);
  const [signingOut, setSigningOut] = useState(false);
  const { colors } = theme;

  if (status !== 'restorePending') {
    return <Redirect href="/" />;
  }

  return (
    <SafeAreaView style={[styles.safe, { backgroundColor: colors.background }]}>
      <ScrollView contentContainerStyle={styles.center}>
        <View style={[styles.iconBubble, { backgroundColor: colors.surfaceContainer1 }]}>
          <MaterialCommunityIcons name="cloud-sync-outline" size={34} color={colors.primaryInk} />
        </View>
        <AppText variant="headlineMd" align="center">
          {t('auth.restorePending.title')}
        </AppText>
        <AppText variant="bodyMd" align="center" color={colors.onSurfaceVariant}>
          {t('auth.restorePending.body')}
        </AppText>
        {parkedCar ? (
          <Card tone={1} padding={0} style={styles.parkedCar}>
            <LastKnownParkedCar car={parkedCar} />
          </Card>
        ) : null}
      </ScrollView>
      <View style={styles.actions}>
        <Button
          label={t('common.retry')}
          variant="tonal"
          loading={retrying}
          disabled={signingOut}
          onPress={async () => {
            setRetrying(true);
            try {
              await retrySessionRestore();
            } finally {
              setRetrying(false);
            }
          }}
        />
        <Button
          label={t('auth.restorePending.signOut')}
          variant="ghost"
          loading={signingOut}
          onPress={async () => {
            setSigningOut(true);
            try {
              // No session here to deactivate this device's push token on the server with, so the
              // device gives it up itself; otherwise the account's pushes keep arriving (MAUTH-12).
              await Promise.all([releasePushTokenOnDevice(), signOut()]);
            } finally {
              setSigningOut(false);
            }
          }}
        />
      </View>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  safe: { flex: 1, padding: 24, justifyContent: 'space-between' },
  center: { flexGrow: 1, alignItems: 'center', justifyContent: 'center', gap: 12 },
  parkedCar: { alignSelf: 'stretch', marginTop: 8 },
  actions: { gap: 4 },
  iconBubble: {
    width: 72,
    height: 72,
    borderRadius: 36,
    alignItems: 'center',
    justifyContent: 'center',
    marginBottom: 6,
  },
});
