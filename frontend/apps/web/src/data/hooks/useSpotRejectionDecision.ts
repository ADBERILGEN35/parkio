import type { CaseAboutMe, PublicSpot } from '@parkio/types';
import { useQuery } from '@tanstack/react-query';
import { useParkioSdk } from '@/app/AppRuntimeContext';
import { casesAboutMeQueryOptions } from '@/data/query-options/reports';

// A stored MARK_RISKY counts as a rejection.
const REJECTIONS: ReadonlySet<string> = new Set(['REJECT', 'MARK_RISKY']);

/**
 * The moderator's decision that rejected the caller's own spot, live or after its listing had ended
 * (it then stays EXPIRED or FILLED). Only the decisions about the caller hold the reason and the
 * appeal. Nothing while they are read or cannot be read, for a decision an appeal has taken back, nor
 * for a refusal in the review queue, which is no decision about the owner.
 */
export function useSpotRejectionDecision({
  id,
  status,
  rejection,
}: Pick<PublicSpot, 'id' | 'status' | 'rejection'>): CaseAboutMe | undefined {
  const sdk = useParkioSdk();
  const possible =
    status === 'EXPIRED' ||
    status === 'FILLED' ||
    (status === 'REJECTED' && rejection?.source === 'MODERATOR');
  const { data } = useQuery({ ...casesAboutMeQueryOptions(sdk), enabled: possible });
  if (!possible) return undefined;
  return data?.find(
    (decision) =>
      decision.targetType === 'PARKING_SPOT' &&
      decision.spotId === id &&
      REJECTIONS.has(decision.resolutionAction) &&
      decision.appealStatus !== 'ACCEPTED',
  );
}
