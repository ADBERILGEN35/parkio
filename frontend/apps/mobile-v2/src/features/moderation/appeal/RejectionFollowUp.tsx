import { StyleSheet } from 'react-native';
import { useRouter } from 'expo-router';
import type { PublicSpot } from '@parkio/types';
import { AppText } from '@/components/ui/AppText';
import { Card } from '@/components/ui/Card';
import { PressableScale } from '@/components/ui/PressableScale';
import { appealRouteFor } from '@/features/moderation/appealRoute';
import { useShareSessionStore } from '@/features/share/shareSessionStore';
import { useT } from '@/i18n/LocaleProvider';
import { useTheme } from '@/theme/ThemeProvider';
import { caseReasonLabel } from './decisionLabels';
import { useSpotRejectionDecision } from './useSpotRejectionDecision';

/** The app's minimum touch target (44pt, as `IconButton`). */
const MIN_TOUCH_TARGET = 44;

/**
 * What the driver who shared a refused spot can do next. After the automatic check: share the place
 * again with a new photo (D-B4). After a moderator's decision: read why, and appeal it. Only for the
 * caller's own spots.
 */
export function RejectionFollowUp({ spot }: { spot: Pick<PublicSpot, 'id' | 'status' | 'rejection'> }) {
  const t = useT();
  const router = useRouter();
  const decision = useSpotRejectionDecision(spot);
  if (spot.status === 'REJECTED' && spot.rejection?.source === 'AI_POLICY') {
    return (
      <FollowUp
        text={t('rejection.shareAgain')}
        action={t('map.empty.cta')}
        onPress={() => {
          useShareSessionStore.getState().begin('my-spots', '/(main)/(tabs)/my-spots');
          router.push({ pathname: '/(main)/share', params: { source: 'camera' } });
        }}
      />
    );
  }
  if (!decision) return null;
  // AI_UNCERTAIN says why a person looked at the spot, not why that person refused it.
  const reason = decision.reason === 'AI_UNCERTAIN' ? null : caseReasonLabel(decision.reason, t);
  const route = appealRouteFor(decision.id);
  return (
    <FollowUp
      testID="late-rejection"
      text={[
        // A refused spot says in its own words that a moderator rejected it.
        spot.status === 'REJECTED' ? '' : t('mySpots.lateRejection'),
        reason ? t('mySpots.decisionReason', { reason }) : '',
      ]
        .filter(Boolean)
        .join(' ')}
      action={t(decision.appealable ? 'mySpots.appealDecision' : 'mySpots.seeDecision')}
      onPress={route ? () => router.push(route) : undefined}
    />
  );
}

function FollowUp({
  text,
  action,
  onPress,
  testID,
}: {
  text: string;
  action: string;
  onPress?: () => void;
  testID?: string;
}) {
  const { colors } = useTheme();
  if (!text && !onPress) return null;
  return (
    <Card tone={1} padding={12} style={onPress ? styles.cardWithLink : undefined}>
      {text ? (
        <AppText variant="bodySm" testID={testID}>
          {text}
        </AppText>
      ) : null}
      {onPress ? (
        <PressableScale
          scaleTo={0.98}
          onPress={onPress}
          accessibilityRole="link"
          accessibilityLabel={action}
          style={styles.link}
        >
          <AppText variant="labelMd" color={colors.primaryInk}>
            {action}
          </AppText>
        </PressableScale>
      ) : null}
    </Card>
  );
}

const styles = StyleSheet.create({
  // The link brings its own space above and below its text.
  cardWithLink: { paddingBottom: 0 },
  link: { alignSelf: 'flex-start', minHeight: MIN_TOUCH_TARGET, justifyContent: 'center' },
});
