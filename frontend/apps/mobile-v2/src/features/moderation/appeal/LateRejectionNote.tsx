import { StyleSheet } from 'react-native';
import { useRouter } from 'expo-router';
import { MODERATION_REASONS, type PublicSpot } from '@parkio/types';
import { AppText } from '@/components/ui/AppText';
import { Card } from '@/components/ui/Card';
import { PressableScale } from '@/components/ui/PressableScale';
import { appealRouteFor } from '@/features/moderation/appealRoute';
import { useT } from '@/i18n/LocaleProvider';
import { useTheme } from '@/theme/ThemeProvider';
import { caseReasonLabel } from './decisionLabels';
import { useLateSpotRejection } from './useLateSpotRejection';

/**
 * Tells the driver who shared a spot that a moderator rejected it after its listing had ended, why,
 * and where to appeal. Only for the caller's own spots. A reason without words for its owner is left
 * out.
 */
export function LateRejectionNote({ spot }: { spot: Pick<PublicSpot, 'id' | 'status'> }) {
  const t = useT();
  const router = useRouter();
  const { colors } = useTheme();
  const rejection = useLateSpotRejection(spot);
  if (!rejection) return null;
  const reason = (MODERATION_REASONS as readonly string[]).includes(rejection.reason)
    ? caseReasonLabel(rejection.reason, t)
    : null;
  const route = appealRouteFor(rejection.id);
  const linkLabel = t(rejection.appealable ? 'mySpots.appealDecision' : 'mySpots.seeDecision');
  return (
    <Card tone={1} padding={12} style={styles.card}>
      <AppText variant="bodySm" testID="late-rejection">
        {reason ? t('mySpots.lateRejectionReason', { reason }) : t('mySpots.lateRejection')}
      </AppText>
      {route ? (
        <PressableScale
          scaleTo={0.98}
          onPress={() => router.push(route)}
          accessibilityRole="link"
          accessibilityLabel={linkLabel}
          hitSlop={8}
          style={styles.link}
        >
          <AppText variant="labelMd" color={colors.primaryInk}>
            {linkLabel}
          </AppText>
        </PressableScale>
      ) : null}
    </Card>
  );
}

const styles = StyleSheet.create({
  card: { gap: 4 },
  link: { alignSelf: 'flex-start', paddingVertical: 4 },
});
