import { useRef, useState } from 'react';
import { StyleSheet, View, type TextInput } from 'react-native';
import { useLocalSearchParams, useRouter } from 'expo-router';
import { MaterialCommunityIcons } from '@expo/vector-icons';
import { isStrongPassword, isWithinPasswordByteLimit } from '@parkio/validation';
import { onePagePer } from '@/components/navigation/onePagePer';
import { AppText } from '@/components/ui/AppText';
import { Button } from '@/components/ui/Button';
import { TextField } from '@/components/ui/TextField';
import { AuthScreen } from '@/features/auth/AuthScreen';
import { PasswordChecklist } from '@/features/auth/PasswordChecklist';
import { useT } from '@/i18n/LocaleProvider';
import { describeApiError } from '@/lib/apiErrors';
import { authApi } from '@/services/api';
import { signOut } from '@/services/auth';
import { unregisterPushToken } from '@/services/pushNotifications';
import { useAuthStore } from '@/state/authStore';
import { useTheme } from '@/theme/ThemeProvider';

/**
 * The reset ended every session of the account on the server, so the one on this phone goes too, as
 * in the browser. A session started while the answer was on its way stays. Never a reason to call
 * the reset itself failed.
 */
async function leaveOldSession(generationAtStart: number): Promise<void> {
  const { status, sessionGeneration } = useAuthStore.getState();
  if (status === 'anonymous' || sessionGeneration !== generationAtStart) return;
  await unregisterPushToken().catch(() => undefined);
  await signOut().catch(() => undefined);
}

export default onePagePer('token', ResetPasswordScreen);

/**
 * New-password entry. The reset email links to the web app only, and the app has no app links
 * yet, so no email holds a code to type here. A `parkio-v2://reset-password?token=…` link opens
 * the new-password form; without a link token the screen explains the email link and sign-in.
 */
function ResetPasswordScreen() {
  const theme = useTheme();
  const t = useT();
  const router = useRouter();
  const params = useLocalSearchParams<{ token?: string }>();
  const token = typeof params.token === 'string' ? params.token.trim() : '';
  const [password, setPassword] = useState('');
  const [confirm, setConfirm] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [success, setSuccess] = useState(false);
  const [error, setError] = useState<{ message: string; traceId: string | null } | null>(null);
  const [confirmError, setConfirmError] = useState<string | null>(null);
  const [passwordError, setPasswordError] = useState<string | null>(null);
  const passwordRef = useRef<TextInput>(null);
  const confirmRef = useRef<TextInput>(null);
  // The auth service rejects passwords over 72 UTF-8 bytes (CL-F36): say so while typing.
  const passwordTooLong = !isWithinPasswordByteLimit(password);

  const submit = async () => {
    setError(null);
    setConfirmError(null);
    setPasswordError(null);
    if (passwordTooLong) {
      passwordRef.current?.focus();
      return;
    }
    if (!isStrongPassword(password)) {
      setPasswordError(t('auth.passwordRulesUnmet'));
      passwordRef.current?.focus();
      return;
    }
    if (password !== confirm) {
      setConfirmError(t('auth.reset.mismatch'));
      confirmRef.current?.focus();
      return;
    }
    setSubmitting(true);
    try {
      const { sessionGeneration } = useAuthStore.getState();
      await authApi.resetPassword({ token, newPassword: password });
      await leaveOldSession(sessionGeneration);
      setSuccess(true);
    } catch (raw) {
      setError(describeApiError(raw, t));
      confirmRef.current?.focus();
    } finally {
      setSubmitting(false);
    }
  };

  if (success) {
    return (
      <AuthScreen title={t('auth.reset.successTitle')} showBack={false}>
        <View style={styles.center}>
          <View style={[styles.iconBubble, { backgroundColor: theme.colors.secondaryContainer }]}>
            <MaterialCommunityIcons name="check" size={34} color={theme.colors.secondary} />
          </View>
          <AppText variant="bodyLg" align="center" color={theme.colors.onSurfaceVariant}>
            {t('auth.reset.successBody')}
          </AppText>
        </View>
        <Button label={t('onboarding.welcome.signIn')} onPress={() => router.replace('/(auth)/login')} />
      </AuthScreen>
    );
  }

  if (!token) {
    return (
      <AuthScreen title={t('auth.reset.openLinkTitle')} subtitle={t('auth.reset.openLinkBody')}>
        <Button label={t('onboarding.welcome.signIn')} onPress={() => router.replace('/(auth)/login')} />
        <Button
          label={t('auth.forgot.cta')}
          variant="ghost"
          onPress={() => router.replace('/(auth)/forgot-password')}
        />
      </AuthScreen>
    );
  }

  return (
    <AuthScreen title={t('auth.reset.title')}>
      <View style={styles.passwordBlock}>
        <TextField
          ref={passwordRef}
          label={t('auth.reset.newPassword')}
          password
          autoComplete="new-password"
          value={password}
          onChangeText={(value) => {
            setPassword(value);
            setPasswordError(null);
          }}
          error={passwordTooLong ? t('auth.passwordTooLong') : passwordError}
        />
        <PasswordChecklist password={password} />
      </View>
      <TextField
        ref={confirmRef}
        label={t('auth.reset.confirmPassword')}
        password
        value={confirm}
        onChangeText={setConfirm}
        error={confirmError ?? error?.message ?? null}
        traceId={error?.traceId ?? null}
      />
      <Button label={t('auth.reset.cta')} onPress={submit} loading={submitting} />
    </AuthScreen>
  );
}

const styles = StyleSheet.create({
  center: { alignItems: 'center', gap: 12, paddingVertical: 24 },
  passwordBlock: { gap: 10 },
  iconBubble: {
    width: 64,
    height: 64,
    borderRadius: 32,
    alignItems: 'center',
    justifyContent: 'center',
  },
});
