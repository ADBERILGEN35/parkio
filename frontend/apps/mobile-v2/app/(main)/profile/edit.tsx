import { useEffect, useRef, useState } from 'react';
import { ScrollView, StyleSheet, View } from 'react-native';
import { SafeAreaView, useSafeAreaInsets } from 'react-native-safe-area-context';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { QueryFailureState, queryScreenState } from '@/components/feedback/QueryFailureState';
import { AppText } from '@/components/ui/AppText';
import { Badge } from '@/components/ui/Badge';
import { Button } from '@/components/ui/Button';
import { ScreenHeader } from '@/components/ui/ScreenHeader';
import { Skeleton } from '@/components/ui/Skeleton';
import { TextField } from '@/components/ui/TextField';
import { meKeys } from '@/data/keys';
import { myProfileQueryOptions } from '@/data/query-options/me';
import { useT } from '@/i18n/LocaleProvider';
import { describeApiError } from '@/lib/apiErrors';
import { usersApi } from '@/services/api';
import { useAuthStore } from '@/state/authStore';
import { useToast } from '@/providers/ToastProvider';
import { useTheme } from '@/theme/ThemeProvider';

export default function ProfileEditScreen() {
  const theme = useTheme();
  const t = useT();
  const toast = useToast();
  const queryClient = useQueryClient();
  const user = useAuthStore((s) => s.user);
  const insets = useSafeAreaInsets();
  const { colors } = theme;

  const profile = useQuery(myProfileQueryOptions());
  // Save sends every field, so the form needs the stored ones first.
  const screenState = queryScreenState(profile);
  const [displayName, setDisplayName] = useState('');
  const [phone, setPhone] = useState('');
  const [city, setCity] = useState('');
  // The stored values the form shows, and whether the user has typed since: a cached profile
  // fills the form at once, and a refetch with newer values replaces it until the user types.
  const loaded = useRef<{ displayName: string; phoneNumber: string; city: string } | null>(null);
  const edited = useRef(false);

  useEffect(() => {
    if (profile.data && !edited.current) {
      const stored = {
        displayName: profile.data.displayName ?? '',
        phoneNumber: profile.data.phoneNumber ?? '',
        city: profile.data.city ?? '',
      };
      loaded.current = stored;
      setDisplayName(stored.displayName);
      setPhone(stored.phoneNumber);
      setCity(stored.city);
    }
  }, [profile.data]);

  const edit = (setter: (value: string) => void) => (value: string) => {
    edited.current = true;
    setter(value);
  };

  const save = useMutation({
    mutationFn: () => {
      // Only the fields the user changed: an omitted field stays as stored, so a value changed
      // elsewhere meanwhile is not overwritten with the one this form loaded.
      const next = { displayName: displayName.trim(), phoneNumber: phone.trim(), city: city.trim() };
      const before = loaded.current;
      const body = before
        ? Object.fromEntries(
            (Object.keys(next) as (keyof typeof next)[])
              .filter((field) => next[field] !== before[field].trim())
              .map((field) => [field, next[field]]),
          )
        : next;
      return usersApi.updateMyProfile(Object.keys(body).length > 0 ? body : { displayName: next.displayName });
    },
    onSuccess: (updated) => {
      edited.current = false;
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
            onChangeText={edit(setDisplayName)}
            maxLength={50}
          />
          <TextField
            label={t('profile.account.phone')}
            keyboardType="phone-pad"
            value={phone}
            onChangeText={edit(setPhone)}
            maxLength={32}
          />
          <TextField label={t('profile.account.city')} value={city} onChangeText={edit(setCity)} maxLength={80} />
          <Button
            label={t('common.save')}
            onPress={() => save.mutate()}
            loading={save.isPending}
            disabled={displayName.trim().length < 2}
          />
        </ScrollView>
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
