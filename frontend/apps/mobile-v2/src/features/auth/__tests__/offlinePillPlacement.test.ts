import { showsFloatingOfflinePill } from '@/features/auth/offlinePillPlacement';

/**
 * The floating "Bağlantı yok" pill sits where the offline start screen has its "Tekrar dene"
 * button; that screen already says the app is waiting for the network.
 */
describe('floating offline pill placement', () => {
  it('is not shown over the offline start screen', () => {
    expect(showsFloatingOfflinePill('/session-restore')).toBe(false);
  });

  it('is shown elsewhere', () => {
    expect(showsFloatingOfflinePill('/map')).toBe(true);
    expect(showsFloatingOfflinePill('/login')).toBe(true);
    expect(showsFloatingOfflinePill('/')).toBe(true);
  });
});
