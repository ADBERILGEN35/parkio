import { useEffect, useState } from 'react';

/**
 * How often discovery re-reads the clock (#669): it ages cached municipal occupancy,
 * ticks community-spot countdowns and drops spots past `expiresAt`.
 */
export const DISCOVERY_CLOCK_INTERVAL_MS = 30_000;

/**
 * One page-owned clock for discovery surfaces (map, explore, facility detail). The first
 * value is the mount time, so mounting causes no extra render; it then ticks.
 */
export function useDiscoveryClock(): number {
  const [nowMs, setNowMs] = useState(() => Date.now());
  useEffect(() => {
    const id = window.setInterval(() => setNowMs(Date.now()), DISCOVERY_CLOCK_INTERVAL_MS);
    return () => window.clearInterval(id);
  }, []);
  return nowMs;
}
