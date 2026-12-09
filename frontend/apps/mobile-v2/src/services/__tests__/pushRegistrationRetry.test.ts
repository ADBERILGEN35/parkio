import { useAuthStore } from '@/state/authStore';
import {
  PUSH_RETRY_BASE_MS,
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

  it('never shows the permission dialog on a retry', async () => {
    mockGetPermissionsAsync.mockResolvedValue({ granted: false, canAskAgain: true });

    await expect(registerForPushNotifications({ retry: true })).resolves.toBeNull();

    expect(mockRequestPermissionsAsync).not.toHaveBeenCalled();
    expect(mockRegisterDeviceToken).not.toHaveBeenCalled();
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
});
