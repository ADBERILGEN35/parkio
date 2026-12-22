import { Pressable, StyleSheet, View } from 'react-native';
import { MaterialCommunityIcons } from '@expo/vector-icons';
import {
  occupancyPresentationKind,
  recommendationCommunityStatusKey,
  recommendationReasonKey,
  recommendationTitleKey,
  type MunicipalFreshnessClock,
  type MunicipalOccupancyPresentationKind,
} from '@parkio/geo';
import type { ParkingCandidate } from '@parkio/types';
import { municipalParkTarget } from '@parkio/validation';
import { AppText } from '@/components/ui/AppText';
import { Button } from '@/components/ui/Button';
import { Chip } from '@/components/ui/Chip';
import { useParkHereAtTarget } from '@/features/parking/useParkHereAtTarget';
import { useLocale, useT } from '@/i18n/LocaleProvider';
import type { TranslationKey } from '@/i18n/translations';
import { formatDistance } from '@/lib/time';
import { useToast } from '@/providers/ToastProvider';
import { useTheme } from '@/theme/ThemeProvider';
import { MAX_VISIBLE_REASONS } from './recommendationPresentation';

export type RecommendationCardProps = {
  candidate: ParkingCandidate;
  rankIndex: number;
  /** The first card of a list the server ranked (`rankingStatus` APPLIED); otherwise numbered. */
  recommended?: boolean;
  selected: boolean;
  onSelect: (candidate: ParkingCandidate) => void;
  parkHereEnabled?: boolean;
  /** Screen clock and the recommendations' receive time (#669): ages cached live occupancy. */
  clock?: MunicipalFreshnessClock;
};

/** Label per presentation kind, as on the facility sheet and web's cards (#679 review). */
const OCCUPANCY_LABEL: Record<MunicipalOccupancyPresentationKind, TranslationKey> = {
  live: 'map.municipal.occupancy.live',
  aging: 'map.municipal.occupancy.aging',
  stale_live: 'map.municipal.occupancy.staleLive',
  static: 'map.municipal.occupancy.static',
  invalid: 'map.municipal.occupancy.invalid',
};

export function RecommendationCard({
  candidate,
  rankIndex,
  recommended = false,
  selected,
  onSelect,
  parkHereEnabled = false,
  clock,
}: RecommendationCardProps) {
  const t = useT();
  const toast = useToast();
  const { locale } = useLocale();
  const { colors } = useTheme();
  const parkHere = useParkHereAtTarget();
  const isMunicipal = candidate.channel === 'MUNICIPAL_FACILITY';
  const availability = candidate.availability;
  // Freshness decides, as for a facility: only live and aging answers show their count. With the
  // clock, a cached answer ages as the same facility does on the map (#669).
  const occupancyKind = isMunicipal && availability ? occupancyPresentationKind(availability, clock) : null;
  const stillLive = occupancyKind === 'live' || occupancyKind === 'aging';
  const reasons = (candidate.reasons ?? [])
    .map((r) => r.code)
    // The server ranked a live reading; once it is out of date there is no live occupancy to cite.
    .filter((code) => code !== 'LIVE_AVAILABILITY' || !isMunicipal || stillLive)
    // A code this build does not know shows nothing rather than its key (shared keys, PKG-09).
    .map((code) => recommendationReasonKey(code))
    .filter((key): key is string => key !== null)
    .slice(0, MAX_VISIBLE_REASONS);
  // The server names an unnamed place with an English placeholder: show it in the user's language.
  const titleKey = recommendationTitleKey(candidate);
  const title = titleKey ? t(titleKey as TranslationKey) : candidate.title;
  const communityStatusKey =
    candidate.channel === 'COMMUNITY_SPOT'
      ? recommendationCommunityStatusKey(availability?.communityStatus)
      : null;
  const communityStatus = communityStatusKey ? t(communityStatusKey as TranslationKey) : null;

  const channelLabel = isMunicipal
    ? t('assistant.channelMunicipal')
    : t('assistant.channelCommunity');
  // Only a current reading may say there is no free place.
  const full = stillLive && availability?.availableSpaces === 0 ? t('assistant.full') : null;
  // A full car park is never the recommendation, even first in a ranked list.
  const rank =
    recommended && !full
      ? t('assistant.rankRecommended')
      : t('assistant.rankOption', { n: rankIndex + 1 });
  const fresh = occupancyKind ? t(OCCUPANCY_LABEL[occupancyKind]) : null;
  const showCount = stillLive;
  const spaces = !showCount
    ? null
    : availability?.availableSpaces != null && availability?.capacityTotal != null
      ? t('map.municipal.spacesAvailable', {
          available: availability.availableSpaces,
          capacity: availability.capacityTotal,
        })
      : availability?.availableSpaces != null
        ? t('map.municipal.availableOnly', { available: availability.availableSpaces })
        : null;

  const reasonText = reasons.map((key) => t(key as TranslationKey)).join(', ');
  const a11y = [
    rank,
    full,
    title,
    channelLabel,
    formatDistance(candidate.distanceMeters, locale),
    fresh,
    communityStatus,
    spaces,
    reasonText,
  ]
    .filter(Boolean)
    .join('. ');

  const showParkHere = parkHereEnabled && isMunicipal && Boolean(candidate.refId?.trim());

  const onParkHere = async () => {
    const outcome = await parkHere.start({
      latitude: candidate.latitude,
      longitude: candidate.longitude,
      target: municipalParkTarget(candidate.refId, title),
      originSurface: 'recommendation',
    });
    if (outcome.status === 'busy') return;
    if (outcome.status === 'success') {
      toast.show(t('parkedCar.parkHere.success'), 'success');
      parkHere.reset();
      return;
    }
    if (outcome.status === 'conflict') {
      toast.show(t('parkedCar.parkHere.alreadyActive'), 'neutral');
      parkHere.reset();
      return;
    }
    toast.show(t('parkedCar.parkHere.failed'), 'error');
    parkHere.reset();
  };

  return (
    <View
      style={[
        styles.card,
        {
          backgroundColor: selected ? colors.primaryContainer : colors.surfaceContainer1,
          borderColor: selected ? colors.primary : colors.outlineVariant,
        },
      ]}
      testID={`recommendation-card-${candidate.id}`}
    >
      <Pressable
        onPress={() => onSelect(candidate)}
        accessibilityRole="button"
        accessibilityState={{ selected }}
        accessibilityLabel={a11y}
        style={({ pressed }) => [{ opacity: pressed ? 0.92 : 1 }]}
      >
        <View style={styles.topRow}>
          <View style={styles.marks}>
            <Chip label={rank} />
            {full ? <Chip label={full} icon="car-off" /> : null}
          </View>
          <AppText variant="labelSm" color={colors.onSurfaceVariant}>
            {channelLabel}
          </AppText>
        </View>
        <AppText variant="titleMd" numberOfLines={2}>
          {title}
        </AppText>
        <AppText variant="bodySm" color={colors.onSurfaceVariant} numberOfLines={2}>
          {[
            formatDistance(candidate.distanceMeters, locale),
            fresh,
            communityStatus,
            spaces,
            candidate.sourceLabel,
          ]
            .filter(Boolean)
            .join(' · ')}
        </AppText>
        {reasons.length > 0 ? (
          <View style={styles.reasons}>
            <MaterialCommunityIcons name="lightbulb-outline" size={14} color={colors.primaryInk} />
            <AppText variant="bodySm" color={colors.onSurface} style={styles.reasonText}>
              {reasonText}
            </AppText>
          </View>
        ) : null}
      </Pressable>
      {showParkHere ? (
        <Button
          label={
            parkHere.busy ? t('parkedCar.parkHere.saving') : t('parkedCar.parkHere.cta')
          }
          size="sm"
          variant="tonal"
          loading={parkHere.busy}
          disabled={parkHere.busy}
          onPress={() => void onParkHere()}
          accessibilityHint={t('parkedCar.parkHere.a11y')}
          testID={`park-here-recommendation-${candidate.id}`}
        />
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  card: {
    borderWidth: 1,
    borderRadius: 16,
    padding: 12,
    gap: 8,
  },
  topRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 8,
  },
  marks: { flexDirection: 'row', flexWrap: 'wrap', gap: 6, flexShrink: 1 },
  reasons: { flexDirection: 'row', alignItems: 'flex-start', gap: 6 },
  reasonText: { flex: 1 },
});
