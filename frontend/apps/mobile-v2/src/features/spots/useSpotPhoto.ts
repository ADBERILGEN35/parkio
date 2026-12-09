import { useQuery } from '@tanstack/react-query';
import type { MediaVariant } from '@parkio/types';
import { spotMediaAccessUrlQueryOptions } from '@/data/query-options/parking';

/**
 * Signed photo URL for a spot. URLs expire (~5 min server-side) — cache just
 * under that and refetch on demand; never persist. Rows, cards and thumbnails ask for the
 * `small` copy; a detail view shows the original.
 */
export function useSpotPhoto(
  spotId: string | null | undefined,
  options: { enabled?: boolean; refetchOnWindowFocus?: boolean; variant?: MediaVariant } = {},
) {
  return useQuery({
    ...spotMediaAccessUrlQueryOptions(spotId ?? '', options.variant),
    enabled: Boolean(spotId) && (options.enabled ?? true),
    ...(options.refetchOnWindowFocus === undefined
      ? {}
      : { refetchOnWindowFocus: options.refetchOnWindowFocus }),
    select: (data) => data.accessUrl,
  });
}
