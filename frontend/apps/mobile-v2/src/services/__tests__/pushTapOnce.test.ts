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

// The app's file store, kept outside the module registry so that it survives a "restart".
const mockStoredFiles = new Map<string, string>();
jest.mock('@/services/jsonStore', () => ({
  readJson: async (key: string) => {
    const stored = mockStoredFiles.get(key);
    return stored === undefined ? null : JSON.parse(stored);
  },
  writeJson: async (key: string, value: unknown) => {
    mockStoredFiles.set(key, JSON.stringify(value));
  },
}));

/** The push module as a new app process loads it: nothing in memory, only what was stored. */
function freshProcess(): typeof import('../pushNotifications') {
  let loaded: typeof import('../pushNotifications') | undefined;
  jest.isolateModules(() => {
    loaded = jest.requireActual<typeof import('../pushNotifications')>('../pushNotifications');
  });
  return loaded!;
}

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

  it('does not route a tap again in a new process, as Android replays the launch intent from Recents', async () => {
    const launch = tapOn('launch-restart', '/(main)/reports');
    mockLastResponse = launch;
    const first = freshProcess();
    await first.loadHandledNotificationTaps();
    const onRoute = jest.fn();
    first.addNotificationTapListener(onRoute);
    await settle();
    expect(onRoute.mock.calls).toEqual([['/(main)/reports']]);

    // Android kills the process in the background and recreates the activity with the same
    // intent, so expo-notifications reports the same response again in the new process.
    mockLastResponse = launch;
    mockListeners.clear();
    const restarted = freshProcess();
    await restarted.loadHandledNotificationTaps();
    const afterRestart = jest.fn();
    restarted.addNotificationTapListener(afterRestart);
    await settle();

    expect(afterRestart).not.toHaveBeenCalled();
  });

  it('keeps only the last 20 routed taps in storage', async () => {
    const routing = freshProcess();
    await routing.loadHandledNotificationTaps();
    routing.addNotificationTapListener(() => undefined);
    for (let n = 1; n <= 25; n += 1) {
      deliver(tapOn(`bounded-${n}`, '/(main)/impact'));
    }
    await settle();

    const stored = JSON.parse(mockStoredFiles.get('push-handled-taps') ?? '[]') as string[];
    expect(stored).toHaveLength(20);
    expect(stored[0]).toContain('bounded-6@');
    expect(stored[19]).toContain('bounded-25@');
  });

  it('sends a payload naming an inherited member to the notifications screen', async () => {
    const onRoute = jest.fn();
    addNotificationTapListener(onRoute);

    for (const name of ['constructor', '__proto__', 'toString', 'hasOwnProperty']) {
      deliver(tapOn(`inherited-${name}`, name));
    }
    await settle();

    expect(onRoute.mock.calls).toEqual([
      ['/(main)/notifications'],
      ['/(main)/notifications'],
      ['/(main)/notifications'],
      ['/(main)/notifications'],
    ]);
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
