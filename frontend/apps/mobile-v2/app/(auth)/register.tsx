import { useRef, useState } from 'react';
import { StyleSheet, View, type TextInput } from 'react-native';
import { Link, useRouter } from 'expo-router';
import {
  hasControlCharacter,
  isStrongPassword,
  isValidDisplayName,
  isWithinPasswordByteLimit,
  registerSchema,
  stripDisplayName,
} from '@parkio/validation';
import { appConfig } from '@/config/env';
import { queryScreenState } from '@/components/feedback/QueryFailureState';
import { useAnnounceOnIos } from '@/components/ui/announce';
import { AppText } from '@/components/ui/AppText';
import { Button } from '@/components/ui/Button';
import { Checkbox } from '@/components/ui/Checkbox';
import { Skeleton } from '@/components/ui/Skeleton';
import { TextField } from '@/components/ui/TextField';
import { AuthScreen } from '@/features/auth/AuthScreen';
import { rememberAuthEmail } from '@/features/auth/knownEmail';
import { PasswordChecklist } from '@/features/auth/PasswordChecklist';
import { registrationErrorField } from '@/features/auth/registrationErrors';
import { escapeToPublicExplore } from '@/features/auth/escapeToPublicExplore';
import { LegalDocumentLink } from '@/features/legal/LegalDocumentLink';
import {
  isRegistrationSignupAllowed,
  useRegistrationModeQuery,
} from '@/features/auth/useRegistrationMode';
import { useOpenWaitlist } from '@/features/auth/useOpenWaitlist';
import { useLocale, useT } from '@/i18n/LocaleProvider';
import { describeApiError } from '@/lib/apiErrors';
import { authApi } from '@/services/api';
import { trackProductEvent } from '@/services/productAnalytics';
import { useTheme } from '@/theme/ThemeProvider';

type FormField = 'displayName' | 'email' | 'password';
type FieldError = { message: string; traceId: string | null };
const FIELD_ORDER: readonly FormField[] = ['displayName', 'email', 'password'];

export default function RegisterScreen() {
  const theme = useTheme();
  const t = useT();
  const { locale } = useLocale();
  const router = useRouter();
  const modeQuery = useRegistrationModeQuery();
  const registrationMode = modeQuery.data ?? null;
  const signupAllowed = isRegistrationSignupAllowed(registrationMode);
  const openWaitlist = useOpenWaitlist();
  const [displayName, setDisplayName] = useState('');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [consent, setConsent] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [fieldErrors, setFieldErrors] = useState<Partial<Record<FormField, FieldError>>>({});
  // A server answer that fits no field.
  const [formError, setFormError] = useState<FieldError | null>(null);
  const [consentError, setConsentError] = useState(false);
  // The auth service rejects passwords over 72 UTF-8 bytes (CL-F36): say so while typing.
  const passwordTooLong = !isWithinPasswordByteLimit(password);
  // After a failed submit the first field with an error takes focus, so that it is read out.
  const nameRef = useRef<TextInput>(null);
  const emailRef = useRef<TextInput>(null);
  const passwordRef = useRef<TextInput>(null);
  const focusField = (fieldName: FormField) =>
    ({ displayName: nameRef, email: emailRef, password: passwordRef })[fieldName].current?.focus();
  useAnnounceOnIos(formError?.message);
  useAnnounceOnIos(consentError ? t('auth.register.consentRequired') : null);

  const editField = (fieldName: FormField, setValue: (value: string) => void) => (value: string) => {
    setValue(value);
    setFieldErrors((current) => (current[fieldName] ? { ...current, [fieldName]: undefined } : current));
  };

  const submit = async () => {
    // Hard gate: never POST register while mode is CLOSED.
    if (!isRegistrationSignupAllowed(registrationMode)) {
      return;
    }
    setFormError(null);
    setConsentError(false);

    // The name as user-service stores it, so the checked name is the one sent.
    const strippedName = stripDisplayName(displayName);
    const parsed = registerSchema.safeParse({ email: email.trim(), password });
    const invalidPaths = new Set(parsed.success ? [] : parsed.error.issues.map((issue) => issue.path[0]));
    // Every field is checked at once; the rules are the server's. Name (C22): user-service's rule on the
    // name as typed, so a control character anywhere is refused, never trimmed away; else 2-50 stripped.
    const nextErrors: Partial<Record<FormField, FieldError>> = {};
    if (strippedName.length === 0) {
      nextErrors.displayName = { message: t('common.requiredField'), traceId: null };
    } else if (!isValidDisplayName(displayName)) {
      nextErrors.displayName = {
        message: hasControlCharacter(displayName)
          ? t('common.error.fieldInvalid', { label: t('profile.account.displayName') })
          : t('auth.register.nameLength'),
        traceId: null,
      };
    }
    if (email.trim().length === 0) {
      nextErrors.email = { message: t('common.requiredField'), traceId: null };
    } else if (invalidPaths.has('email')) {
      nextErrors.email = { message: t('auth.invalidEmail'), traceId: null };
    }
    if (password.length === 0) {
      nextErrors.password = { message: t('common.requiredField'), traceId: null };
    } else if (!passwordTooLong && (invalidPaths.has('password') || !isStrongPassword(password))) {
      nextErrors.password = { message: t('auth.passwordRulesUnmet'), traceId: null };
    }
    const invalid = Object.keys(nextErrors).length > 0 || passwordTooLong || !consent;
    setFieldErrors(nextErrors);
    setConsentError(!consent);
    if (invalid || !parsed.success) {
      trackProductEvent('auth_signup_attempted');
      trackProductEvent('auth_signup_failed', { authFailureReason: 'validation' });
      const first = FIELD_ORDER.find((fieldName) => nextErrors[fieldName]);
      if (first) focusField(first);
      else if (passwordTooLong) focusField('password');
      return;
    }

    setSubmitting(true);
    trackProductEvent('auth_signup_attempted');
    try {
      // D-D5: the profile starts with this name, on whichever device the account first signs in.
      await authApi.register({ ...parsed.data, displayName: strippedName, locale });
      rememberAuthEmail(parsed.data.email);
      trackProductEvent('auth_signup_api_succeeded');
      router.replace({ pathname: '/(auth)/check-email', params: { email: parsed.data.email } });
    } catch (raw) {
      trackProductEvent('auth_signup_failed', { authFailureReason: 'unknown' });
      const described = describeApiError(raw, t);
      const target = registrationErrorField(raw);
      if (target) {
        const message = !target.byPath
          ? described.message
          : t(target.field === 'email' ? 'auth.invalidEmail' : 'auth.passwordRulesUnmet');
        setFieldErrors({ [target.field]: { message, traceId: described.traceId } });
        focusField(target.field);
      } else {
        setFormError(described);
      }
    } finally {
      setSubmitting(false);
    }
  };

  if (!signupAllowed) {
    // INVITE: sign-up happens through the invitation link (web); the account then signs in here.
    const invite = registrationMode === 'INVITE';
    const closedCopy = {
      title: t(invite ? 'auth.register.inviteTitle' : 'auth.register.closedTitle'),
      subtitle: t(invite ? 'auth.register.inviteBody' : 'auth.register.closedBody'),
    };
    const modeState = queryScreenState(modeQuery);
    const copy = {
      ready: closedCopy,
      loading: { title: t('auth.register.title'), subtitle: t('auth.register.checkingMode') },
      offline: { title: t('common.offline'), subtitle: t('common.offlineLoad') },
      error: {
        title: t('auth.register.modeUnavailableTitle'),
        subtitle: describeApiError(modeQuery.error, t).message,
      },
    }[modeState];
    return (
      <AuthScreen title={copy.title} subtitle={copy.subtitle}>
        {modeState === 'loading' ? <Skeleton height={50} radius={8} /> : null}
        {modeState === 'offline' || modeState === 'error' ? (
          <Button
            label={t('common.retry')}
            loading={modeQuery.isFetching}
            onPress={() => void modeQuery.refetch()}
          />
        ) : null}
        {modeState === 'ready' && appConfig.features.publicExplore ? (
          <Button
            label={t('auth.register.exploreLive')}
            onPress={() => escapeToPublicExplore(router)}
          />
        ) : null}
        {modeState === 'ready' ? (
          <Button
            label={t('auth.register.joinWaitlist')}
            variant="tonal"
            accessibilityHint={t('legal.opensInBrowser')}
            onPress={() => void openWaitlist()}
          />
        ) : null}
        <Button
          label={t('auth.register.loginLink')}
          variant="ghost"
          onPress={() => router.replace('/(auth)/login')}
        />
        {modeState === 'ready' ? (
          <View style={styles.legalLinks}>
            <LegalDocumentLink document="terms" />
            <LegalDocumentLink document="privacy" />
          </View>
        ) : null}
      </AuthScreen>
    );
  }

  return (
    <AuthScreen title={t('auth.register.title')} subtitle={t('auth.register.verifyNote')}>
      <TextField
        ref={nameRef}
        label={t('profile.account.displayName')}
        placeholder={t('profile.account.displayNamePlaceholder')}
        value={displayName}
        onChangeText={editField('displayName', setDisplayName)}
        error={fieldErrors.displayName?.message ?? null}
        autoComplete="name"
      />
      <TextField
        ref={emailRef}
        label={t('auth.email')}
        placeholder={t('auth.emailPlaceholder')}
        autoCapitalize="none"
        autoComplete="email"
        keyboardType="email-address"
        value={email}
        onChangeText={editField('email', setEmail)}
        error={fieldErrors.email?.message ?? null}
        traceId={fieldErrors.email?.traceId ?? null}
      />
      <View style={styles.passwordBlock}>
        <TextField
          ref={passwordRef}
          label={t('auth.password')}
          password
          autoComplete="new-password"
          value={password}
          onChangeText={editField('password', setPassword)}
          error={passwordTooLong ? t('auth.passwordTooLong') : (fieldErrors.password?.message ?? null)}
          traceId={passwordTooLong ? null : (fieldErrors.password?.traceId ?? null)}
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
        <View style={[styles.legalLinks, styles.underConsent]}>
          <LegalDocumentLink document="terms" />
          <LegalDocumentLink document="privacy" />
        </View>
      </View>
      {consentError && (
        <AppText
          variant="bodySm"
          color={theme.colors.error}
          accessibilityLiveRegion="polite"
          accessibilityRole="alert"
        >
          {t('auth.register.consentRequired')}
        </AppText>
      )}
      {formError ? (
        <View style={styles.formError} accessibilityLiveRegion="polite" accessibilityRole="alert">
          <AppText variant="bodyMd" color={theme.colors.error}>
            {formError.message}
          </AppText>
          {formError.traceId ? (
            <AppText variant="labelSm" color={theme.colors.outline} numberOfLines={1}>
              {t('common.error.trace', { id: formError.traceId })}
            </AppText>
          ) : null}
        </View>
      ) : null}
      <Button label={t('auth.register.cta')} onPress={submit} loading={submitting} />
      <View style={styles.footerRow}>
        <AppText variant="bodyMd" color={theme.colors.onSurfaceVariant}>
          {t('auth.register.haveAccount')}{' '}
        </AppText>
        <Link href="/(auth)/login" replace asChild>
          <AppText variant="bodyMd" color={theme.colors.primaryInk}>
            {t('auth.register.loginLink')}
          </AppText>
        </Link>
      </View>
    </AuthScreen>
  );
}

const styles = StyleSheet.create({
  passwordBlock: { gap: 10 },
  formError: { gap: 4 },
  consentText: { flex: 1 },
  legalLinks: { flexDirection: 'row', flexWrap: 'wrap', columnGap: 16, rowGap: 4 },
  // Aligned with the consent text: the checkbox box (20) plus its gap (10).
  underConsent: { paddingLeft: 30 },
  footerRow: { flexDirection: 'row', justifyContent: 'center', marginTop: 8 },
});
