import { useState } from 'react';

/**
 * Device time the shown answer of a query arrived. While a new key shows the previous key's
 * answer as placeholder data, TanStack reports `dataUpdatedAt` 0 for it; the time of that earlier
 * answer is kept instead, so cached live occupancy keeps ageing (offline, or a slow new search).
 */
export function useAnswerReceivedAt(result: {
  dataUpdatedAt: number;
  isPlaceholderData?: boolean;
}): number {
  const [lastAnswerAt, setLastAnswerAt] = useState(0);
  const settledAt = result.isPlaceholderData ? 0 : result.dataUpdatedAt;
  if (settledAt > 0 && settledAt !== lastAnswerAt) {
    setLastAnswerAt(settledAt);
  }
  return result.isPlaceholderData ? lastAnswerAt : result.dataUpdatedAt;
}
