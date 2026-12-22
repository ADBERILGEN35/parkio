/** Why the browser gave no position. */
export type PositionFailure = 'denied' | 'failed' | 'unavailable';

export interface BrowserPosition {
  lat: number;
  lng: number;
  /** Radius the browser vouches for, in metres. */
  accuracy: number;
}

/**
 * The least accurate position the share wizard puts a pin at. A computer without GPS is often placed
 * by its network, kilometres off: such a position can show the right part of the map, not a parking
 * spot. The mobile app takes its parking fixes up to the same radius.
 */
export const PIN_MAX_ACCURACY_M = 100;

/** Asks the browser for its position once; never rejects. */
export function readBrowserPosition(options: PositionOptions): Promise<BrowserPosition | PositionFailure> {
  return new Promise((resolve) => {
    // Undefined on a page without HTTPS and in some in-app browsers.
    const geolocation = navigator.geolocation as Geolocation | undefined;
    if (!geolocation) {
      resolve('unavailable');
      return;
    }
    geolocation.getCurrentPosition(
      ({ coords }) =>
        resolve({
          lat: Number(coords.latitude.toFixed(6)),
          lng: Number(coords.longitude.toFixed(6)),
          accuracy: coords.accuracy,
        }),
      (error) => resolve(error.code === error.PERMISSION_DENIED ? 'denied' : 'failed'),
      options,
    );
  });
}
