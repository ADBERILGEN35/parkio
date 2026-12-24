import { MODERATION_REASONS, type PublicSpot } from '@parkio/types';
import { useTranslation } from 'react-i18next';
import { Link } from 'react-router-dom';
import { useSpotRejectionDecision } from '@/data/hooks/useSpotRejectionDecision';
import { caseReasonLabel } from '@/features/appeals/decisionLabels';

/**
 * What the driver who shared a refused spot can do next. After the automatic check: share the place
 * again with a new photo (D-B4). After a moderator's decision: read why, and appeal it. A reason
 * without words for its owner is left out. Only for the caller's own spots.
 */
export function RejectionFollowUp({ spot }: { spot: Pick<PublicSpot, 'id' | 'status' | 'rejection'> }) {
  const { t } = useTranslation(['parking', 'common']);
  const decision = useSpotRejectionDecision(spot);
  if (spot.status === 'REJECTED' && spot.rejection?.source === 'AI_POLICY') {
    return <FollowUp text={t('mySpots.shareAgainNote')} to="/upload" action={t('mySpots.createCta')} />;
  }
  if (!decision) return null;
  const named = (MODERATION_REASONS as readonly string[]).includes(decision.reason);
  return (
    <FollowUp
      text={[
        // A refused spot says in its own words that a moderator rejected it.
        spot.status === 'REJECTED' ? '' : t('mySpots.lateRejection'),
        named ? t('mySpots.decisionReason', { reason: caseReasonLabel(decision.reason, t) }) : '',
      ]
        .filter(Boolean)
        .join(' ')}
      to={`/reports?caseId=${encodeURIComponent(decision.id)}`}
      action={t(decision.appealable ? 'reports.appealThisDecision' : 'mySpots.seeDecision')}
    />
  );
}

function FollowUp({ text, to, action }: { text: string; to: string; action: string }) {
  return (
    <>
      {text ? <p className="m-0 mt-xs text-body-md text-on-surface">{text}</p> : null}
      <Link to={to} className="inline-block py-1.5 text-label-md font-semibold text-primary">
        {action}
      </Link>
    </>
  );
}
