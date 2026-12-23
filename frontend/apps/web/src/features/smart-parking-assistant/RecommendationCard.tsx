import {
  occupancyPresentationKind,
  recommendationCommunityStatusKey,
  recommendationReasonKey,
  recommendationTitleKey,
  type MunicipalFreshnessClock,
  type MunicipalOccupancyPresentationKind,
} from '@parkio/geo';
import { Icon, SoftBadge, cn } from '@parkio/ui';
import type { ParkingCandidate } from '@parkio/types';
import { useTranslation } from 'react-i18next';
import { ParkHereAtFacilityButton } from '@/features/parked-car';
import { hasMunicipalSource } from '@/lib/carParkKind';
import { formatNumber } from '@/lib/format';
import { MAX_VISIBLE_REASONS } from '@/lib/recommendationPresentation';
import { formatDistance } from '@/lib/spotDiscovery';

export type RecommendationCardProps = {
  candidate: ParkingCandidate;
  rankIndex: number;
  selected: boolean;
  onSelect: (candidate: ParkingCandidate) => void;
  /** Offer municipal Park Here when authenticated and no ACTIVE session. */
  parkHereEnabled?: boolean;
  /** Page clock and the recommendations' receive time (#718): ages cached live occupancy. */
  clock?: MunicipalFreshnessClock;
  /**
   * The answer says the server ranked the candidates. Otherwise the order is by distance only,
   * and the first card is no recommendation.
   */
  rankingApplied?: boolean;
};

/** Label per presentation kind; INVALID has none, and shows no count. */
const FRESHNESS_LABEL: Record<MunicipalOccupancyPresentationKind, string | null> = {
  live: 'assistant.freshnessLive',
  aging: 'assistant.freshnessAging',
  stale_live: 'assistant.freshnessStale',
  static: 'assistant.freshnessStatic',
  invalid: null,
};

function rankLabel(
  rankIndex: number,
  rankingApplied: boolean,
  t: (key: string, options?: Record<string, unknown>) => string,
): string {
  if (rankIndex === 0 && rankingApplied) return t('assistant.rankRecommended');
  return t('assistant.rankOption', { n: rankIndex + 1 });
}

export function RecommendationCard({
  candidate,
  rankIndex,
  selected,
  onSelect,
  parkHereEnabled = false,
  clock,
  rankingApplied = false,
}: RecommendationCardProps) {
  const { t } = useTranslation('map');
  const isMunicipal = candidate.channel === 'MUNICIPAL_FACILITY';
  // A candidate brings no source keys. The channel holds car parks known from OpenStreetMap alone too.
  const municipalSource =
    isMunicipal && hasMunicipalSource({ contributingSourceKeys: null, sourceLabel: candidate.sourceLabel ?? null });
  const availability = candidate.availability;
  // Classified and aged as the facility it points to (#718, as #713 on mobile): freshness wins
  // over a retained number, and with the clock a cached answer ages from the time it arrived.
  const occupancyKind = isMunicipal && availability ? occupancyPresentationKind(availability, clock) : null;
  const stillLive = occupancyKind === 'live' || occupancyKind === 'aging';
  // A live reading of no free place: the driver should know before driving there.
  const knownFull = stillLive && availability?.availableSpaces === 0;
  const reasonKeys = (candidate.reasons ?? [])
    .map((r) => r.code)
    // The server ranked a live reading; once it is out of date there is no live occupancy to cite.
    .filter((code) => code !== 'LIVE_AVAILABILITY' || !isMunicipal || stillLive)
    .map((code) => recommendationReasonKey(code))
    .filter((key): key is string => key !== null)
    .slice(0, MAX_VISIBLE_REASONS);
  // The server names a nameless candidate in English.
  const titleKey = recommendationTitleKey(candidate);
  const title = !titleKey
    ? candidate.title
    : t(
        titleKey === 'assistant.titleFallback.municipal' && !municipalSource
          ? 'assistant.titleFallback.offStreet'
          : titleKey,
      );

  const channelLabel = !isMunicipal
    ? t('assistant.channelCommunity')
    : t(municipalSource ? 'assistant.channelMunicipal' : 'assistant.titleFallback.offStreet');

  let occupancyText: string | null = null;
  // A municipal count shows only while the answer is live or aging, as on the facility.
  const showCount = !isMunicipal || stillLive;
  if (showCount && availability?.availableSpaces != null && availability.capacityTotal != null) {
    occupancyText = t('assistant.spacesAvailable', {
      available: formatNumber(availability.availableSpaces),
      capacity: formatNumber(availability.capacityTotal),
    });
  } else if (showCount && availability?.availableSpaces != null) {
    occupancyText = t('assistant.spacesAvailableOnly', {
      available: formatNumber(availability.availableSpaces),
    });
  } else {
    const statusKey = recommendationCommunityStatusKey(availability?.communityStatus);
    if (statusKey) occupancyText = t(statusKey);
  }

  const freshnessKey = occupancyKind ? FRESHNESS_LABEL[occupancyKind] : null;
  const freshnessText = freshnessKey ? t(freshnessKey) : null;

  const showParkHere = parkHereEnabled && isMunicipal && Boolean(candidate.refId?.trim());

  return (
    <div
      data-testid="assistant-recommendation-card"
      className={cn(
        'flex w-full flex-col gap-xs rounded-2xl border px-md py-md text-left transition-colors',
        selected
          ? 'border-primary bg-primary/10 shadow-md'
          : 'border-outline-variant/40 bg-surface-container-lowest',
      )}
    >
      <button
        type="button"
        aria-pressed={selected}
        onClick={() => onSelect(titleKey ? { ...candidate, title } : candidate)}
        className="flex w-full flex-col gap-xs text-left focus:outline-none focus-visible:ring-2 focus-visible:ring-primary"
      >
        <div className="flex items-start justify-between gap-sm">
          <div className="min-w-0 flex-1">
            <p className="m-0 text-label-sm font-semibold text-primary">
              {/* A full car park is never the recommendation, whatever the order. */}
              {rankLabel(rankIndex, rankingApplied && !knownFull, t)}
            </p>
            <h3 className="m-0 mt-0.5 break-words text-title-sm text-on-surface">
              {title}
            </h3>
          </div>
          <div className="flex shrink-0 flex-wrap justify-end gap-xs">
            {knownFull ? <SoftBadge tone="danger">{t('assistant.full')}</SoftBadge> : null}
            <SoftBadge tone={isMunicipal ? 'primary' : 'neutral'}>{channelLabel}</SoftBadge>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-xs text-label-sm text-on-surface-variant">
          <span className="inline-flex items-center gap-0.5">
            <Icon name="near_me" className="text-[0.875rem] leading-none" />
            {formatDistance(candidate.distanceMeters)}
          </span>
          {candidate.sourceLabel ? (
            <span className="truncate">{candidate.sourceLabel}</span>
          ) : null}
        </div>

        {(occupancyText || freshnessText) && (
          <p className="m-0 text-label-sm text-on-surface">
            {[freshnessText, occupancyText].filter(Boolean).join(' · ')}
          </p>
        )}

        {reasonKeys.length > 0 ? (
          <ul
            className="m-0 flex list-none flex-wrap gap-xs p-0"
            aria-label={t('assistant.reasonsAria')}
          >
            {reasonKeys.map((key) => (
              <li key={key}>
                <span className="inline-flex rounded-full bg-surface-container px-xs py-0.5 text-label-sm text-on-surface-variant">
                  {t(key)}
                </span>
              </li>
            ))}
          </ul>
        ) : null}
      </button>

      {showParkHere ? (
        <ParkHereAtFacilityButton
          facilityId={candidate.refId}
          latitude={candidate.latitude}
          longitude={candidate.longitude}
          displayLabel={title}
          size="compact"
          originSurface="recommendation"
        />
      ) : null}
    </div>
  );
}
