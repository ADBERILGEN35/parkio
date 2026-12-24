import { useEffect } from 'react';
import { ActivityIndicator, StyleSheet, View } from 'react-native';
import { useLocalSearchParams, useRouter } from 'expo-router';
// eslint-disable-next-line no-restricted-imports -- the link's token is sent, no session
import { useMutation } from '@tanstack/react-query';
import { MaterialCommunityIcons } from '@expo/vector-icons';
import { useAnnounceOnIos } from '@/components/ui/announce';
import { AppText } from '@/components/ui/AppText';
import { Button } from '@/components/ui/Button';
import { AuthScreen } from '@/features/auth/AuthScreen';
import {
  recordVerificationResend,
  verificationResendWaitSeconds,
} from '@/features/auth/verificationResend';
import { useLocale, useT } from '@/i18n/LocaleProvider';
import { describeApiError } from '@/lib/apiErrors';
import { authApi } from '@/services/api';
import { useTheme } from '@/theme/ThemeProvider';
import { useToast } from '@/providers/ToastProvider';

/**
 * Email verification. The verification email links to the web app only, and the app has no app
 * links yet, so no email holds a code to type here. Without a link token the screen explains the
 * email link and sign-in. A `parkio-v2://verify-email?token=…` link still verifies on arrival.
 * Screen phase derives entirely from the mutation state.
 */
export default function VerifyEmailScreen() {
  const theme = useTheme();
  const t = useT();
  const { locale } = useLocale();
  const router = useRouter();
  const toast = useToast();
  const params = useLocalSearchParams<{ token?: string; email?: string }>();
  const linkToken = typeof params.token === 'string' ? params.token.trim() : '';
  const email = typeof params.email === 'string' ? params.email : '';

  const verifyMutation = useMutation({
    mutationFn: (value: string) => authApi.verifyEmail({ token: value }),
  });

  // The link auto-verifies once on arrival.
  useEffect(() => {
    if (linkToken) {
      verifyMutation.mutate(linkToken);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [linkToken]);

  const error = verifyMutation.isError ? describeApiError(verifyMutation.error, t) : null;
  useAnnounceOnIos(error?.message);
  // The server refused the link itself: sending it again cannot help.
  const linkRefused = error?.code === 'INVALID_VERIFICATION_TOKEN';
  const verifying = linkToken !== '' && (verifyMutation.isIdle || verifyMutation.isPending);

  const resend = async () => {
    if (!email) {
      router.replace('/(auth)/login');
      return;
    }
    if (verificationResendWaitSeconds(email) > 0) {
      // The server would send nothing yet: the check-email screen shows the wait.
      router.push({ pathname: '/(auth)/check-email', params: { email } });
      return;
    }
    try {
      await authApi.resendVerification({ email, locale });
      recordVerificationResend(email);
      toast.show(t('auth.checkEmail.resent'), 'success');
    } catch (raw) {
      toast.show(describeApiError(raw, t).message, 'error');
    }
  };

  if (verifyMutation.isSuccess) {
    return (
      <AuthScreen title={t('auth.verify.successTitle')} showBack={false}>
        <View style={styles.center}>
          <View style={[styles.iconBubble, { backgroundColor: theme.colors.secondaryContainer }]}>
            <MaterialCommunityIcons name="check" size={34} color={theme.colors.secondary} />
          </View>
          <AppText variant="bodyLg" align="center" color={theme.colors.onSurfaceVariant}>
            {t('auth.verify.successBody')}
          </AppText>
        </View>
        <Button label={t('onboarding.welcome.signIn')} onPress={() => router.replace('/(auth)/login')} />
      </AuthScreen>
    );
  }

  return (
    <AuthScreen
      title={t('auth.verify.title')}
      subtitle={linkToken ? undefined : t('auth.verify.openLinkBody')}
    >
      {verifying ? (
        <View style={styles.center}>
          <ActivityIndicator color={theme.colors.primary} />
          <AppText variant="bodyMd" color={theme.colors.onSurfaceVariant}>
            {t('auth.verify.verifying')}
          </AppText>
        </View>
      ) : (
        <>
          {error && (
            <View style={styles.errorBlock}>
              <AppText
                variant="bodyMd"
                color={theme.colors.error}
                accessibilityRole="alert"
                accessibilityLiveRegion="polite"
              >
                {error.message}
              </AppText>
              {error.traceId ? (
                <AppText variant="labelSm" color={theme.colors.outline} numberOfLines={1}>
                  {t('common.error.trace', { id: error.traceId })}
                </AppText>
              ) : null}
            </View>
          )}
          {error && !linkRefused ? (
            <Button label={t('common.retry')} onPress={() => verifyMutation.mutate(linkToken)} />
          ) : null}
          <Button
            label={t('onboarding.welcome.signIn')}
            variant={error && !linkRefused ? 'tonal' : 'primary'}
            onPress={() => router.replace('/(auth)/login')}
          />
          {(error || email) && (
            <Button
              label={t('auth.login.notVerifiedCta')}
              variant="ghost"
              wrapLabel
              onPress={() => void resend()}
            />
          )}
        </>
      )}
    </AuthScreen>
  );
}

const styles = StyleSheet.create({
  center: { alignItems: 'center', gap: 12, paddingVertical: 24 },
  errorBlock: { gap: 4 },
  iconBubble: {
    width: 64,
    height: 64,
    borderRadius: 32,
    alignItems: 'center',
    justifyContent: 'center',
  },
});
