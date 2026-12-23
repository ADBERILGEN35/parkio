/**
 * MAUTH-12, client part: the sign-out on the session-restore screen has no session to deactivate
 * this device's push token on the server with, so the device gives the token up at the push
 * service itself. Android needs the network for that: a release that fails is kept, also across a
 * restart, and tried again when the connection comes back while signed out, until it works or a
 * session begins (whose registration takes the token over).
 */

// jest.mock calls are hoisted above the imports; the factories read these mocks only when called.
const mockUnregisterForNotificationsAsync = jest.fn();
const mockSetAutoServerRegistrationEnabledAsync = jest.fn();
const mockGetExpoPushTokenAsync = jest.fn();
const mockRegisterDeviceToken = jest.fn();
const mockDeactivateDeviceToken = jest.fn();

jest.mock('expo-notifications', () => ({
  unregisterForNotificationsAsync: (...args: unknown[]) => mockUnregisterForNotificationsAsync(...args),
  setAutoServerRegistrationEnabledAsync: (...args: unknown[]) => mockSetAutoServerRegistrationEnabledAsync(...args),
  getPermissionsAsync: async () => ({ granted: true, canAskAgain: true }),
  requestPermissionsAsync: async () => ({ granted: true }),
  getExpoPushTokenAsync: (...args: unknown[]) => mockGetExpoPushTokenAsync(...args),
  addPushTokenListener: () => ({ remove: () => undefined }),
}));

jest.mock('@/services/api', () => ({
  notificationsApi: {
    registerDeviceToken: (...args: unknown[]) => mockRegisterDeviceToken(...args),
    deactivateDeviceToken: (...args: unknown[]) => mockDeactivateDeviceToken(...args),
  },
}));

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
  removeJson: async (key: string) => {
    mockStoredFiles.delete(key);
  },
}));

const RELEASE_KEY = 'push-device-release';
const EXPO_TOKEN = 'ExponentPushToken[this-device]';

type NetInfoListener = (state: { isConnected: boolean | null }) => void;

/** A new app process: the push module with its own auth store and NetInfo, and what was stored. */
function freshProcess() {
  let loaded!: {
    push: typeof import('../pushNotifications');
    useAuthStore: typeof import('@/state/authStore').useAuthStore;
    connection: (isConnected: boolean) => void;
  };
  jest.isolateModules(() => {
    // NetInfo as the app sees it: a listener stops hearing once it unsubscribes.
    const listeners = new Set<NetInfoListener>();
    const NetInfo = jest.requireMock<{ addEventListener: jest.Mock }>('@react-native-community/netinfo');
    NetInfo.addEventListener.mockImplementation((listener: NetInfoListener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    });
    const push = jest.requireActual<typeof import('../pushNotifications')>('../pushNotifications');
    const { useAuthStore } = jest.requireActual<typeof import('@/state/authStore')>('@/state/authStore');
    const connection = (isConnected: boolean) => {
      for (const listener of [...listeners]) listener({ isConnected });
    };
    loaded = { push, useAuthStore, connection };
  });
  return loaded;
}

function user(id: string) {
  return { id, email: `${id}@parkio.test`, roles: ['USER'], status: 'ACTIVE', emailVerified: true } as never;
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((settle) => {
    resolve = settle;
  });
  return { promise, resolve };
}

/** Lets the promise chains started so far run to their end. */
async function settle() {
  for (let i = 0; i < 5; i += 1) {
    await new Promise((done) => setTimeout(done, 0));
  }
}

const offline = () => new Error('Unregistering for notifications failed: SERVICE_NOT_AVAILABLE');

describe('push token given up on the device (MAUTH-12)', () => {
  beforeEach(() => {
    mockStoredFiles.clear();
    mockUnregisterForNotificationsAsync.mockReset();
    mockUnregisterForNotificationsAsync.mockResolvedValue(undefined);
    mockSetAutoServerRegistrationEnabledAsync.mockReset();
    mockSetAutoServerRegistrationEnabledAsync.mockResolvedValue(undefined);
    mockGetExpoPushTokenAsync.mockReset();
    mockGetExpoPushTokenAsync.mockResolvedValue({ data: EXPO_TOKEN });
    mockDeactivateDeviceToken.mockReset();
    mockDeactivateDeviceToken.mockResolvedValue(undefined);
    mockRegisterDeviceToken.mockReset();
    mockRegisterDeviceToken.mockResolvedValue({ id: 'backend-token-1' });
    jest.spyOn(console, 'warn').mockImplementation(() => undefined);
  });

  afterEach(() => {
    jest.useRealTimers();
    jest.restoreAllMocks();
  });

  it('gives the token up at the push service, and keeps nothing pending once that worked', async () => {
    const { push, useAuthStore } = freshProcess();
    useAuthStore.setState({ status: 'restorePending', user: null });

    await push.releasePushTokenOnDevice();

    expect(mockUnregisterForNotificationsAsync).toHaveBeenCalledTimes(1);
    expect(mockStoredFiles.has(RELEASE_KEY)).toBe(false);
  });

  // expo-notifications registers the device again at every start while its automatic server
  // registration is on (getExpoPushTokenAsync turns it on), which would undo the release.
  it('turns the automatic re-registration off before it gives the token up', async () => {
    const { push, useAuthStore } = freshProcess();
    useAuthStore.setState({ status: 'restorePending', user: null });

    await push.releasePushTokenOnDevice();

    expect(mockSetAutoServerRegistrationEnabledAsync).toHaveBeenCalledWith(false);
    expect(mockSetAutoServerRegistrationEnabledAsync.mock.invocationCallOrder[0]).toBeLessThan(
      mockUnregisterForNotificationsAsync.mock.invocationCallOrder[0],
    );
  });

  // iOS with an unpatched expo-notifications 56 rejects the call (a null registration info); the
  // worst case is then the release without it, never no release.
  it('still gives the token up when the automatic re-registration cannot be turned off, and tries that again', async () => {
    const { push, useAuthStore, connection } = freshProcess();
    useAuthStore.setState({ status: 'anonymous', user: null });
    mockSetAutoServerRegistrationEnabledAsync.mockRejectedValueOnce(
      new Error("Argument cast failed: Cannot cast 'null' for argument 'registrationInfo' to 'String'"),
    );

    await push.releasePushTokenOnDevice();

    expect(mockUnregisterForNotificationsAsync).toHaveBeenCalledTimes(1);
    expect(mockStoredFiles.get(RELEASE_KEY)).toBe('true');

    connection(false);
    connection(true);
    await settle();

    expect(mockSetAutoServerRegistrationEnabledAsync).toHaveBeenCalledTimes(2);
    expect(mockUnregisterForNotificationsAsync).toHaveBeenCalledTimes(2);
    expect(mockStoredFiles.has(RELEASE_KEY)).toBe(false);
  });

  it('keeps a release that failed offline, and tries it again when the connection comes back', async () => {
    const { push, useAuthStore, connection } = freshProcess();
    useAuthStore.setState({ status: 'anonymous', user: null });
    mockUnregisterForNotificationsAsync.mockRejectedValueOnce(offline());

    await push.releasePushTokenOnDevice();
    expect(mockStoredFiles.get(RELEASE_KEY)).toBe('true');

    connection(false);
    connection(true);
    await settle();

    expect(mockUnregisterForNotificationsAsync).toHaveBeenCalledTimes(2);
    expect(mockStoredFiles.has(RELEASE_KEY)).toBe(false);
  });

  it('does not take the connection state reported on subscribing for a reconnect', async () => {
    const { push, useAuthStore, connection } = freshProcess();
    useAuthStore.setState({ status: 'anonymous', user: null });
    mockUnregisterForNotificationsAsync.mockRejectedValueOnce(offline());
    await push.releasePushTokenOnDevice();

    connection(true);
    await settle();

    expect(mockUnregisterForNotificationsAsync).toHaveBeenCalledTimes(1);
    expect(mockStoredFiles.get(RELEASE_KEY)).toBe('true');
  });

  it('takes up a release an earlier run could not finish once the start finds nobody signed in', async () => {
    mockStoredFiles.set(RELEASE_KEY, 'true');
    const { push, useAuthStore } = freshProcess();

    await push.resumePushTokenRelease();
    // The stored session, if any, is still being read.
    expect(mockUnregisterForNotificationsAsync).not.toHaveBeenCalled();
    useAuthStore.getState().finishBootstrap();
    await settle();

    expect(mockUnregisterForNotificationsAsync).toHaveBeenCalledTimes(1);
    expect(mockStoredFiles.has(RELEASE_KEY)).toBe(false);
  });

  it('gives a release left by an earlier run up when the start restores a session', async () => {
    mockStoredFiles.set(RELEASE_KEY, 'true');
    const { push, useAuthStore } = freshProcess();

    await push.resumePushTokenRelease();
    useAuthStore.getState().setRefreshedSession(user('account-a'));
    await settle();

    expect(mockUnregisterForNotificationsAsync).not.toHaveBeenCalled();
    expect(mockStoredFiles.has(RELEASE_KEY)).toBe(false);
  });

  it('gives a pending release up once a session begins, whose registration takes the token over', async () => {
    const { push, useAuthStore, connection } = freshProcess();
    useAuthStore.setState({ status: 'anonymous', user: null });
    mockUnregisterForNotificationsAsync.mockRejectedValueOnce(offline());
    await push.releasePushTokenOnDevice();

    useAuthStore.getState().setSession(user('account-b'));
    // That account signs out again, then the connection comes back.
    useAuthStore.getState().clearSession();
    connection(false);
    connection(true);
    await settle();

    expect(mockUnregisterForNotificationsAsync).toHaveBeenCalledTimes(1);
    expect(mockStoredFiles.has(RELEASE_KEY)).toBe(false);
  });

  it('lets a registration wait for a release still running before it asks for a token', async () => {
    const { push, useAuthStore } = freshProcess();
    useAuthStore.setState({ status: 'restorePending', user: null });
    const release = deferred<void>();
    mockUnregisterForNotificationsAsync.mockReturnValueOnce(release.promise);
    const signingOut = push.releasePushTokenOnDevice();

    useAuthStore.getState().setSession(user('account-b'));
    const registration = push.registerForPushNotifications();
    await settle();
    expect(mockGetExpoPushTokenAsync).not.toHaveBeenCalled();

    release.resolve();

    await expect(registration).resolves.toMatchObject({ token: EXPO_TOKEN });
    expect(mockGetExpoPushTokenAsync).toHaveBeenCalledTimes(1);
    await signingOut;
  });

  it('lets the sign-out wait for the push service at most PUSH_UNREGISTER_LIMIT_MS', async () => {
    jest.useFakeTimers();
    const { push, useAuthStore } = freshProcess();
    useAuthStore.setState({ status: 'restorePending', user: null });
    mockUnregisterForNotificationsAsync.mockReturnValueOnce(new Promise(() => undefined));
    let done = false;

    void push.releasePushTokenOnDevice().then(() => {
      done = true;
    });
    await jest.advanceTimersByTimeAsync(push.PUSH_UNREGISTER_LIMIT_MS - 1);
    expect(done).toBe(false);
    await jest.advanceTimersByTimeAsync(1);

    expect(done).toBe(true);
    expect(mockStoredFiles.get(RELEASE_KEY)).toBe('true');
  });
});

/** MC-12: a sign-out whose request to the server fails leaves the token active there. */
describe('sign-out when the server cannot be told', () => {
  beforeEach(() => {
    mockStoredFiles.clear();
    mockUnregisterForNotificationsAsync.mockReset().mockResolvedValue(undefined);
    mockSetAutoServerRegistrationEnabledAsync.mockReset().mockResolvedValue(undefined);
    mockGetExpoPushTokenAsync.mockReset().mockResolvedValue({ data: EXPO_TOKEN });
    mockRegisterDeviceToken.mockReset().mockResolvedValue({ id: 'backend-token-1' });
    mockDeactivateDeviceToken.mockReset().mockResolvedValue(undefined);
    jest.spyOn(console, 'warn').mockImplementation(() => undefined);
  });

  async function signedIn() {
    const app = freshProcess();
    app.useAuthStore.getState().setSession(user('user-a'));
    await app.push.registerForPushNotifications();
    return app;
  }

  it('gives the token up on the phone once the session has ended', async () => {
    const { push, useAuthStore } = await signedIn();
    mockDeactivateDeviceToken.mockRejectedValue(new Error('offline'));
    await push.unregisterPushToken();
    await settle();
    // Not before: a password change that is refused keeps the session and its pushes.
    expect(mockUnregisterForNotificationsAsync).not.toHaveBeenCalled();
    useAuthStore.getState().clearSession();
    await settle();
    expect(mockUnregisterForNotificationsAsync).toHaveBeenCalledTimes(1);
  });

  it('does so too for a registration that never got through in this run', async () => {
    mockGetExpoPushTokenAsync.mockRejectedValue(new Error('offline'));
    const { push, useAuthStore } = await signedIn();
    await push.unregisterPushToken();
    useAuthStore.getState().clearSession();
    await settle();
    expect(mockUnregisterForNotificationsAsync).toHaveBeenCalledTimes(1);
  });

  it('keeps the token when the server was told', async () => {
    const { push, useAuthStore } = await signedIn();
    await push.unregisterPushToken();
    useAuthStore.getState().clearSession();
    await settle();
    expect(mockDeactivateDeviceToken).toHaveBeenCalledWith('backend-token-1');
    expect(mockUnregisterForNotificationsAsync).not.toHaveBeenCalled();
  });

  it('forgets it when the session went on and registered again', async () => {
    const { push, useAuthStore } = await signedIn();
    mockDeactivateDeviceToken.mockRejectedValueOnce(new Error('offline'));
    await push.unregisterPushToken();
    await push.registerForPushNotifications();
    await push.unregisterPushToken();
    useAuthStore.getState().clearSession();
    await settle();
    expect(mockUnregisterForNotificationsAsync).not.toHaveBeenCalled();
  });
});
