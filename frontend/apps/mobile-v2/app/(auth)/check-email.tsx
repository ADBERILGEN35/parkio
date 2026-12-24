import { useEffect, useState } from 'react';
import { AppState, StyleSheet, View } from 'react-native';
import { useLocalSearchParams, useRouter } from 'expo-router';
import { MaterialCommunityIcons } from '@expo/vector-icons';
import { onePagePer } from '@/components/navigation/onePagePer';
import { AppText } from '@/components/ui/AppText';
import { Button } from '@/components/ui/Button';
import { PulseMotif } from '@/components/ui/PulseMotif';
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

/** Registration itself starts no server cooldown: this pause only keeps the button from a double tap. */
const AFTER_REGISTRATION_WAIT_S = 60;

function formatWait(seconds: number): string {
  return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}`;
}

export default onePagePer('email', CheckEmailScreen);

function CheckEmailScreen() {
  const theme = useTheme();
  const t = useT();
  const { locale } = useLocale();
  const router = useRouter();
  const toast = useToast();
  const params = useLocalSearchParams<{ email?: string }>();
  const email = typeof params.email === 'string' ? params.email : '';
  const [now, setNow] = useState(() => Date.now());
  const [resendAt, setResendAt] = useState(
    () => now + (verificationResendWaitSeconds(email, now) || AFTER_REGISTRATION_WAIT_S) * 1000,
  );
  const cooldown = Math.max(0, Math.ceil((resendAt - now) / 1000));
  const [sending, setSending] = useState(false);

  // By the clock: timers stand still in the background, where the person reads the mail.
  const waiting = cooldown > 0;
  useEffect(() => {
    if (!waiting) return undefined;
    const readClock = () => setNow(Date.now());
    const id = setInterval(readClock, 1000);
    const sub = AppState.addEventListener('change', (state) => {
      if (state === 'active') readClock();
    });
    return () => {
      clearInterval(id);
      sub.remove();
    };
  }, [waiting]);

  const resend = async () => {
    setSending(true);
    try {
      await authApi.resendVerification({ email, locale });
      recordVerificationResend(email);
      toast.show(t('auth.checkEmail.resent'), 'success');
      const sentAt = Date.now();
      setNow(sentAt);
      setResendAt(sentAt + verificationResendWaitSeconds(email, sentAt) * 1000);
    } catch (raw) {
      toast.show(describeApiError(raw, t).message, 'error');
    } finally {
      setSending(false);
    }
  };

  return (
    <AuthScreen title={t('auth.checkEmail.title')}>
      <View style={styles.hero}>
        <PulseMotif size={170} style={styles.pulse} />
        <View style={[styles.iconBubble, { backgroundColor: theme.colors.primaryFixed }]}>
          <MaterialCommunityIcons name="email-outline" size={30} color={theme.colors.primaryInk} />
        </View>
      </View>
      <AppText variant="bodyLg" align="center" color={theme.colors.onSurfaceVariant}>
        {t('auth.checkEmail.body')}
      </AppText>
      {/* The email leads to the web app only; there is no code to enter in this app. */}
      <AppText variant="bodyMd" align="center" color={theme.colors.onSurfaceVariant}>
        {t('auth.checkEmail.openLink')}
      </AppText>
      {email ? (
        <AppText variant="titleMd" align="center">
          {email}
        </AppText>
      ) : null}
      <Button
        label={
          cooldown > 0
            ? t('auth.checkEmail.resendIn', { time: formatWait(cooldown) })
            : t('auth.checkEmail.resend')
        }
        variant="tonal"
        onPress={resend}
        disabled={cooldown > 0}
        loading={sending}
      />
      <Button label={t('onboarding.welcome.signIn')} onPress={() => router.replace('/(auth)/login')} />
      <Button
        label={t('auth.checkEmail.wrongEmail')}
        variant="ghost"
        onPress={() => router.replace('/(auth)/register')}
      />
    </AuthScreen>
  );
}

const styles = StyleSheet.create({
  hero: { alignItems: 'center', justifyContent: 'center', height: 180 },
  pulse: { position: 'absolute' },
  iconBubble: {
    width: 64,
    height: 64,
    borderRadius: 32,
    alignItems: 'center',
    justifyContent: 'center',
  },
});
