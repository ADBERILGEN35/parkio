import { useCallback, useEffect, useRef, useState } from 'react';
import type { LatLng } from '@parkio/geo';
import { useT } from '@/i18n/LocaleProvider';
import type { useLocation } from './hooks';
import { promptLocationSettings } from './locationSettingsPrompt';

/** After this long without an answer the screen says so; a fix that comes later still counts. */
const LOCATE_NOTICE_MS = 10_000;

/**
 * "Konumuma git" of the maps and the pickers. `searching` holds until the answer or the notice;
 * `failed` until the next try or `clear()`, which the screen calls once the user has chosen a
 * place by hand.
 */
export function useGoToMyLocation(
  device: Pick<ReturnType<typeof useLocation>, 'status' | 'getCanAskAgain' | 'request' | 'refresh'>,
) {
  const t = useT();
  const [failed, setFailed] = useState(false);
  const [searching, setSearching] = useState(false);
  const attemptRef = useRef(0);
  const timerRef = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  useEffect(
    () => () => {
      attemptRef.current += 1;
      clearTimeout(timerRef.current);
    },
    [],
  );

  const startNotice = useCallback(() => {
    clearTimeout(timerRef.current);
    setFailed(false);
    setSearching(true);
    timerRef.current = setTimeout(() => {
      setFailed(true);
      setSearching(false);
    }, LOCATE_NOTICE_MS);
  }, []);

  // The search only begins with the permission: its dialog may have been open for a while.
  const searchingRef = useRef(false);
  useEffect(() => {
    if (device.status === 'granted' && searchingRef.current) startNotice();
  }, [device.status, startNotice]);

  const clear = useCallback(() => {
    attemptRef.current += 1;
    searchingRef.current = false;
    clearTimeout(timerRef.current);
    setFailed(false);
    setSearching(false);
  }, []);

  /**
   * Null also when the picker closed or a place was chosen by hand meanwhile: a late position must
   * not replace that place. `pressed`: not when the screen looks for the position by itself.
   */
  const locate = async ({ pressed }: { pressed: boolean }): Promise<LatLng | null> => {
    clear();
    const attempt = attemptRef.current;
    startNotice();
    searchingRef.current = true;
    // Only a denial that was already final: on iOS the first refusal in the system dialog makes it
    // final at once, and the settings would then follow that dialog straight away.
    const blocked = device.status !== 'granted' && !device.getCanAskAgain();
    const position = await (device.status === 'granted' ? device.refresh() : device.request());
    if (attempt !== attemptRef.current) return null;
    searchingRef.current = false;
    clearTimeout(timerRef.current);
    setSearching(false);
    setFailed(position === null);
    if (pressed && !position && blocked && !device.getCanAskAgain()) promptLocationSettings(t);
    return position;
  };

  return { failed, searching, clear, locate };
}
