const SPOT_DEEPLINK = /^\/spots\/([0-9a-fA-F-]{36})$/;

/**
 * The app route for a notification's `deeplink` to the owner's spots, the profile or one spot, or
 * undefined for any other value. The in-app list and a push tap both use it, so the two agree; the
 * spot id must look like a UUID, so a payload cannot steer to another path.
 */
export function ownedDeeplinkRoute(deeplink: string): string | undefined {
  // The owner's shared spots, where a rejected or unreviewed share says why.
  if (deeplink === '/my-spots') return '/(main)/(tabs)/my-spots';
  // The trust score is shown on the profile.
  if (deeplink === '/profile') return '/(main)/(tabs)/profile';
  const spotId = SPOT_DEEPLINK.exec(deeplink)?.[1];
  return spotId ? `/(main)/spots/${spotId}` : undefined;
}
