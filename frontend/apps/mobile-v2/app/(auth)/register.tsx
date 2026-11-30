import { useState } from 'react';
import { StyleSheet, View } from 'react-native';
import { Link, useRouter } from 'expo-router';
import { isStrongPassword, isWithinPasswordByteLimit, registerSchema } from '@parkio/validation';
import { appConfig } from '@/config/env';
import { AppText } from '@/components/ui/AppText';
import { Button } from '@/components/ui/Button';
import { Checkbox } from '@/components/ui/Checkbox';
import { TextField } from '@/components/ui/TextField';
import { AuthScreen } from '@/features/auth/AuthScreen';
import { PasswordChecklist } from '@/features/auth/PasswordChecklist';
import { stashPendingProfile } from '@/features/auth/pendingProfile';
import { escapeToPublicExplore } from '@/features/auth/escapeToPublicExplore';
import { LegalDocumentLink } from '@/features/legal/LegalDocumentLink';
import {
  isRegistrationSignupAllowed,
  useRegistrationMode,
} from '@/features/auth/useRegistrationMode';
import { useLocale, useT } from '@/i18n/LocaleProvider';
import { describeApiError } from '@/lib/apiErrors';
import { authApi } from '@/services/api';
import { trackProductEvent } from '@/services/productAnalytics';
import { useTheme } from '@/theme/ThemeProvider';

export default function RegisterScreen() {
  const theme = useTheme();
  const t = useT();
  const { locale } = useLocale();
  const router = useRouter();
  const registrationMode = useRegistrationMode();
  const signupAllowed = isRegistrationSignupAllowed(registrationMode);
  const [displayName, setDisplayName] = useState('');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [consent, setConsent] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<{ message: string; traceId: string | null } | null>(null);
  const [consentError, setConsentError] = useState(false);
  const [nameError, setNameError] = useState<string | null>(null);
  // The auth service rejects passwords over 72 UTF-8 bytes (CL-F36): say so while typing.
  const passwordTooLong = !isWithinPasswordByteLimit(password);

  const submit = async () => {
    // Hard gate: never POST register while mode is CLOSED.
    if (!isRegistrationSignupAllowed(registrationMode)) {
      return;
    }
    setError(null);
    setConsentError(false);
    setNameError(null);

    const trimmedName = displayName.trim();
    if (trimmedName.length < 2 || trimmedName.length > 50) {
      trackProductEvent('auth_signup_attempted');
      trackProductEvent('auth_signup_failed', { authFailureReason: 'validation' });
      setNameError(t('common.requiredField'));
      return;
    }
    if (passwordTooLong) {
      trackProductEvent('auth_signup_attempted');
      trackProductEvent('auth_signup_failed', { authFailureReason: 'validation' });
      return;
    }
    const parsed = registerSchema.safeParse({ email: email.trim(), password });
    if (!parsed.success || !isStrongPassword(password)) {
      trackProductEvent('auth_signup_attempted');
      trackProductEvent('auth_signup_failed', { authFailureReason: 'validation' });
      setError({ message: t('common.error.generic'), traceId: null });
      return;
    }
    if (!consent) {
      trackProductEvent('auth_signup_attempted');
      trackProductEvent('auth_signup_failed', { authFailureReason: 'validation' });
      setConsentError(true);
      return;
    }

    setSubmitting(true);
    trackProductEvent('auth_signup_attempted');
    try {
      await authApi.register({ ...parsed.data, locale });
      // Display name is applied via PATCH /users/me after the first login
      // (registration alone cannot authenticate — email must be verified).
      await stashPendingProfile({ email: parsed.data.email, displayName: trimmedName });
      trackProductEvent('auth_signup_api_succeeded');
      router.replace({ pathname: '/(auth)/check-email', params: { email: parsed.data.email } });
    } catch (raw) {
      trackProductEvent('auth_signup_failed', { authFailureReason: 'unknown' });
      setError(describeApiError(raw, t));
    } finally {
      setSubmitting(false);
    }
  };

  if (!signupAllowed) {
    // INVITE: sign-up happens through the invitation link (web); the account then signs in here.
    const invite = registrationMode === 'INVITE';
    return (
      <AuthScreen
        title={t(invite ? 'auth.register.inviteTitle' : 'auth.register.closedTitle')}
        subtitle={t(invite ? 'auth.register.inviteBody' : 'auth.register.closedBody')}
      >
        {appConfig.features.publicExplore ? (
          <Button
            label={t('auth.register.exploreLive')}
            onPress={() => escapeToPublicExplore(router)}
          />
        ) : null}
        <Button
          label={t('auth.register.loginLink')}
          variant="tonal"
          onPress={() => router.replace('/(auth)/login')}
        />
      </AuthScreen>
    );
  }

  return (
    <AuthScreen title={t('auth.register.title')} subtitle={t('auth.register.verifyNote')}>
      <TextField
        label={t('profile.account.displayName')}
        placeholder={t('profile.account.displayNamePlaceholder')}
        value={displayName}
        onChangeText={setDisplayName}
        error={nameError}
        autoComplete="name"
      />
      <TextField
        label={t('auth.email')}
        placeholder={t('auth.emailPlaceholder')}
        autoCapitalize="none"
        autoComplete="email"
        keyboardType="email-address"
        value={email}
        onChangeText={setEmail}
      />
      <View style={styles.passwordBlock}>
        <TextField
          label={t('auth.password')}
          password
          autoComplete="new-password"
          value={password}
          onChangeText={setPassword}
          error={passwordTooLong ? t('auth.passwordTooLong') : (error?.message ?? null)}
          traceId={passwordTooLong ? null : (error?.traceId ?? null)}
        />
        <PasswordChecklist password={password} />
      </View>
      {/* Grouped so the screen's gap does not separate the links from the consent they belong to. */}
      <View>
        <Checkbox checked={consent} onToggle={() => setConsent(!consent)} error={consentError}>
          <AppText variant="bodySm" style={styles.consentText} color={theme.colors.onSurfaceVariant}>
            {t('auth.register.consent')}
          </AppText>
        </Checkbox>
        {/* Outside the checkbox, so that each document is a link of its own for screen readers. */}
        <View style={styles.legalLinks}>
          <LegalDocumentLink document="terms" />
          <LegalDocumentLink document="privacy" />
        </View>
      </View>
      {consentError && (
        <AppText variant="bodySm" color={theme.colors.error}>
          {t('auth.register.consentRequired')}
        </AppText>
      )}
      <Button label={t('auth.register.cta')} onPress={submit} loading={submitting} />
      <View style={styles.footerRow}>
        <AppText variant="bodyMd" color={theme.colors.onSurfaceVariant}>
          {t('auth.register.haveAccount')}{' '}
        </AppText>
        <Link href="/(auth)/login" replace asChild>
          <AppText variant="bodyMd" color={theme.colors.primary}>
            {t('auth.register.loginLink')}
          </AppText>
        </Link>
      </View>
    </AuthScreen>
  );
}

const styles = StyleSheet.create({
  passwordBlock: { gap: 10 },
  consentText: { flex: 1 },
  // Aligned with the consent text: the checkbox box (20) plus its gap (10).
  legalLinks: { flexDirection: 'row', flexWrap: 'wrap', columnGap: 16, rowGap: 4, paddingLeft: 30 },
  footerRow: { flexDirection: 'row', justifyContent: 'center', marginTop: 8 },
});
