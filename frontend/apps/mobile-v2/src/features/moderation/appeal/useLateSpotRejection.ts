import { useQuery } from '@tanstack/react-query';
import type { CaseAboutMe, PublicSpot } from '@parkio/types';
import { casesAboutMeQueryOptions } from '@/data/query-options/reports';
import { decisionSpotId } from './decisionLabels';

// A stored MARK_RISKY counts as a rejection.
const REJECTIONS: ReadonlySet<string> = new Set(['REJECT', 'MARK_RISKY']);

/**
 * The rejection of the caller's own spot that came after its listing had ended. Such a spot stays
 * EXPIRED or FILLED, so only the decisions about the caller tell of it. Null while they are read or
 * cannot be read, and for a decision an appeal has taken back.
 */
export function useLateSpotRejection({ id, status }: Pick<PublicSpot, 'id' | 'status'>): CaseAboutMe | null {
  const ended = status === 'EXPIRED' || status === 'FILLED';
  const { data } = useQuery({ ...casesAboutMeQueryOptions(), enabled: ended });
  if (!ended) return null;
  return (
    data?.find(
      (decision) =>
        decisionSpotId(decision) === id &&
        REJECTIONS.has(decision.resolutionAction) &&
        decision.appealStatus !== 'ACCEPTED',
    ) ?? null
  );
}
