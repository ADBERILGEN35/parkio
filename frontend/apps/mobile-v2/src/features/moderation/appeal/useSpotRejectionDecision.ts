import { useQuery } from '@tanstack/react-query';
import type { CaseAboutMe, PublicSpot } from '@parkio/types';
import { casesAboutMeQueryOptions } from '@/data/query-options/reports';
import { decisionSpotId } from './decisionLabels';

// A stored MARK_RISKY counts as a rejection.
const REJECTIONS: ReadonlySet<string> = new Set(['REJECT', 'MARK_RISKY']);

/**
 * The moderator's decision that rejected the caller's own spot, live or after its listing had ended
 * (it then stays EXPIRED or FILLED). Only the decisions about the caller hold the reason and the
 * appeal. Null while they are read or cannot be read, for a decision an appeal has taken back, and
 * for a refusal in the review queue, which is no decision about the owner.
 */
export function useSpotRejectionDecision({
  id,
  status,
  rejection,
}: Pick<PublicSpot, 'id' | 'status' | 'rejection'>): CaseAboutMe | null {
  const possible =
    status === 'EXPIRED' ||
    status === 'FILLED' ||
    (status === 'REJECTED' && rejection?.source === 'MODERATOR');
  const { data } = useQuery({ ...casesAboutMeQueryOptions(), enabled: possible });
  if (!possible) return null;
  return (
    data?.find(
      (decision) =>
        decisionSpotId(decision) === id &&
        REJECTIONS.has(decision.resolutionAction) &&
        decision.appealStatus !== 'ACCEPTED',
    ) ?? null
  );
}
