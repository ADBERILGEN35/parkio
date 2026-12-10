import { StyleSheet, View } from 'react-native';
import { LinearGradient } from 'expo-linear-gradient';
import { useT } from '@/i18n/LocaleProvider';
import { useTheme } from '@/theme/ThemeProvider';

export interface LevelProgressBarProps {
  /** Progress fraction in [0,1] toward the next level. */
  fraction: number;
  height?: number;
  /** What a screen reader calls the bar; "Seviye ilerlemesi" by default. */
  accessibilityLabel?: string;
}

/** Horizontal level progress: #0050CB → #0066FF gradient on the fixed-dim track. */
export function LevelProgressBar({ fraction, height = 8, accessibilityLabel }: LevelProgressBarProps) {
  const theme = useTheme();
  const t = useT();
  const clamped = Math.min(1, Math.max(0, fraction));
  return (
    <View
      style={[
        styles.track,
        { height, borderRadius: height / 2, backgroundColor: theme.colors.ringTrack },
      ]}
      accessibilityRole="progressbar"
      accessibilityLabel={accessibilityLabel ?? t('common.levelProgress')}
      accessibilityValue={{ min: 0, max: 100, now: Math.round(clamped * 100) }}
    >
      <LinearGradient
        colors={['#0050CB', '#0066FF']}
        start={{ x: 0, y: 0.5 }}
        end={{ x: 1, y: 0.5 }}
        style={{
          width: `${Math.max(clamped * 100, clamped > 0 ? 4 : 0)}%`,
          height,
          borderRadius: height / 2,
        }}
      />
    </View>
  );
}

const styles = StyleSheet.create({
  track: { width: '100%', overflow: 'hidden' },
});
