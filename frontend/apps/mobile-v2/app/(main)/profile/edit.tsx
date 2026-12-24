import { useState } from 'react';
import { ScrollView, StyleSheet, View } from 'react-native';
import { SafeAreaView, useSafeAreaInsets } from 'react-native-safe-area-context';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import type { Profile, UpdateProfileRequest } from '@parkio/types';
import {
  hasControlCharacter,
  isValidDisplayName,
  isValidPhoneNumber,
  normalizePhoneNumber,
  stripDisplayName,
} from '@parkio/validation';
import { QueryFailureState, queryScreenState } from '@/components/feedback/QueryFailureState';
import { AppText } from '@/components/ui/AppText';
import { Badge } from '@/components/ui/Badge';
import { Button } from '@/components/ui/Button';
import { KeyboardSpace } from '@/components/ui/KeyboardSpace';
import { ScreenHeader } from '@/components/ui/ScreenHeader';
import { Skeleton } from '@/components/ui/Skeleton';
import { TextField } from '@/components/ui/TextField';
import { meKeys } from '@/data/keys';
import { myProfileQueryOptions } from '@/data/query-options/me';
import { useSessionMutation } from '@/data/useSessionMutation';
import { useT } from '@/i18n/LocaleProvider';
import { describeApiError } from '@/lib/apiErrors';
import { usersApi } from '@/services/api';
import { useAuthStore } from '@/state/authStore';
import { useToast } from '@/providers/ToastProvider';
import { useTheme } from '@/theme/ThemeProvider';

interface ProfileFields {
  displayName: string;
  phoneNumber: string;
  city: string;
}

const PROFILE_FIELDS: (keyof ProfileFields)[] = ['displayName', 'phoneNumber', 'city'];
const EMPTY_FIELDS: ProfileFields = { displayName: '', phoneNumber: '', city: '' };

function storedFields(profile: Profile): ProfileFields {
  return {
    displayName: profile.displayName ?? '',
    phoneNumber: profile.phoneNumber ?? '',
    city: profile.city ?? '',
  };
}

/**
 * A value of `field` as user-service stores it, and as it is sent: the phone in its normalised form
 * (C15; empty removes it), the name stripped as the server does (C22; not `trim()`, which also takes
 * off no-break spaces), the city trimmed.
 */
function storedValue(field: keyof ProfileFields, value: string): string {
  if (field === 'phoneNumber') return normalizePhoneNumber(value);
  return field === 'displayName' ? stripDisplayName(value) : value.trim();
}

/** Whether two values are the same once stored: a stored phone typed in another format is no change. */
function sameValue(field: keyof ProfileFields, a: string, b: string): boolean {
  return storedValue(field, a) === storedValue(field, b);
}

/**
 * Each field the user has not changed since `before` takes the newer stored value. Compared as
 * user-service stores them, so a saved "Ankara " counts as the stored "Ankara".
 */
function followUntouched(current: ProfileFields, before: ProfileFields | null, stored: ProfileFields): ProfileFields {
  const next = { ...current };
  for (const field of PROFILE_FIELDS) {
    if (before === null || sameValue(field, current[field], before[field])) next[field] = stored[field];
  }
  return next;
}

function changedFields(current: ProfileFields, stored: ProfileFields): UpdateProfileRequest {
  const body: UpdateProfileRequest = {};
  for (const field of PROFILE_FIELDS) {
    if (!sameValue(field, current[field], stored[field])) body[field] = storedValue(field, current[field]);
  }
  return body;
}

export default function ProfileEditScreen() {
  const theme = useTheme();
  const t = useT();
  const toast = useToast();
  const queryClient = useQueryClient();
  const user = useAuthStore((s) => s.user);
  const insets = useSafeAreaInsets();
  const { colors } = theme;

  const profile = useQuery(myProfileQueryOptions());
  // Save sends what differs from the stored values, so the form needs them first.
  const screenState = queryScreenState(profile);
  // `loaded`: the stored values the form was last filled from. A field still equal to them follows
  // every newer stored value; a field the user changed keeps their text.
  const [form, setForm] = useState<{
    values: ProfileFields;
    loaded: ProfileFields | null;
    source: Profile | undefined;
  }>({ values: EMPTY_FIELDS, loaded: null, source: undefined });
  if (profile.data && profile.data !== form.source) {
    // Newer stored data (a refetch, or this form's own save): adjust the form during render.
    const stored = storedFields(profile.data);
    setForm({ values: followUntouched(form.values, form.loaded, stored), loaded: stored, source: profile.data });
  }
  const { values, loaded } = form;

  const setField = (field: keyof ProfileFields) => (value: string) =>
    setForm((current) => ({ ...current, values: { ...current.values, [field]: value } }));

  const { displayName, phoneNumber: phone, city } = values;
  // Only the fields the user changed: an omitted field stays as stored, so a value changed
  // elsewhere is never written back with an older one.
  const changes: UpdateProfileRequest = loaded ? changedFields(values, loaded) : {};
  // C22: a changed name follows user-service's rule. The stored one passes as it is, even one saved
  // before the rule; a control character is refused, never trimmed away.
  const nameChanged = 'displayName' in changes;
  const nameInvalid = nameChanged && hasControlCharacter(displayName);
  const nameLengthWrong = nameChanged && !nameInvalid && !isValidDisplayName(displayName);
  const nothingToSave = Object.keys(changes).length === 0;
  // C15: only a phone the user changed is checked; one stored before the rule never blocks a save.
  const phoneInvalid = 'phoneNumber' in changes && !isValidPhoneNumber(phone);
  const [phoneError, setPhoneError] = useState(false);

  const save = useSessionMutation({
    // `sent`: the form as it was when Save was pressed.
    mutationFn: ({ body }: { body: UpdateProfileRequest; sent: ProfileFields }) => usersApi.updateMyProfile(body),
    onSuccess: (updated, { sent }) => {
      // Show the values as stored (trimmed), in each field the user has not typed in since.
      const stored = storedFields(updated);
      setForm((current) => {
        const values = { ...current.values };
        for (const field of PROFILE_FIELDS) {
          if (values[field] === sent[field]) values[field] = stored[field];
        }
        return { ...current, values };
      });
      // The refill that follows keeps anything typed while the request was in flight.
      queryClient.setQueryData(meKeys.profile(), updated);
      toast.show(t('profile.account.saved'), 'success');
    },
    onError: (error) => toast.show(describeApiError(error, t).message, 'error'),
  });

  return (
    <SafeAreaView style={[styles.safe, { backgroundColor: colors.background }]} edges={['top']}>
      <ScreenHeader title={t('profile.menu.account')} />
      {screenState === 'offline' || screenState === 'error' ? (
        <QueryFailureState
          state={screenState}
          error={profile.error}
          title={t('profile.account.loadError')}
          onRetry={() => void profile.refetch()}
        />
      ) : screenState === 'loading' ? (
        <View style={styles.loading}>
          <Skeleton height={72} radius={16} />
          <Skeleton height={110} radius={16} />
        </View>
      ) : (
        <KeyboardSpace>
          <ScrollView
            contentContainerStyle={[styles.scroll, { paddingBottom: insets.bottom + 24 }]}
            keyboardShouldPersistTaps="handled"
            automaticallyAdjustKeyboardInsets
          >
            <View style={styles.emailRow}>
              <AppText variant="bodyMd" color={colors.onSurfaceVariant} style={styles.email} numberOfLines={1}>
                {user?.email}
              </AppText>
              <Badge
                label={t('profile.account.emailVerified')}
                icon="check-decagram-outline"
                fg={colors.secondary}
                bg={colors.secondaryContainer}
                size="sm"
              />
            </View>
            <TextField
              label={t('profile.account.displayName')}
              placeholder={t('profile.account.displayNamePlaceholder')}
              value={displayName}
              onChangeText={setField('displayName')}
              maxLength={50}
              error={nameInvalid ? t('common.error.fieldInvalid', { label: t('profile.account.displayName') }) : null}
            />
            <TextField
              label={t('profile.account.phone')}
              keyboardType="phone-pad"
              value={phone}
              onChangeText={(value) => {
                setField('phoneNumber')(value);
                setPhoneError(false);
              }}
              onBlur={() => setPhoneError(phoneInvalid)}
              maxLength={32}
              helper={t('profile.account.phoneRule')}
              error={phoneError ? t('profile.account.phoneInvalid') : null}
            />
            <TextField label={t('profile.account.city')} value={city} onChangeText={setField('city')} maxLength={80} />
            <Button
              label={t('common.save')}
              onPress={() => {
                if (phoneInvalid) setPhoneError(true);
                if (phoneInvalid || nameInvalid) return;
                save.mutate({ body: changes, sent: values });
              }}
              loading={save.isPending}
              disabled={nothingToSave || nameLengthWrong}
            />
          </ScrollView>
        </KeyboardSpace>
      )}
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  safe: { flex: 1 },
  loading: { padding: 20, gap: 12 },
  scroll: { padding: 20, paddingTop: 8, gap: 16 },
  emailRow: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  email: { flexShrink: 1 },
});
