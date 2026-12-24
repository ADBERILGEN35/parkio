import { installedAppVersion } from '@/config/appVersion';

/**
 * What the map page adds to its browser's name. The tile server's usage policy
 * (https://operations.osmfoundation.org/policies/tiles/) asks an app to say which one it is, and
 * may block one that does not; without this the page looks like any other WebView.
 */
export function mapUserAgentName(): string {
  return `Parkio/${installedAppVersion().version ?? '0'} (+https://parkio.dev)`;
}
