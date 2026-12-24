import { useAuthStore } from '@/state/authStore';
import {
  PUSH_RETRY_BASE_MS,
  PUSH_UNREGISTER_LIMIT_MS,
  registerForPushNotifications,
  unregisterPushToken,
} from '../pushNotifications';

// jest.mock calls are hoisted above the imports; the factories read these mocks only when called.
const mockRegisterDeviceToken = jest.fn();
const mockDeactivateDeviceToken = jest.fn();
const mockGetExpoPushTokenAsync = jest.fn();
const mockGetPermissionsAsync = jest.fn();
const mockRequestPermissionsAsync = jest.fn();

jest.mock('@/services/api', () => ({
  notificationsApi: {
    registerDeviceToken: (...args: unknown[]) => mockRegisterDeviceToken(...args),
    deactivateDeviceToken: (...args: unknown[]) => mockDeactivateDeviceToken(...args),
  },
}));

jest.mock('expo-notifications', () => ({
  getPermissionsAsync: (...args: unknown[]) => mockGetPermissionsAsync(...args),
  requestPermissionsAsync: (...args: unknown[]) => mockRequestPermissionsAsync(...args),
  getExpoPushTokenAsync: (...args: unknown[]) => mockGetExpoPushTokenAsync(...args),
  addPushTokenListener: () => ({ remove: jest.fn() }),
}));

const DEVICE_TOKEN = 'ExponentPushToken[retry-device]';

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((settle) => {
    resolve = settle;
  });
  return { promise, resolve };
}

const settle = () => new Promise((done) => setTimeout(done, 0));

function signIn(id: string) {
  useAuthStore.getState().setSession({
    id,
    email: `${id}@parkio.test`,
    roles: ['USER'],
    status: 'ACTIVE',
    emailVerified: true,
  } as never);
}

/**
 * A push registration that failed is not remembered as done: a later attempt (the app returning to
 * the foreground) registers again after a back-off, and sign-out deactivates a token the server may
 * hold although its id never reached the app.
 */
describe('push registration after a failure', () => {
  let now = 1_000_000;

  beforeEach(() => {
    now += 10 * 60 * 60_000;
    jest.spyOn(Date, 'now').mockImplementation(() => now);
    jest.spyOn(console, 'warn').mockImplementation(() => undefined);
    mockGetPermissionsAsync.mockResolvedValue({ granted: true, canAskAgain: true });
    mockRequestPermissionsAsync.mockResolvedValue({ granted: true });
    mockGetExpoPushTokenAsync.mockResolvedValue({ data: DEVICE_TOKEN });
    mockRegisterDeviceToken.mockResolvedValue({ id: 'backend-token-1' });
    mockDeactivateDeviceToken.mockResolvedValue(undefined);
    signIn('account-a');
  });

  afterEach(async () => {
    await unregisterPushToken();
    useAuthStore.getState().clearSession();
    jest.restoreAllMocks();
    jest.clearAllMocks();
  });

  it('registers again on a later attempt when the server call failed', async () => {
    mockRegisterDeviceToken.mockRejectedValueOnce(new Error('503'));

    await expect(registerForPushNotifications()).resolves.toBeNull();
    now += PUSH_RETRY_BASE_MS;
    const registration = await registerForPushNotifications({ retry: true });

    expect(mockRegisterDeviceToken).toHaveBeenCalledTimes(2);
    expect(registration?.backendTokenId).toBe('backend-token-1');
  });

  it('waits out the back-off before a retry', async () => {
    mockRegisterDeviceToken.mockRejectedValueOnce(new Error('503'));
    await registerForPushNotifications();

    now += PUSH_RETRY_BASE_MS / 2;
    await expect(registerForPushNotifications({ retry: true })).resolves.toBeNull();

    expect(mockRegisterDeviceToken).toHaveBeenCalledTimes(1);
  });

  it('registers again on a later attempt when the Expo token request failed', async () => {
    mockGetExpoPushTokenAsync.mockRejectedValueOnce(new Error('network'));

    await expect(registerForPushNotifications()).resolves.toBeNull();
    now += PUSH_RETRY_BASE_MS;
    const registration = await registerForPushNotifications({ retry: true });

    expect(mockGetExpoPushTokenAsync).toHaveBeenCalledTimes(2);
    expect(registration?.backendTokenId).toBe('backend-token-1');
  });

  // Android shows its question twice at most, and a second refusal is for good.
  it.each([
    ['with a session', undefined],
    ['on a return to the app', { retry: true }],
  ])('never puts the question of the system by itself, %s', async (_when, options) => {
    mockGetPermissionsAsync.mockResolvedValue({ granted: false, canAskAgain: true });

    await expect(registerForPushNotifications(options)).resolves.toBeNull();

    expect(mockRequestPermissionsAsync).not.toHaveBeenCalled();
    expect(mockRegisterDeviceToken).not.toHaveBeenCalled();
  });

  it('registers on the next return to the app once the permission is given in the settings', async () => {
    mockGetPermissionsAsync.mockResolvedValueOnce({ granted: false, canAskAgain: false });
    await registerForPushNotifications();

    const registration = await registerForPushNotifications({ retry: true });

    expect(registration?.backendTokenId).toBe('backend-token-1');
  });

  it('deactivates at sign-out a token whose registration answer was lost', async () => {
    mockRegisterDeviceToken.mockRejectedValueOnce(new Error('timeout'));
    await registerForPushNotifications();

    await unregisterPushToken();

    expect(mockRegisterDeviceToken).toHaveBeenCalledTimes(2);
    expect(mockRegisterDeviceToken.mock.calls[1][0]).toBe(DEVICE_TOKEN);
    expect(mockDeactivateDeviceToken).toHaveBeenCalledWith('backend-token-1');
  });

  it('sends nothing at sign-out for a token of an earlier session', async () => {
    mockRegisterDeviceToken.mockRejectedValueOnce(new Error('timeout'));
    await registerForPushNotifications();
    useAuthStore.getState().clearSession();
    signIn('account-b');

    await unregisterPushToken();

    expect(mockRegisterDeviceToken).toHaveBeenCalledTimes(1);
    expect(mockDeactivateDeviceToken).not.toHaveBeenCalled();
  });

  it("starts the next session's own attempt, and takes the token back after an earlier session's late answer", async () => {
    const late = deferred<{ id: string }>();
    mockRegisterDeviceToken
      .mockReturnValueOnce(late.promise)
      .mockResolvedValueOnce({ id: 'backend-token-b' })
      .mockResolvedValueOnce({ id: 'backend-token-b2' });
    const first = registerForPushNotifications();
    await settle();
    expect(mockRegisterDeviceToken).toHaveBeenCalledTimes(1);

    useAuthStore.getState().clearSession();
    signIn('account-b');
    const second = await registerForPushNotifications();
    expect(second?.backendTokenId).toBe('backend-token-b');

    late.resolve({ id: 'backend-token-a' });
    await expect(first).resolves.toBeNull();
    await settle();

    expect(mockRegisterDeviceToken).toHaveBeenCalledTimes(3);
    expect(mockRegisterDeviceToken.mock.calls[2][0]).toBe(DEVICE_TOKEN);
    expect((await registerForPushNotifications())?.backendTokenId).toBe('backend-token-b2');
  });

  it("waits for this session's running registration at sign-out and deactivates it", async () => {
    const answer = deferred<{ id: string }>();
    mockRegisterDeviceToken.mockReturnValueOnce(answer.promise);
    void registerForPushNotifications();
    await settle();

    const signingOut = unregisterPushToken();
    answer.resolve({ id: 'backend-token-late' });
    await signingOut;

    expect(mockDeactivateDeviceToken).toHaveBeenCalledWith('backend-token-late');
  });

  it('finishes the push clean-up within its limit when the network hangs', async () => {
    await registerForPushNotifications();
    mockDeactivateDeviceToken.mockReturnValueOnce(new Promise(() => undefined));
    jest.useFakeTimers();
    try {
      let done = false;
      const signingOut = unregisterPushToken().then(() => {
        done = true;
      });
      await jest.advanceTimersByTimeAsync(PUSH_UNREGISTER_LIMIT_MS);
      await signingOut;
      expect(done).toBe(true);
    } finally {
      jest.useRealTimers();
    }
  });

  it('does not report an ended session for a request refused during the push clean-up', async () => {
    await registerForPushNotifications();
    // What the api client does on a refused request whose refresh fails.
    mockDeactivateDeviceToken.mockImplementationOnce(async () => {
      useAuthStore.getState().clearSession('expired');
      throw new Error('401');
    });

    await unregisterPushToken();

    expect(useAuthStore.getState().sessionEndReason).toBeNull();
  });

  it("never touches the next session's registration from a clean-up that outlived its limit", async () => {
    const lateAnswer = deferred<{ id: string }>();
    mockRegisterDeviceToken.mockReturnValueOnce(lateAnswer.promise);
    jest.useFakeTimers();
    try {
      void registerForPushNotifications();
      await jest.advanceTimersByTimeAsync(0);

      // Sign-out gives up on the clean-up at its limit and ends the session.
      const signingOut = unregisterPushToken();
      await jest.advanceTimersByTimeAsync(PUSH_UNREGISTER_LIMIT_MS);
      await signingOut;
      useAuthStore.getState().clearSession();

      // The same account signs in again and registers the same device token.
      signIn('account-a');
      mockRegisterDeviceToken.mockResolvedValueOnce({ id: 'backend-token-next' });
      const next = await registerForPushNotifications();
      expect(next?.backendTokenId).toBe('backend-token-next');

      // Only now does the first session's registration answer.
      lateAnswer.resolve({ id: 'backend-token-late' });
      await jest.advanceTimersByTimeAsync(0);
      await jest.advanceTimersByTimeAsync(0);

      expect(mockDeactivateDeviceToken).not.toHaveBeenCalled();
      expect(await registerForPushNotifications()).not.toBeNull();
    } finally {
      jest.useRealTimers();
    }
  });
});
