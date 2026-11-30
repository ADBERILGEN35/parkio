import { addNotificationTapListener } from '../pushNotifications';

const CASE_ID = '0b8f6c3a-0000-4000-8000-0000000000d1';

const mockGetLastNotificationResponseAsync = jest.fn();
const mockAddNotificationResponseReceivedListener = jest.fn();

jest.mock('@/services/api', () => ({ notificationsApi: {} }));

jest.mock('expo-notifications', () => ({
  getLastNotificationResponseAsync: (...args: unknown[]) => mockGetLastNotificationResponseAsync(...args),
  addNotificationResponseReceivedListener: (...args: unknown[]) =>
    mockAddNotificationResponseReceivedListener(...args),
}));

let taps = 0;

/** A tap on its own push: #686 routes each push (`identifier@date`) only once. */
function response(data: Record<string, unknown>) {
  taps += 1;
  return { notification: { date: taps, request: { identifier: `decision-${taps}`, content: { data } } } };
}

/** #667: a tapped decision push opens the appeal of the case it names. */
describe('push tap on a decision about the user', () => {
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

  it('opens the appeal of the named case', () => {
    expect(tap({ route: '/(main)/reports', deeplink: '/reports', caseId: CASE_ID })).toEqual([
      `/(main)/reports?caseId=${CASE_ID}`,
    ]);
  });

  it('opens the reports screen when the push names no case, or a malformed one', () => {
    expect(tap({ route: '/(main)/reports', deeplink: '/reports' })).toEqual(['/(main)/reports']);
    expect(tap({ route: '/(main)/reports', caseId: '../moderation' })).toEqual(['/(main)/reports']);
  });

  it('keeps every other route as it was', () => {
    expect(tap({ route: '/(main)/impact', caseId: CASE_ID })).toEqual(['/(main)/impact']);
  });
});
