import { useCallback, useEffect, useState } from 'react';
import { AppState, Linking, StyleSheet, View } from 'react-native';
import { AppText } from '@/components/ui/AppText';
import { Button } from '@/components/ui/Button';
import { useT } from '@/i18n/LocaleProvider';
import {
  readPushPermission,
  registerForPushNotifications,
  requestPushPermissions,
  type PushPermission,
} from '@/services/pushNotifications';
import { useTheme } from '@/theme/ThemeProvider';

/** Under the switch for push notifications: the phone's own refusal, which the switch cannot lift. */
export function PushPermissionNotice() {
  const t = useT();
  const { colors } = useTheme();
  const [permission, setPermission] = useState<PushPermission | null>(null);
  const [asking, setAsking] = useState(false);
  const read = useCallback(() => readPushPermission().then(setPermission), []);
  useEffect(() => {
    void read();
    // Also on the way back from the phone's settings.
    const subscription = AppState.addEventListener('change', (state) => {
      if (state === 'active') void read();
    });
    return () => subscription.remove();
  }, [read]);

  if (permission === null || permission === 'granted') return null;

  const ask = async () => {
    setAsking(true);
    await requestPushPermissions();
    await read();
    setAsking(false);
    void registerForPushNotifications();
  };
  const askable = permission === 'askable';
  return (
    <View style={styles.notice}>
      <AppText variant="bodySm" color={colors.onSurface}>
        {t('profile.prefs.phoneRefuses')}
      </AppText>
      <Button
        label={t(askable ? 'profile.prefs.askPermission' : 'map.permission.openSettings')}
        size="sm"
        variant="tonal"
        // Pressed twice, the phone would ask again right after a "no", and a second "no" is final on Android.
        loading={asking}
        onPress={() => void (askable ? ask() : Linking.openSettings())}
      />
    </View>
  );
}

const styles = StyleSheet.create({
  notice: { gap: 8, alignItems: 'flex-start' },
});
