import type { CaseAboutMe, PublicSpot } from '@parkio/types';
import { useQuery } from '@tanstack/react-query';
import { useParkioSdk } from '@/app/AppRuntimeContext';
import { casesAboutMeQueryOptions } from '@/data/query-options/reports';

// A stored MARK_RISKY counts as a rejection.
const REJECTIONS: ReadonlySet<string> = new Set(['REJECT', 'MARK_RISKY']);

/**
 * The rejection of the caller's own spot that came after its listing had ended. Such a spot stays
 * EXPIRED or FILLED, so only the decisions about the caller tell of it. Nothing while they are read or
 * cannot be read, nor for a decision an appeal has taken back.
 */
export function useLateSpotRejection({ id, status }: Pick<PublicSpot, 'id' | 'status'>): CaseAboutMe | undefined {
  const sdk = useParkioSdk();
  const ended = status === 'EXPIRED' || status === 'FILLED';
  const { data } = useQuery({ ...casesAboutMeQueryOptions(sdk), enabled: ended });
  if (!ended) return undefined;
  return data?.find(
    (decision) =>
      decision.targetType === 'PARKING_SPOT' &&
      decision.spotId === id &&
      REJECTIONS.has(decision.resolutionAction) &&
      decision.appealStatus !== 'ACCEPTED',
  );
}
