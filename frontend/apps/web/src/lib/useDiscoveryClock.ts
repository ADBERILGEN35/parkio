import { useEffect, useState } from 'react';

/**
 * How often discovery re-reads the clock (#669): it ages cached municipal occupancy,
 * ticks community-spot countdowns and drops spots past `expiresAt`.
 */
export const DISCOVERY_CLOCK_INTERVAL_MS = 30_000;

/**
 * One page-owned clock for discovery surfaces (map, explore, facility detail). The first
 * value is the mount time, so mounting causes no extra render; it then ticks. Hidden tabs
 * throttle timers, so the clock is also re-read as soon as the page is shown again.
 */
export function useDiscoveryClock(): number {
  const [nowMs, setNowMs] = useState(() => Date.now());
  useEffect(() => {
    const tick = () => setNowMs(Date.now());
    const id = window.setInterval(tick, DISCOVERY_CLOCK_INTERVAL_MS);
    const onVisibilityChange = () => {
      if (document.visibilityState === 'visible') tick();
    };
    document.addEventListener('visibilitychange', onVisibilityChange);
    return () => {
      window.clearInterval(id);
      document.removeEventListener('visibilitychange', onVisibilityChange);
    };
  }, []);
  return nowMs;
}
