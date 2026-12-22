import { useRef, useState } from 'react';
import { StyleSheet, View, type TextInput } from 'react-native';
import { useRouter } from 'expo-router';
import { MaterialCommunityIcons } from '@expo/vector-icons';
import { forgotPasswordSchema } from '@parkio/validation';
import { AppText } from '@/components/ui/AppText';
import { Button } from '@/components/ui/Button';
import { TextField } from '@/components/ui/TextField';
import { AuthScreen } from '@/features/auth/AuthScreen';
import { forgetAuthEmail, knownAuthEmail, rememberAuthEmail } from '@/features/auth/knownEmail';
import { useLocale, useT } from '@/i18n/LocaleProvider';
import { describeApiError } from '@/lib/apiErrors';
import { authApi } from '@/services/api';
import { useTheme } from '@/theme/ThemeProvider';

export default function ForgotPasswordScreen() {
  const theme = useTheme();
  const t = useT();
  const { locale } = useLocale();
  const router = useRouter();
  const [email, setEmail] = useState(knownAuthEmail);
  const [submitting, setSubmitting] = useState(false);
  const [sent, setSent] = useState(false);
  const [error, setError] = useState<{ message: string; traceId: string | null } | null>(null);

  // The keyboard's submit key is not disabled like the button.
  const inFlight = useRef(false);
  const emailRef = useRef<TextInput>(null);

  const submit = async () => {
    if (inFlight.current) return;
    rememberAuthEmail(email);
    const parsed = forgotPasswordSchema.safeParse({ email: email.trim() });
    if (!parsed.success) {
      const empty = email.trim().length === 0;
      setError({ message: t(empty ? 'common.requiredField' : 'auth.invalidEmail'), traceId: null });
      emailRef.current?.focus();
      return;
    }
    inFlight.current = true;
    setSubmitting(true);
    setError(null);
    try {
      await authApi.forgotPassword({ ...parsed.data, locale });
      setSent(true);
    } catch (raw) {
      setError(describeApiError(raw, t));
      emailRef.current?.focus();
    } finally {
      inFlight.current = false;
      setSubmitting(false);
    }
  };

  if (sent) {
    return (
      <AuthScreen title={t('auth.forgot.sentTitle')}>
        <View style={styles.center}>
          <View style={[styles.iconBubble, { backgroundColor: theme.colors.primaryFixed }]}>
            <MaterialCommunityIcons name="email-check-outline" size={30} color={theme.colors.primaryInk} />
          </View>
          <AppText variant="bodyLg" align="center" color={theme.colors.onSurfaceVariant}>
            {t('auth.forgot.sentBody')}
          </AppText>
        </View>
        {/* The email links to the web app only; there is no code to enter in this app. */}
        <Button label={t('onboarding.welcome.signIn')} onPress={() => router.replace('/(auth)/login')} />
      </AuthScreen>
    );
  }

  return (
    <AuthScreen title={t('auth.forgot.title')} subtitle={t('auth.forgot.body')}>
      <TextField
        ref={emailRef}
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
        error={error?.message ?? null}
        traceId={error?.traceId ?? null}
        onSubmitEditing={submit}
        returnKeyType="send"
      />
      <Button label={t('auth.forgot.cta')} onPress={submit} loading={submitting} />
    </AuthScreen>
  );
}

const styles = StyleSheet.create({
  center: { alignItems: 'center', gap: 12, paddingVertical: 12 },
  iconBubble: {
    width: 64,
    height: 64,
    borderRadius: 32,
    alignItems: 'center',
    justifyContent: 'center',
  },
});
