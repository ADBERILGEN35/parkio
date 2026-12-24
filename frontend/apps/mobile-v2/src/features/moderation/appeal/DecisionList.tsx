import { StyleSheet, View } from 'react-native';
import { MaterialCommunityIcons } from '@expo/vector-icons';
import type { CaseAboutMe } from '@parkio/types';
import { AppText } from '@/components/ui/AppText';
import { Button } from '@/components/ui/Button';
import { Card } from '@/components/ui/Card';
import { Chip } from '@/components/ui/Chip';
import { PressableScale } from '@/components/ui/PressableScale';
import { useLocale, useT } from '@/i18n/LocaleProvider';
import { formatDateTime, formatRelative } from '@/lib/time';
import { useTheme } from '@/theme/ThemeProvider';
import { appealDeadlineNote, caseReasonLabel, decisionSpotId, decisionTitle } from './decisionLabels';

export interface DecisionListProps {
  readonly cases: readonly CaseAboutMe[];
  readonly now: number;
  readonly onAppeal: (caseId: string) => void;
  /** Opens the page of a shared spot a decision is about; only where the app's pages can be opened. */
  readonly onOpenSpot?: (spotId: string) => void;
}

/**
 * The decisions about the user (#667): about their account, and about the spots they shared. Each
 * offers an appeal while one is possible and says until when; afterwards it shows the appeal's
 * state. Used by "Cezalar & itirazlar" and by the suspended screen, which reads the list with its
 * own session.
 */
export function DecisionList({ cases, now, onAppeal, onOpenSpot }: DecisionListProps) {
  return (
    <>
      {cases.map((item) => (
        <DecisionItem key={item.id} item={item} now={now} onAppeal={onAppeal} onOpenSpot={onOpenSpot} />
      ))}
    </>
  );
}

function DecisionItem({
  item,
  now,
  onAppeal,
  onOpenSpot,
}: {
  item: CaseAboutMe;
  now: number;
  onAppeal: (caseId: string) => void;
  onOpenSpot?: (spotId: string) => void;
}) {
  const theme = useTheme();
  const t = useT();
  const { locale } = useLocale();
  const { colors } = theme;
  const reason = caseReasonLabel(item.reason, t);
  const deadline = appealDeadlineNote(item, now);
  const spotId = decisionSpotId(item);

  return (
    <Card padding={14} style={styles.card}>
      <View style={styles.header}>
        <MaterialCommunityIcons name="gavel" size={18} color={colors.error} />
        <AppText variant="bodyMd" style={styles.title} numberOfLines={2}>
          {decisionTitle(item, t)}
        </AppText>
        <AppText variant="labelSm" color={colors.outline}>
          {formatRelative(item.resolvedAt, now, locale)}
        </AppText>
      </View>
      <View style={styles.footer}>
        {reason ? <Chip icon="flag-outline" label={reason} size="sm" /> : null}
        <AppText variant="labelSm" color={colors.outline} numberOfLines={1} style={styles.mono}>
          {item.id}
        </AppText>
      </View>
      {deadline ? (
        <AppText variant="labelSm" color={colors.onSurfaceVariant}>
          {t(deadline.kind === 'until' ? 'reports.appealDeadline' : 'reports.appealPeriodEnded', {
            date: formatDateTime(deadline.at, locale),
          })}
        </AppText>
      ) : null}
      {spotId && onOpenSpot ? (
        <PressableScale
          scaleTo={0.98}
          onPress={() => onOpenSpot(spotId)}
          // Drawn 24 dp high.
          hitSlop={10}
          accessibilityRole="link"
          accessibilityLabel={t('reports.viewSpot')}
          style={styles.spotLink}
        >
          <AppText variant="labelMd" color={colors.primaryInk}>
            {t('reports.viewSpot')}
          </AppText>
        </PressableScale>
      ) : null}
      {item.appealable ? (
        <Button
          label={t('reports.appeal.cta')}
          variant="tonal"
          size="sm"
          block={false}
          onPress={() => onAppeal(item.id)}
        />
      ) : item.appealStatus ? (
        <Chip icon="scale-balance" label={t(`reports.appeal.${item.appealStatus}`)} size="sm" />
      ) : null}
    </Card>
  );
}

const styles = StyleSheet.create({
  card: { gap: 8 },
  header: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  title: { flex: 1, fontFamily: 'Inter_600SemiBold' },
  footer: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  mono: { flex: 1 },
  spotLink: { alignSelf: 'flex-start', paddingVertical: 4 },
});
