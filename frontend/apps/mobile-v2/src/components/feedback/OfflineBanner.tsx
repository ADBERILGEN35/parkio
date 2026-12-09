import { useEffect, useRef } from 'react';
import { AccessibilityInfo, StyleSheet, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import Animated, { FadeInDown, FadeOutDown } from 'react-native-reanimated';
import { MaterialCommunityIcons } from '@expo/vector-icons';
import { AppText } from '@/components/ui/AppText';
import { useOnlineStatus } from '@/hooks/useOnlineStatus';
import { useT } from '@/i18n/LocaleProvider';
import { radius, shadows } from '@/theme/tokens';
import { useTheme } from '@/theme/ThemeProvider';

/** How long the device must stay offline before it is said, and online before it can be said again. */
export const OFFLINE_ANNOUNCE_DELAY_MS = 2_000;
export const ONLINE_RESET_DELAY_MS = 10_000;

/**
 * Says "no connection" once per offline period: only when it lasts, and not again for a network
 * that flaps, until the device has been online for a while in between.
 */
function useOfflineAnnouncement(online: boolean, message: string) {
  const announced = useRef(false);
  useEffect(() => {
    const timer = online
      ? setTimeout(() => (announced.current = false), ONLINE_RESET_DELAY_MS)
      : setTimeout(() => {
          if (!announced.current) {
            announced.current = true;
            AccessibilityInfo.announceForAccessibility(message);
          }
        }, OFFLINE_ANNOUNCE_DELAY_MS);
    return () => clearTimeout(timer);
  }, [online, message]);
}

/** `bottom`: above where the tab bar is; `top`: below the status bar. */
export type OfflineBannerPlacement = 'bottom' | 'top';

/** Floating pill while the device is offline, above the tab bar unless told otherwise. */
export function OfflineBanner({ placement = 'bottom' }: { placement?: OfflineBannerPlacement } = {}) {
  const online = useOnlineStatus();
  const theme = useTheme();
  const t = useT();
  const insets = useSafeAreaInsets();
  useOfflineAnnouncement(online, t('common.offline'));

  if (online) {
    return null;
  }

  return (
    <View
      testID="offline-pill"
      pointerEvents="none"
      style={[styles.host, placement === 'top' ? { top: insets.top + 8 } : { bottom: insets.bottom + 92 }]}
    >
      <Animated.View
        entering={FadeInDown.duration(250)}
        exiting={FadeOutDown.duration(200)}
        style={[styles.pill, { backgroundColor: theme.colors.inverseSurface }, shadows.ambientDeep]}
      >
        <MaterialCommunityIcons name="wifi-off" size={16} color={theme.colors.onInverseSurface} />
        <AppText variant="bodySm" color={theme.colors.onInverseSurface}>
          {t('common.offline')}
        </AppText>
      </Animated.View>
    </View>
  );
}

const styles = StyleSheet.create({
  host: { position: 'absolute', left: 0, right: 0, alignItems: 'center', zIndex: 90 },
  pill: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    paddingHorizontal: 14,
    paddingVertical: 8,
    borderRadius: radius.pill,
  },
});
