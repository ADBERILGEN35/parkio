import { useRef, useState } from 'react';
import { ScrollView, StyleSheet, View, type TextInput } from 'react-native';
import { useRouter } from 'expo-router';
import { SafeAreaView, useSafeAreaInsets } from 'react-native-safe-area-context';
// eslint-disable-next-line no-restricted-imports -- ends the session itself, and checks whose it is
import { useMutation } from '@tanstack/react-query';
import { NetworkError, TimeoutError, isParkioApiError } from '@parkio/api-client';
import { isStrongPassword, isWithinPasswordByteLimit } from '@parkio/validation';
import { useAnnounceOnIos } from '@/components/ui/announce';
import { AppText } from '@/components/ui/AppText';
import { Button } from '@/components/ui/Button';
import { KeyboardSpace } from '@/components/ui/KeyboardSpace';
import { ScreenHeader } from '@/components/ui/ScreenHeader';
import { TextField } from '@/components/ui/TextField';
import { SessionEndedError } from '@/data/useSessionMutation';
import { PasswordChecklist } from '@/features/auth/PasswordChecklist';
import { useT } from '@/i18n/LocaleProvider';
import { describeApiError } from '@/lib/apiErrors';
import { authApi } from '@/services/api';
import { signOut } from '@/services/auth';
import {
  hasPushRegistration,
  registerForPushNotifications,
  unregisterPushToken,
} from '@/services/pushNotifications';
import { useToast } from '@/providers/ToastProvider';
import { useAuthStore } from '@/state/authStore';
import { useTheme } from '@/theme/ThemeProvider';

type PasswordField = 'current' | 'new';

/**
 * The field a refusal is about; anything else (network, server, rate limit) is about the form.
 * An older auth-service answers a wrong current password with INVALID_CREDENTIALS, the sign-in code.
 */
const FIELD_BY_CODE: Readonly<Record<string, PasswordField>> = {
  CURRENT_PASSWORD_INCORRECT: 'current',
  INVALID_CREDENTIALS: 'current',
  PASSWORD_UNCHANGED: 'new',
  WEAK_PASSWORD: 'new',
  PASSWORD_TOO_LONG: 'new',
};

function errorField(error: unknown): PasswordField | null {
  return isParkioApiError(error) ? (FIELD_BY_CODE[error.code] ?? null) : null;
}

/**
 * No answer arrived, or the gateway got none from the service behind it, so the server may have
 * changed the password (CT-3). A 503 with a code of its own was turned away before that.
 */
function answerLost(error: unknown): boolean {
  if (error instanceof TimeoutError || error instanceof NetworkError) return true;
  if (!isParkioApiError(error)) return false;
  return (
    error.status === 502 ||
    error.status === 504 ||
    (error.status === 503 && (error.code === 'SERVICE_UNAVAILABLE' || error.code === 'UNKNOWN_ERROR'))
  );
}

export default function ChangePasswordScreen() {
  const theme = useTheme();
  const t = useT();
  const router = useRouter();
  const toast = useToast();
  const insets = useSafeAreaInsets();
  const [currentPassword, setCurrentPassword] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [error, setError] = useState<{
    message: string;
    traceId: string | null;
    field: PasswordField | null;
  } | null>(null);
  const currentRef = useRef<TextInput>(null);
  const newRef = useRef<TextInput>(null);
  const formError = error && !error.field ? error : null;
  useAnnounceOnIos(formError?.message);
  // The auth service rejects passwords over 72 UTF-8 bytes (CL-F36): say so while typing.
  const newPasswordTooLong = !isWithinPasswordByteLimit(newPassword);

  // A successful change revokes every session on the server, this one included (#672). Like
  // web, the app then signs out and says why. This device's push token is released first, while
  // the session can still authorize that; a failed change takes back a registration it released. The
  // change ends this session on the server, so from the first step to the local sign-out this is
  // the user's own sign-out: a request refused in between must not add "your session ended".
  const change = useMutation({
    mutationFn: async () => {
      const { beginUserSignOut, sessionGeneration } = useAuthStore.getState();
      // 0: this session is open. 1: it has ended. More: somebody has signed in since.
      const sessionsSince = () => useAuthStore.getState().sessionGeneration - sessionGeneration;
      const release = beginUserSignOut();
      try {
        const released = hasPushRegistration();
        await unregisterPushToken();
        // The passwords never go out under another session.
        if (sessionsSince() > 0) throw new SessionEndedError();
        try {
          await authApi.changePassword({ currentPassword, newPassword });
        } catch (error) {
          if (answerLost(error)) {
            useAuthStore.getState().notePasswordOutcomeUnknown(sessionGeneration);
          } else if (sessionsSince() > 0) {
            // This page is gone with the session: that end is what there is to say.
            throw new SessionEndedError();
          }
          if (released && sessionsSince() === 0) {
            void registerForPushNotifications();
          }
          throw error;
        }
        // The change closes every session, so this one can end before the answer is here: that is
        // still the end of the change. The next person's session is not.
        if (sessionsSince() > 1) throw new SessionEndedError();
        await signOut();
      } finally {
        release();
      }
    },
    onSuccess: () => {
      toast.show(t('profile.password.changed'), 'success');
      router.replace('/(auth)/login');
    },
    onError: (raw) => {
      if (raw instanceof SessionEndedError) {
        // It ended by itself, inside the person's own sign-out, where no reason is noted: the main layout would open
        // the welcome page without a word. Somebody else who has signed in since gets neither page nor message.
        if (useAuthStore.getState().status === 'anonymous') {
          useAuthStore.setState({ sessionEndReason: 'expired' });
          router.replace('/(auth)/login');
        }
        return;
      }
      if (answerLost(raw)) {
        // "Try again" alone could lock the driver out: every session is closed after a change.
        setError({ message: t('profile.password.outcomeUnknown'), traceId: null, field: null });
        return;
      }
      const field = errorField(raw);
      const described = describeApiError(raw, t);
      // The catalogue text names e-mail and password (sign-in); this screen has no e-mail field.
      setError(
        field === 'current'
          ? { ...described, message: t('profile.password.currentIncorrect'), field }
          : { ...described, field },
      );
      if (field) (field === 'current' ? currentRef : newRef).current?.focus();
    },
  });

  return (
    <SafeAreaView style={[styles.safe, { backgroundColor: theme.colors.background }]} edges={['top']}>
      <ScreenHeader title={t('profile.password.title')} />
      <KeyboardSpace>
        <ScrollView
          contentContainerStyle={[styles.scroll, { paddingBottom: insets.bottom + 24 }]}
          keyboardShouldPersistTaps="handled"
          automaticallyAdjustKeyboardInsets
        >
          <TextField
            ref={currentRef}
            label={t('profile.password.current')}
            password
            autoComplete="current-password"
            value={currentPassword}
            onChangeText={setCurrentPassword}
            error={error?.field === 'current' ? error.message : null}
            traceId={error?.field === 'current' ? error.traceId : null}
          />
          <View style={styles.newBlock}>
            <TextField
              ref={newRef}
              label={t('profile.password.new')}
              password
              autoComplete="new-password"
              value={newPassword}
              onChangeText={setNewPassword}
              error={
                newPasswordTooLong
                  ? t('auth.passwordTooLong')
                  : error?.field === 'new'
                    ? error.message
                    : null
              }
              traceId={!newPasswordTooLong && error?.field === 'new' ? error.traceId : null}
            />
            <PasswordChecklist password={newPassword} />
          </View>
          {formError ? (
            <View style={styles.formError} accessibilityLiveRegion="polite" accessibilityRole="alert">
              <AppText variant="bodyMd" color={theme.colors.error}>
                {formError.message}
              </AppText>
              {formError.traceId ? (
                <AppText variant="labelSm" color={theme.colors.onSurfaceVariant} numberOfLines={1}>
                  {t('common.error.trace', { id: formError.traceId })}
                </AppText>
              ) : null}
            </View>
          ) : null}
          <Button
            label={t('common.save')}
            onPress={() => {
              setError(null);
              change.mutate();
            }}
            loading={change.isPending}
            disabled={currentPassword.length === 0 || newPasswordTooLong || !isStrongPassword(newPassword)}
          />
        </ScrollView>
      </KeyboardSpace>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  safe: { flex: 1 },
  scroll: { padding: 20, paddingTop: 8, gap: 16 },
  newBlock: { gap: 10 },
  formError: { gap: 4 },
});
