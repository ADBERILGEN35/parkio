import { addNotificationTapListener } from '../pushNotifications';

const mockAddNotificationResponseReceivedListener = jest.fn();

jest.mock('@/services/api', () => ({ notificationsApi: {} }));

jest.mock('expo-notifications', () => ({
  getLastNotificationResponseAsync: jest.fn(async () => null),
  addNotificationResponseReceivedListener: (...args: unknown[]) =>
    mockAddNotificationResponseReceivedListener(...args),
}));

let taps = 0;

/** A tap on its own push: #686 routes each push (`identifier@date`) only once. */
function response(data: Record<string, unknown>) {
  taps += 1;
  return { notification: { date: taps, request: { identifier: `return-${taps}`, content: { data } } } };
}

function tap(data: Record<string, unknown>): string[] {
  const routes: string[] = [];
  addNotificationTapListener((route) => routes.push(route));
  const calls = mockAddNotificationResponseReceivedListener.mock.calls;
  const handle = calls[calls.length - 1][0] as (r: unknown) => void;
  handle(response(data));
  return routes;
}

/** #780: the return notification opens the map on the return outcome, ahead of the morning prompt. */
describe('push tap on the Smart Return return notification', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    mockAddNotificationResponseReceivedListener.mockReturnValue({ remove: jest.fn() });
  });

  it('opens the map on the return outcome', () => {
    expect(
      tap({ notificationType: 'SMART_RETURN_AVAILABLE', route: '/(main)/map', deeplink: '/map?smartReturn=1' }),
    ).toEqual(['/(main)/(tabs)/map?smartReturn=1']);
  });

  it('knows it by its deep link too', () => {
    expect(tap({ route: '/(main)/map', deeplink: '/map?smartReturn=1' })).toEqual([
      '/(main)/(tabs)/map?smartReturn=1',
    ]);
  });

  it('keeps every other map push on the plain map', () => {
    expect(tap({ notificationType: 'NEARBY_PARKING', route: '/(main)/map', deeplink: '/map' })).toEqual([
      '/(main)/(tabs)/map',
    ]);
  });
});
