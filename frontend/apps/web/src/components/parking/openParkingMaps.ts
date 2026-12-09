import { buildParkingMapsHttpsUrl } from './parkingLocationLinks';

/**
 * Opens the parked location in an external maps tab/window.
 * Returns false only when the coordinates are invalid or the browser has no window to open.
 * With `noopener` the browser returns no window handle even when the tab opened, so the
 * return value of `window.open` says nothing about success and is not used.
 */
export function openParkingLocationInMaps(latitude: number, longitude: number): boolean {
  let url: string;
  try {
    url = buildParkingMapsHttpsUrl(latitude, longitude);
  } catch {
    return false;
  }

  if (typeof window === 'undefined' || typeof window.open !== 'function') {
    return false;
  }

  try {
    window.open(url, '_blank', 'noopener,noreferrer');
  } catch {
    return false;
  }
  return true;
}