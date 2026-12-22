import i18n from 'i18next';
import { useCallback, useEffect, useState } from 'react';
import { offerReloadWhenGone } from '@/app/onDemandFile';
import { importAgain } from '@/lib/importAgain';
import { showErrorWithReload } from '@/lib/toast';

/**
 * The parking parts of the map that most visits do not need: the running record's card, and the
 * question where the car is. Every visitor of the map downloads what the page imports statically
 * (`signedInMapGzip` in bundle-budget.json), so these load once they are needed.
 */
type ParkingParts = Pick<typeof import('./parkingOnDemand'), 'ActiveParkingSessionDetails' | 'ParkHerePinDialog'>;

let loaded: ParkingParts | null = null;
let asked: Promise<ParkingParts> | null = null;
let failures = 0;

function ask(): Promise<ParkingParts> {
  asked ??= importAgain<ParkingParts>(async () => {
    const { ActiveParkingSessionDetails, ParkHerePinDialog } = await import('./parkingOnDemand');
    return { ActiveParkingSessionDetails, ParkHerePinDialog };
  }).then((parts) => (loaded = parts));
  return asked.catch((error: unknown) => {
    asked = null;
    throw error;
  });
}

/** The parts once their file is there; they stay for the tab. */
export const loadedParkingParts = () => loaded;

/**
 * Asks for the file, for what is shown next. A failure is reported and rejects; the next call asks
 * again. When that fails too, the page offers its reload, which also helps when a file that this
 * one imports has failed (see `importAgain`).
 */
export async function loadParkingParts(): Promise<ParkingParts> {
  try {
    return await offerReloadWhenGone(ask);
  } catch (error: unknown) {
    failures += 1;
    if (failures > 1 && navigator.onLine) {
      showErrorWithReload(i18n.t('common:appUpdate.notLoaded'), i18n.t('common:appUpdate.reload'));
    }
    throw error;
  }
}

/** Asks for the file before it is needed. Says nothing when that fails: `loadParkingParts` asks again. */
export const preloadParkingParts = () => void ask().catch(() => undefined);

/** The parts for a component that shows one: null while they load, `failed` until `retry` asks again. */
export function useParkingParts() {
  const [parts, setParts] = useState(loadedParkingParts);
  const [failed, setFailed] = useState(false);
  const missing = parts === null;

  useEffect(() => {
    if (!missing || failed) return undefined;
    let shown = true;
    loadParkingParts().then(
      (arrived) => shown && setParts(arrived),
      () => shown && setFailed(true),
    );
    return () => {
      shown = false;
    };
  }, [failed, missing]);

  return { parts, failed, retry: useCallback(() => setFailed(false), []) };
}
