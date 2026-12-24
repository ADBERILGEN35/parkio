const SPOT_DEEPLINK = /^\/spots\/([0-9a-fA-F-]{36})$/;

/**
 * The page of the points, for a notice that says that points were lost. The server links every loss to
 * the reports, which name no reason when there was no decision; the page of the points does.
 */
export function lostPointsRoute(messageKey: unknown): string | undefined {
  return messageKey === 'pointsDeducted' ? '/(main)/impact' : undefined;
}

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
