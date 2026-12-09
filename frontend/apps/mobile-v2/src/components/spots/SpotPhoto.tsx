import { useState } from 'react';
import { Image, StyleSheet, View, type ImageStyle, type StyleProp, type ViewStyle } from 'react-native';
import { MaterialCommunityIcons } from '@expo/vector-icons';
import { AppText } from '@/components/ui/AppText';
import { Button } from '@/components/ui/Button';
import { useT } from '@/i18n/LocaleProvider';
import { useTheme } from '@/theme/ThemeProvider';

export interface SpotPhotoProps {
  /** Signed photo URL; null while it loads or when the spot has none. */
  uri: string | null | undefined;
  /** The signed URL itself could not be fetched. */
  linkFailed?: boolean;
  /** Fetches a new signed URL; without it the failed state offers no retry. */
  onRetry?: () => void;
  style?: StyleProp<ViewStyle>;
  imageStyle?: StyleProp<ImageStyle>;
  iconSize?: number;
}

/**
 * A spot photo that says when it cannot be shown. A signed URL can expire or point at a host
 * the phone cannot reach; then the tile shows a broken-image icon and, when possible, a retry
 * that asks for a new URL instead of staying an empty square.
 */
export function SpotPhoto({ uri, linkFailed = false, onRetry, style, imageStyle, iconSize = 40 }: SpotPhotoProps) {
  const t = useT();
  const { colors } = useTheme();
  const [failedUri, setFailedUri] = useState<string | null>(null);
  const failed = linkFailed || (uri != null && failedUri === uri);

  if (uri && !failed) {
    return (
      <View style={style}>
        <Image
          source={{ uri }}
          style={[styles.fill, imageStyle]}
          resizeMode="cover"
          onError={() => setFailedUri(uri)}
        />
      </View>
    );
  }

  return (
    <View style={[style, styles.center]}>
      <View
        accessible={failed}
        accessibilityRole={failed ? 'image' : undefined}
        accessibilityLabel={failed ? t('spot.photo.brokenLabel') : undefined}
      >
        <MaterialCommunityIcons
          name={failed ? 'image-broken-variant' : 'image-outline'}
          size={iconSize}
          color={colors.outline}
        />
      </View>
      {failed ? (
        <>
          <AppText variant="labelSm" color={colors.onSurfaceVariant} align="center">
            {t('spot.photo.loadFailed')}
          </AppText>
          {onRetry ? (
            <Button
              label={t('common.retry')}
              size="sm"
              variant="tonal"
              onPress={() => {
                setFailedUri(null);
                onRetry();
              }}
            />
          ) : null}
        </>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  fill: { width: '100%', height: '100%' },
  center: { alignItems: 'center', justifyContent: 'center', gap: 6, padding: 8 },
});
