import { waitFor } from '@testing-library/react-native';
import { useAuthStore } from '@/state/authStore';
import {
  hasPushRegistration,
  registerForPushNotifications,
  unregisterPushToken,
} from '../pushNotifications';

// jest.mock calls are hoisted above the imports; the factories read these mocks only when called.
const mockRegisterDeviceToken = jest.fn();
const mockDeactivateDeviceToken = jest.fn();
const mockGetExpoPushTokenAsync = jest.fn();
const mockAddPushTokenListener = jest.fn();

jest.mock('@/services/api', () => ({
  notificationsApi: {
    registerDeviceToken: (...args: unknown[]) => mockRegisterDeviceToken(...args),
    deactivateDeviceToken: (...args: unknown[]) => mockDeactivateDeviceToken(...args),
  },
}));

jest.mock('expo-notifications', () => ({
  getPermissionsAsync: async () => ({ granted: true, canAskAgain: true }),
  requestPermissionsAsync: async () => ({ granted: true }),
  getExpoPushTokenAsync: (...args: unknown[]) => mockGetExpoPushTokenAsync(...args),
  addPushTokenListener: (...args: unknown[]) => mockAddPushTokenListener(...args),
}));

const EXPO_TOKEN = 'ExponentPushToken[this-device]';
const ROTATED_EXPO_TOKEN = 'ExponentPushToken[this-device-rotated]';
/** What the push token listener hands over: the platform's own token, which Expo cannot send to. */
const NATIVE_TOKEN = { type: 'android', data: 'native-fcm-token-replaced' };

type DeviceTokenListener = (token: { type: string; data: string }) => void;

let replaceDeviceToken!: DeviceTokenListener;

function signIn(id: string) {
  useAuthStore.getState().setSession({
    id,
    email: `${id}@parkio.test`,
    roles: ['USER'],
    status: 'ACTIVE',
    emailVerified: true,
  } as never);
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((settle) => {
    resolve = settle;
  });
  return { promise, resolve };
}

/** Lets the listener's promise chain run to its end. */
async function settle() {
  for (let i = 0; i < 5; i += 1) {
    await new Promise((done) => setTimeout(done, 0));
  }
}

/**
 * The push service can replace this device's token while the app runs. The server sends through
 * Expo, so what it holds must stay the Expo push token (`ExponentPushToken[...]`), and Expo must
 * learn the new device token, or every push to this device fails from then on.
 */
describe('push token replaced by the push service', () => {
  beforeEach(() => {
    let registered = 0;
    mockRegisterDeviceToken.mockImplementation(async () => {
      registered += 1;
      return { id: `backend-token-${registered}` };
    });
    mockDeactivateDeviceToken.mockResolvedValue(undefined);
    mockGetExpoPushTokenAsync.mockResolvedValue({ data: EXPO_TOKEN });
    mockAddPushTokenListener.mockImplementation((listener: DeviceTokenListener) => {
      replaceDeviceToken = listener;
      return { remove: jest.fn() };
    });
  });

  afterEach(async () => {
    await unregisterPushToken();
    useAuthStore.setState({ status: 'anonymous', user: null });
    jest.clearAllMocks();
  });

  it('registers the Expo push token for the new device token, never the native token', async () => {
    signIn('account-a');
    await registerForPushNotifications();
    mockGetExpoPushTokenAsync.mockResolvedValueOnce({ data: ROTATED_EXPO_TOKEN });

    replaceDeviceToken(NATIVE_TOKEN);

    await waitFor(() => expect(mockRegisterDeviceToken).toHaveBeenCalledTimes(2));
    expect(mockGetExpoPushTokenAsync).toHaveBeenLastCalledWith({ devicePushToken: NATIVE_TOKEN });
    expect(mockRegisterDeviceToken.mock.calls.map(([token]) => token)).toEqual([
      EXPO_TOKEN,
      ROTATED_EXPO_TOKEN,
    ]);
    await unregisterPushToken();
    expect(mockDeactivateDeviceToken).toHaveBeenCalledWith('backend-token-2');
  });

  it('tells Expo about the new device token and keeps the registration when the Expo token stays', async () => {
    signIn('account-a');
    await registerForPushNotifications();

    replaceDeviceToken(NATIVE_TOKEN);
    await settle();

    expect(mockGetExpoPushTokenAsync).toHaveBeenLastCalledWith({ devicePushToken: NATIVE_TOKEN });
    expect(mockRegisterDeviceToken).toHaveBeenCalledTimes(1);
    expect(hasPushRegistration()).toBe(true);
    await unregisterPushToken();
    expect(mockDeactivateDeviceToken).toHaveBeenCalledWith('backend-token-1');
  });

  it('asks Expo again on a later attempt when it cannot be reached, and still deactivates at sign-out', async () => {
    signIn('account-a');
    await registerForPushNotifications();
    mockGetExpoPushTokenAsync.mockRejectedValueOnce(new Error('ERR_NOTIFICATIONS_NETWORK_ERROR'));

    replaceDeviceToken(NATIVE_TOKEN);
    await settle();

    expect(mockRegisterDeviceToken).toHaveBeenCalledTimes(1);
    expect(hasPushRegistration()).toBe(false);
    // Sign-out learns the registered token's id again (an upsert) and deactivates it.
    await unregisterPushToken();
    expect(mockRegisterDeviceToken).toHaveBeenLastCalledWith(EXPO_TOKEN, 'IOS');
    expect(mockDeactivateDeviceToken).toHaveBeenCalledWith('backend-token-2');
  });

  it('registers the new Expo token on the next attempt after Expo could not be reached', async () => {
    signIn('account-a');
    await registerForPushNotifications();
    mockGetExpoPushTokenAsync.mockRejectedValueOnce(new Error('ERR_NOTIFICATIONS_NETWORK_ERROR'));
    replaceDeviceToken(NATIVE_TOKEN);
    await settle();
    mockGetExpoPushTokenAsync.mockResolvedValueOnce({ data: ROTATED_EXPO_TOKEN });

    const again = await registerForPushNotifications();

    expect(again?.token).toBe(ROTATED_EXPO_TOKEN);
    expect(mockRegisterDeviceToken).toHaveBeenLastCalledWith(ROTATED_EXPO_TOKEN, 'IOS');
  });

  it('registers nothing for a replaced token whose session ended while Expo answered', async () => {
    signIn('account-a');
    await registerForPushNotifications();
    const expo = deferred<{ data: string }>();
    mockGetExpoPushTokenAsync.mockReturnValueOnce(expo.promise);

    replaceDeviceToken(NATIVE_TOKEN);
    useAuthStore.getState().clearSession();
    expo.resolve({ data: ROTATED_EXPO_TOKEN });
    await settle();

    expect(mockRegisterDeviceToken).toHaveBeenCalledTimes(1);
  });
});
