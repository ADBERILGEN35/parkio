import { useEffect, useState } from 'react';
import type { SpotOwnership } from './useOwnSpot';

const OWNER_WAIT_MS = 3_000;

/**
 * Whether the page of a spot that the server calls gone still waits for whose spot it is: an owner's
 * spot that waits for its review is gone in the public answer too. It waits once and for a moment at
 * most, because the list that says whose it is may hang, or fail and be asked again. The owner's own
 * record takes its place on the page however late it comes.
 */
export function useOwnerWait(gone: boolean, ownership: SpotOwnership): boolean {
  const [over, setOver] = useState(false);
  const waits = gone && ownership === 'unknown' && !over;
  if (gone && !waits && !over) setOver(true);
  useEffect(() => {
    if (!waits) return;
    const timer = setTimeout(() => setOver(true), OWNER_WAIT_MS);
    return () => clearTimeout(timer);
  }, [waits]);
  return waits;
}
