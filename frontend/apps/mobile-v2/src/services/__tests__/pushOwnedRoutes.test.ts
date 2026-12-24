import { addNotificationTapListener } from '../pushNotifications';

const SPOT_ID = '0b8f6c3a-0000-4000-8000-000000000057';

const mockGetLastNotificationResponseAsync = jest.fn();
const mockAddNotificationResponseReceivedListener = jest.fn();

jest.mock('@/services/api', () => ({ notificationsApi: {} }));

jest.mock('expo-notifications', () => ({
  getLastNotificationResponseAsync: (...args: unknown[]) => mockGetLastNotificationResponseAsync(...args),
  addNotificationResponseReceivedListener: (...args: unknown[]) =>
    mockAddNotificationResponseReceivedListener(...args),
}));

let taps = 0;

function response(data: Record<string, unknown>) {
  taps += 1;
  return { notification: { date: taps, request: { identifier: `owned-${taps}`, content: { data } } } };
}

/** A push tap opens My spots, the profile or a spot, as the same notice in the in-app list does. */
describe('push tap on a notice about the owner', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    mockGetLastNotificationResponseAsync.mockResolvedValue(null);
    mockAddNotificationResponseReceivedListener.mockReturnValue({ remove: jest.fn() });
  });

  function tap(data: Record<string, unknown>): string[] {
    const routes: string[] = [];
    addNotificationTapListener((route) => routes.push(route));
    const calls = mockAddNotificationResponseReceivedListener.mock.calls;
    const handle = calls[calls.length - 1][0] as (r: unknown) => void;
    handle(response(data));
    return routes;
  }

  it('opens My spots for a rejected or unreviewed share', () => {
    expect(tap({ deeplink: '/my-spots', notificationType: 'SYSTEM' })).toEqual(['/(main)/(tabs)/my-spots']);
  });

  it('opens the profile for a trust change', () => {
    expect(tap({ deeplink: '/profile', notificationType: 'SYSTEM' })).toEqual(['/(main)/(tabs)/profile']);
  });

  it('opens the named spot', () => {
    expect(tap({ deeplink: `/spots/${SPOT_ID}` })).toEqual([`/(main)/spots/${SPOT_ID}`]);
  });

  // The server links every loss of points to the reports, with or without a decision behind it.
  describe('about lost points', () => {
    const CASE_ID = '0b8f6c3a-0000-4000-8000-0000000000c1';
    const lost = {
      deeplink: '/reports',
      route: '/(main)/reports',
      notificationType: 'WARNING',
      messageKey: 'pointsDeducted',
      points: '-5',
    };

    it('opens the page of the points when no decision is named', () => {
      expect(tap(lost)).toEqual(['/(main)/impact']);
    });

    it('opens the appeal of the decision that is named', () => {
      expect(tap({ ...lost, caseId: CASE_ID })).toEqual([`/(main)/reports?caseId=${CASE_ID}`]);
    });

    it('leaves the other notices about reports where they were', () => {
      expect(tap({ ...lost, messageKey: 'moderationPenalty' })).toEqual(['/(main)/reports']);
      expect(tap({ ...lost, messageKey: undefined })).toEqual(['/(main)/reports']);
    });
  });

  it('falls back to the list for a spot link without a valid id', () => {
    expect(tap({ deeplink: '/spots/../moderation' })).toEqual(['/(main)/notifications']);
    expect(tap({ deeplink: '/spots/123' })).toEqual(['/(main)/notifications']);
  });
});
