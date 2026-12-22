import i18n from 'i18next';
import { useCallback, useEffect, useState } from 'react';
import { offerReloadWhenGone } from '@/app/onDemandFile';
import { failedFileState } from '@/lib/chunkReload';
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

/** How long the driver waits for the file. One that comes later is there for the next call. */
const WAIT_MS = 10_000;

/** Asks for the file, for what is shown next. A failure is reported and rejects; the next call asks again. */
export const loadParkingParts = () =>
  offerReloadWhenGone(() =>
    Promise.race([
      ask(),
      new Promise<never>((_, reject) => setTimeout(reject, WAIT_MS, new Error('The parking parts took too long'))),
    ]),
  );

/** Whether only a reload brings the file back. `loadParkingParts` has offered it then: say nothing more. */
export const replacedByRelease = async (error: unknown) => (await failedFileState(error)) === 'gone';

/**
 * Offers the reload of the page to a driver who has asked again in vain: it also helps when a file
 * that this one imports has failed (see `importAgain`), or when the request got stuck.
 */
export function offerReloadAfterRetry(): void {
  if (navigator.onLine) showErrorWithReload(i18n.t('common:appUpdate.notLoaded'), i18n.t('common:appUpdate.reload'));
}

/** Asks for the file before it is needed. Says nothing when that fails: `loadParkingParts` asks again. */
export const preloadParkingParts = () => void ask().catch(() => undefined);

/** The parts for a component that shows one: null while they load, `failed` until `retry` asks again. */
export function useParkingParts() {
  const [parts, setParts] = useState(loadedParkingParts);
  const [failed, setFailed] = useState(false);
  const [retried, setRetried] = useState(false);
  const missing = parts === null;

  useEffect(() => {
    if (!missing || failed) return undefined;
    let shown = true;
    loadParkingParts().then(
      (arrived) => shown && setParts(arrived),
      (error: unknown) => {
        if (!shown) return;
        setFailed(true);
        if (retried) void replacedByRelease(error).then((replaced) => replaced || offerReloadAfterRetry());
      },
    );
    return () => {
      shown = false;
    };
  }, [failed, missing, retried]);

  const retry = useCallback(() => {
    setRetried(true);
    setFailed(false);
  }, []);
  return { parts, failed, retried, retry };
}
