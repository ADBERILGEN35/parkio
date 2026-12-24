import { useEffect, useRef, useState } from 'react';
import { StyleSheet, View, type TextInput } from 'react-native';
import { Link, useRouter } from 'expo-router';
import { AccountNotVerifiedError } from '@parkio/api-client';
import { loginSchema } from '@parkio/validation';
import { appConfig } from '@/config/env';
import { AppText } from '@/components/ui/AppText';
import { Button } from '@/components/ui/Button';
import { TextField } from '@/components/ui/TextField';
import { AuthScreen } from '@/features/auth/AuthScreen';
import {
  clearPendingAuthGateIntent,
  peekPendingAuthGateIntent,
} from '@/features/auth/authGateIntents';
import { escapeToPublicExplore } from '@/features/auth/escapeToPublicExplore';
import { forgetAuthEmail, knownAuthEmail, rememberAuthEmail } from '@/features/auth/knownEmail';
import { resolvePostLoginHref } from '@/features/auth/resolvePostLoginHref';
import {
  recordVerificationResend,
  verificationResendWaitSeconds,
} from '@/features/auth/verificationResend';
import {
  isRegistrationSignupAllowed,
  useRegistrationMode,
} from '@/features/auth/useRegistrationMode';
import { openGoogleMapsDirections } from '@/features/municipal/googleMapsDirections';
import { useLocale, useT } from '@/i18n/LocaleProvider';
import type { TranslationKey } from '@/i18n/translations';
import { describeApiError } from '@/lib/apiErrors';
import { authApi } from '@/services/api';
import { adoptSession, SessionPersistenceFailure } from '@/services/auth';
import { trackProductEvent } from '@/services/productAnalytics';
import { useAuthStore, type SessionEndReason } from '@/state/authStore';
import { useTheme } from '@/theme/ThemeProvider';
import { useToast } from '@/providers/ToastProvider';

const END_REASON_COPY: Record<SessionEndReason, TranslationKey> = {
  expired: 'auth.login.sessionEnded',
  passwordOutcomeUnknown: 'profile.password.outcomeUnknown',
};

export default function LoginScreen() {
  const theme = useTheme();
  const t = useT();
  const { locale } = useLocale();
  const router = useRouter();
  const toast = useToast();
  const registrationMode = useRegistrationMode();
  const signupAllowed = isRegistrationSignupAllowed(registrationMode);
  const [email, setEmail] = useState(knownAuthEmail);
  const [password, setPassword] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [notVerified, setNotVerified] = useState(false);
  const [error, setError] = useState<{ message: string; traceId: string | null } | null>(null);
  // The keyboard's submit key is not disabled like the button, and two presses can land in one
  // frame: a second sign-in would open a second session.
  const inFlight = useRef(false);
  const resendInFlight = useRef(false);
  const [resending, setResending] = useState(false);
  // An answer that comes after the person has left signs nobody in and opens no page over the one
  // they are on.
  const pageOpen = useRef(false);
  useEffect(() => {
    pageOpen.current = true;
    return () => {
      pageOpen.current = false;
    };
  }, []);
  // The sign-in error is shown on the password field: focus goes there so that it is read out.
  const passwordRef = useRef<TextInput>(null);
  // Shown once: a session the server ended while the app was open (expired, revoked elsewhere). A
  // password change that gives up after that still says here what may have happened.
  const [endReason, setEndReason] = useState(() => useAuthStore.getState().sessionEndReason);
  useEffect(() => {
    useAuthStore.getState().consumeSessionEndReason();
    return useAuthStore.subscribe((state) => {
      if (state.sessionEndReason === null) return;
      setEndReason(state.sessionEndReason);
      state.consumeSessionEndReason();
    });
  }, []);

  const submit = async () => {
    if (inFlight.current) return;
    rememberAuthEmail(email);
    const parsed = loginSchema.safeParse({ email: email.trim(), password });
    if (!parsed.success) {
      trackProductEvent('auth_login_attempted');
      trackProductEvent('auth_login_failed', { authFailureReason: 'validation' });
      setError({ message: t('auth.login.invalid'), traceId: null });
      passwordRef.current?.focus();
      return;
    }
    inFlight.current = true;
    setSubmitting(true);
    setError(null);
    setNotVerified(false);
    trackProductEvent('auth_login_attempted');
    try {
      // Snapshot resume before adoptSession: AuthLayout may sync-redirect on setSession.
      const pending = peekPendingAuthGateIntent();
      const response = await authApi.login(parsed.data);
      if (!pageOpen.current) {
        // Somebody else may be signing in by now. The session that nobody uses is ended.
        if (response.refreshToken) void authApi.logout(response.refreshToken).catch(() => undefined);
        return;
      }
      await adoptSession(response);
      trackProductEvent('auth_login_api_succeeded');
      clearPendingAuthGateIntent();
      if (pending?.intent === 'google-maps') {
        const mapsResult = await openGoogleMapsDirections(pending.latitude, pending.longitude);
        if (mapsResult !== 'opened') {
          toast.show(t('map.municipal.openInMapsFailed'), 'error');
        }
      }
      router.replace(resolvePostLoginHref(pending));
    } catch (raw) {
      if (raw instanceof AccountNotVerifiedError) {
        trackProductEvent('auth_login_failed', { authFailureReason: 'not_verified' });
        setNotVerified(true);
        setError({ message: t('auth.login.notVerified'), traceId: null });
      } else if (raw instanceof SessionPersistenceFailure) {
        trackProductEvent('auth_login_failed', { authFailureReason: 'persistence' });
        setError({ message: t('auth.login.persistenceFailed'), traceId: null });
      } else {
        trackProductEvent('auth_login_failed', { authFailureReason: 'unknown' });
        setError(describeApiError(raw, t));
      }
      passwordRef.current?.focus();
    } finally {
      inFlight.current = false;
      setSubmitting(false);
    }
  };

  const resendVerification = async () => {
    if (resendInFlight.current) return;
    const address = email.trim();
    rememberAuthEmail(address);
    // Inside the server's cooldown a request sends nothing: the check-email screen shows the wait.
    if (verificationResendWaitSeconds(address) === 0) {
      resendInFlight.current = true;
      setResending(true);
      try {
        await authApi.resendVerification({ email: address, locale });
        recordVerificationResend(address);
        toast.show(t('auth.checkEmail.resent'), 'success');
      } catch (raw) {
        toast.show(describeApiError(raw, t).message, 'error');
        return;
      } finally {
        resendInFlight.current = false;
        setResending(false);
      }
      if (!pageOpen.current) return;
    }
    router.push({ pathname: '/(auth)/check-email', params: { email: address } });
  };

  return (
    <AuthScreen
      title={t('auth.login.title')}
      subtitle={endReason ? t(END_REASON_COPY[endReason]) : undefined}
    >
      <TextField
        label={t('auth.email')}
        placeholder={t('auth.emailPlaceholder')}
        autoCapitalize="none"
        autoComplete="email"
        keyboardType="email-address"
        value={email}
        onChangeText={(value) => {
          setEmail(value);
          if (!value.trim()) forgetAuthEmail();
        }}
      />
      <TextField
        ref={passwordRef}
        label={t('auth.password')}
        password
        autoComplete="current-password"
        value={password}
        onChangeText={setPassword}
        error={error?.message ?? null}
        traceId={error?.traceId ?? null}
        onSubmitEditing={submit}
        returnKeyType="go"
      />
      {notVerified && (
        <Button
          label={t('auth.login.notVerifiedCta')}
          variant="tonal"
          size="md"
          wrapLabel
          loading={resending}
          onPress={resendVerification}
        />
      )}
      <View style={styles.forgotRow}>
        <Link href="/(auth)/forgot-password" asChild>
          <AppText variant="bodyMd" color={theme.colors.primaryInk}>
            {t('auth.login.forgot')}
          </AppText>
        </Link>
      </View>
      <Button label={t('auth.login.cta')} onPress={submit} loading={submitting} />
      {appConfig.features.publicExplore ? (
        <Button
          label={t('auth.login.exploreWithoutAccount')}
          variant="ghost"
          onPress={() => escapeToPublicExplore(router)}
        />
      ) : null}
      {signupAllowed ? (
        <View style={styles.footerRow}>
          <AppText variant="bodyMd" color={theme.colors.onSurfaceVariant}>
            {t('auth.login.noAccount')}{' '}
          </AppText>
          <Link href="/(auth)/register" replace asChild>
            <AppText variant="bodyMd" color={theme.colors.primaryInk}>
              {t('auth.login.registerLink')}
            </AppText>
          </Link>
        </View>
      ) : (
        <Button
          label={t('auth.login.registrationAbout')}
          variant="ghost"
          onPress={() => router.push('/(auth)/register')}
        />
      )}
    </AuthScreen>
  );
}

const styles = StyleSheet.create({
  forgotRow: { alignItems: 'flex-end', marginTop: -6 },
  footerRow: { flexDirection: 'row', justifyContent: 'center', marginTop: 8 },
});
