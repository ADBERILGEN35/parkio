import { MODERATION_REASONS, type PublicSpot } from '@parkio/types';
import { useTranslation } from 'react-i18next';
import { Link } from 'react-router-dom';
import { useLateSpotRejection } from '@/data/hooks/useLateSpotRejection';
import { caseReasonLabel } from '@/features/appeals/decisionLabels';

/**
 * Tells the driver who shared a spot that a moderator rejected it after its listing had ended, why, and
 * where to appeal. Only for the caller's own spots. A reason without words for its owner is left out.
 */
export function LateRejectionNote({ spot }: { spot: Pick<PublicSpot, 'id' | 'status'> }) {
  const { t } = useTranslation(['parking', 'common']);
  const rejection = useLateSpotRejection(spot);
  if (!rejection) return null;
  const named = (MODERATION_REASONS as readonly string[]).includes(rejection.reason);
  return (
    <>
      <p className="m-0 mt-xs text-body-md text-on-surface">
        {named
          ? t('mySpots.lateRejectionReason', { reason: caseReasonLabel(rejection.reason, t) })
          : t('mySpots.lateRejection')}
      </p>
      <Link
        to={`/reports?caseId=${encodeURIComponent(rejection.id)}`}
        className="inline-block py-1.5 text-label-md font-semibold text-primary"
      >
        {t(rejection.appealable ? 'reports.appealThisDecision' : 'mySpots.seeDecision')}
      </Link>
    </>
  );
}
