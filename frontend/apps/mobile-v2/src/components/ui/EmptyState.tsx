import { StyleSheet, View } from 'react-native';
import { Button } from './Button';
import { PulseMotif } from './PulseMotif';
import { SpokenText } from './Spoken';
import { useTheme } from '@/theme/ThemeProvider';

export interface EmptyStateProps {
  title: string;
  body?: string;
  ctaLabel?: string;
  onCtaPress?: () => void;
  /** The whole page is this state: its title is the heading. */
  heading?: boolean;
  /** It takes the place of what was being read: its title is said, or its body for `'body'`. */
  spoken?: boolean | 'body';
}

/** Pulse-motif empty state: one-line invitation + primary action (brief §7.15). */
export function EmptyState({
  title,
  body,
  ctaLabel,
  onCtaPress,
  heading = false,
  spoken = false,
}: EmptyStateProps) {
  const theme = useTheme();
  return (
    <View style={styles.container}>
      <PulseMotif size={140} />
      <SpokenText
        variant="titleMd"
        align="center"
        accessibilityRole={heading ? 'header' : undefined}
        spoken={spoken === true}
      >
        {title}
      </SpokenText>
      {body ? (
        <SpokenText
          variant="bodyMd"
          align="center"
          color={theme.colors.onSurfaceVariant}
          spoken={spoken === 'body'}
        >
          {body}
        </SpokenText>
      ) : null}
      {ctaLabel && onCtaPress ? (
        <Button label={ctaLabel} onPress={onCtaPress} block={false} size="md" style={styles.cta} />
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  container: { alignItems: 'center', gap: 10, paddingVertical: 32, paddingHorizontal: 24 },
  // Non-block buttons self-align flex-start; recenter inside the column.
  cta: { marginTop: 6, alignSelf: 'center' },
});
