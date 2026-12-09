/**
 * The floating offline pill sits above where the tab bar would be. The offline start screen puts
 * its "retry" button there and already says that the app waits for the network, so the pill is left
 * out on that route.
 */
export function showsFloatingOfflinePill(pathname: string): boolean {
  return pathname !== '/session-restore';
}
