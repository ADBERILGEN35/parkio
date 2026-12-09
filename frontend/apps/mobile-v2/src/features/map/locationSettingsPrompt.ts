import { Alert, Linking } from 'react-native';
import type { Translator } from '@/i18n/LocaleProvider';

/**
 * Location access was refused for good, so the system dialog no longer appears: say so and
 * offer the app's settings page, instead of a locate button that does nothing.
 */
export function promptLocationSettings(t: Translator): void {
  Alert.alert(t('map.permission.blockedTitle'), t('map.permission.blockedBody'), [
    { text: t('common.cancel'), style: 'cancel' },
    { text: t('map.permission.openSettings'), onPress: () => void Linking.openSettings() },
  ]);
}
