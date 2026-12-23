import { Linking, ScrollView, StyleSheet, View } from 'react-native';
import { useRouter } from 'expo-router';
import { SafeAreaView } from 'react-native-safe-area-context';
import { MaterialCommunityIcons } from '@expo/vector-icons';
import { SUPPORT_CONTACT_EMAIL } from '@parkio/types';
import { AppText } from '@/components/ui/AppText';
import { Button } from '@/components/ui/Button';
import { KeyboardSpace } from '@/components/ui/KeyboardSpace';
import { PressableScale } from '@/components/ui/PressableScale';
import { SuspendedAppeal } from '@/features/moderation/appeal/SuspendedAppeal';
import { useT } from '@/i18n/LocaleProvider';
import { signOut } from '@/services/auth';
import { unregisterPushToken } from '@/services/pushNotifications';
import { useTheme } from '@/theme/ThemeProvider';

/**
 * Account-suspended wall (403 ACCOUNT_NOT_ACTIVE): what happened, the decision and its appeal
 * behind the password (D-A1), the support address (D-A2), and sign-out.
 */
export default function SuspendedScreen() {
  const theme = useTheme();
  const t = useT();
  const router = useRouter();
  const { colors } = theme;

  const leave = async (to: '/(onboarding)/welcome' | '/(auth)/login') => {
    // Before signOut, which clears the session the deactivation needs. Best effort that never
    // blocks sign-out: the next account's registration of this token deactivates it on the server
    // as well.
    await unregisterPushToken().catch(() => undefined);
    await signOut();
    router.replace(to);
  };

  return (
    <SafeAreaView style={[styles.safe, { backgroundColor: colors.background }]}>
      <KeyboardSpace>
        <ScrollView
          contentContainerStyle={styles.scroll}
          keyboardShouldPersistTaps="handled"
          automaticallyAdjustKeyboardInsets
          showsVerticalScrollIndicator={false}
        >
          <View style={styles.center}>
            <View style={[styles.iconBubble, { backgroundColor: colors.errorContainer }]}>
              <MaterialCommunityIcons name="account-lock-outline" size={34} color={colors.error} />
            </View>
            <AppText variant="headlineMd" align="center" accessibilityRole="header">
              {t('auth.suspended.title')}
            </AppText>
            <AppText variant="bodyMd" align="center" color={colors.onSurfaceVariant}>
              {t('auth.suspended.body')}
            </AppText>
          </View>
          <SuspendedAppeal onSignIn={() => void leave('/(auth)/login')} />
          <View style={styles.contact}>
            <AppText variant="bodySm" align="center" color={colors.onSurfaceVariant}>
              {t('auth.suspended.contact')}
            </AppText>
            <PressableScale
              scaleTo={0.98}
              accessibilityRole="link"
              accessibilityLabel={SUPPORT_CONTACT_EMAIL}
              onPress={() => {
                // No mail app: the address stays on screen to copy.
                void Linking.openURL(`mailto:${SUPPORT_CONTACT_EMAIL}`).catch(() => undefined);
              }}
            >
              <AppText variant="titleMd" align="center" color={colors.primaryInk}>
                {SUPPORT_CONTACT_EMAIL}
              </AppText>
            </PressableScale>
          </View>
        </ScrollView>
      </KeyboardSpace>
      <Button
        label={t('auth.suspended.signOut')}
        variant="tonal"
        onPress={() => leave('/(onboarding)/welcome')}
      />
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  safe: { flex: 1, padding: 24, gap: 12 },
  scroll: { flexGrow: 1, justifyContent: 'center', gap: 24, paddingBottom: 12 },
  center: { alignItems: 'center', gap: 12 },
  contact: { alignItems: 'center', gap: 4 },
  iconBubble: {
    width: 72,
    height: 72,
    borderRadius: 36,
    alignItems: 'center',
    justifyContent: 'center',
    marginBottom: 6,
  },
});
