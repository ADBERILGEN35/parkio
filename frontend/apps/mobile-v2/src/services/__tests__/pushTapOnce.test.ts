import { addNotificationTapListener, setAppIconBadgeCount } from '../pushNotifications';

// jest.mock calls are hoisted above the imports; the factories read these mocks only when called.
type Response = ReturnType<typeof tapOn>;
let mockLastResponse: Response | null = null;
let mockClearWorks = true;
const mockListeners = new Set<(response: Response) => void>();
const mockSetBadgeCountAsync = jest.fn();

jest.mock('expo-notifications', () => ({
  getLastNotificationResponse: () => mockLastResponse,
  getLastNotificationResponseAsync: async () => mockLastResponse,
  clearLastNotificationResponse: () => {
    if (!mockClearWorks) throw new Error('unavailable');
    mockLastResponse = null;
  },
  clearLastNotificationResponseAsync: async () => {
    if (mockClearWorks) mockLastResponse = null;
  },
  addNotificationResponseReceivedListener: (listener: (response: Response) => void) => {
    mockListeners.add(listener);
    return { remove: () => mockListeners.delete(listener) };
  },
  setBadgeCountAsync: (...args: unknown[]) => mockSetBadgeCountAsync(...args),
}));

jest.mock('@/services/api', () => ({ notificationsApi: {} }));

/** A tap on a push whose payload targets `route`, as expo-notifications reports it. */
function tapOn(identifier: string, route: string) {
  return {
    actionIdentifier: 'expo.modules.notifications.actions.DEFAULT',
    notification: {
      date: 1_764_496_800_000,
      request: { identifier, content: { data: { route } }, trigger: null },
    },
  };
}

/** Lets any pending response lookup finish before the routes are read. */
async function settle() {
  await new Promise((resolve) => setTimeout(resolve, 0));
}

/** The platform delivers a tap while the app runs to every listener. */
function deliver(response: Response) {
  mockLastResponse = response;
  for (const listener of [...mockListeners]) listener(response);
}

/**
 * #686: a push response that has been handled is never handled again. The root layout used to
 * subscribe again on every session refresh, and each new subscription re-read the last response.
 */
describe('push tap routing', () => {
  beforeEach(() => {
    mockLastResponse = null;
    mockClearWorks = true;
    mockListeners.clear();
    jest.clearAllMocks();
  });

  it('routes the tap that started the app once, however often the listener subscribes again', async () => {
    mockLastResponse = tapOn('launch-1', '/(main)/reports');
    const onRoute = jest.fn();

    const unsubscribe = addNotificationTapListener(onRoute);
    unsubscribe();
    // What a session refresh did on api: a new subscription.
    addNotificationTapListener(onRoute)();
    addNotificationTapListener(onRoute)();
    await settle();

    expect(onRoute.mock.calls).toEqual([['/(main)/reports']]);
    expect(mockLastResponse).toBeNull();
  });

  it('still routes it once where the platform cannot clear the last response', async () => {
    mockClearWorks = false;
    mockLastResponse = tapOn('launch-2', '/(main)/reports');
    const onRoute = jest.fn();

    addNotificationTapListener(onRoute)();
    addNotificationTapListener(onRoute)();
    await settle();

    expect(onRoute.mock.calls).toEqual([['/(main)/reports']]);
  });

  it('routes a tap once when the platform reports it both as the last response and to the listener', async () => {
    const launch = tapOn('launch-3', '/(main)/reports');
    mockLastResponse = launch;
    const onRoute = jest.fn();

    addNotificationTapListener(onRoute);
    await settle();
    deliver(launch);
    await settle();

    expect(onRoute.mock.calls).toEqual([['/(main)/reports']]);
  });

  it('routes each later tap while the app runs', async () => {
    const onRoute = jest.fn();
    addNotificationTapListener(onRoute);

    deliver(tapOn('tap-1', '/(main)/my-spots'));
    deliver(tapOn('tap-2', '/(main)/impact'));
    await settle();

    expect(onRoute.mock.calls).toEqual([['/(main)/(tabs)/my-spots'], ['/(main)/impact']]);
  });
});

describe('app icon badge', () => {
  beforeEach(() => jest.clearAllMocks());

  it('sets the count, and clears it with 0', async () => {
    mockSetBadgeCountAsync.mockResolvedValue(true);

    await setAppIconBadgeCount(3);
    await setAppIconBadgeCount(0);

    expect(mockSetBadgeCountAsync.mock.calls).toEqual([[3], [0]]);
  });

  it('fails soft where the platform has no badge', async () => {
    mockSetBadgeCountAsync.mockRejectedValue(new Error('unsupported'));

    await expect(setAppIconBadgeCount(2)).resolves.toBeUndefined();
  });
});
