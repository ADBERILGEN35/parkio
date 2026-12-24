import { AppState, Linking, type AppStateStatus } from 'react-native';
import { act, fireEvent, screen } from '@testing-library/react-native';
import { en, tr } from '@/i18n/translations';
import { unregisterPushToken } from '@/services/pushNotifications';
import { useAuthStore } from '@/state/authStore';
import { renderWithProviders } from '@/test/renderWithProviders';
import { PushPermissionNotice } from '../PushPermissionNotice';

// jest.mock calls are hoisted above the imports; the factories read these mocks only when called.
const mockGetPermissions = jest.fn();
const mockRequestPermissions = jest.fn();
const mockRegisterDeviceToken = jest.fn();

jest.mock('expo-notifications', () => ({
  getPermissionsAsync: () => mockGetPermissions(),
  requestPermissionsAsync: () => mockRequestPermissions(),
  getExpoPushTokenAsync: async () => ({ data: 'ExponentPushToken[notice-device]' }),
  addPushTokenListener: () => ({ remove: jest.fn() }),
}));
jest.mock('@/services/api', () => ({
  notificationsApi: {
    registerDeviceToken: (...args: unknown[]) => mockRegisterDeviceToken(...args),
    deactivateDeviceToken: async () => undefined,
  },
}));

const REFUSED = "Telefonunuz Parkio'nun bildirim göstermesine izin vermiyor.";
const button = (name: string) => screen.queryByRole('button', { name });

/** The permission reaches the page with promises only. */
const settle = () =>
  act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
async function open() {
  renderWithProviders(<PushPermissionNotice />);
  await settle();
}

/** Somebody who refused once read the system's question again at the next start, without a word before it. */
describe('a phone that shows no notifications of the app', () => {
  let listeners: ((state: AppStateStatus) => void)[];
  beforeEach(() => {
    jest.clearAllMocks();
    listeners = [];
    jest.spyOn(AppState, 'addEventListener').mockImplementation((_type, listener) => {
      listeners.push(listener as (state: AppStateStatus) => void);
      return { remove: jest.fn() } as unknown as ReturnType<typeof AppState.addEventListener>;
    });
    mockRegisterDeviceToken.mockResolvedValue({ id: 'backend-token-1' });
    useAuthStore.getState().setSession({
      id: 'account-a',
      email: 'account-a@parkio.test',
      roles: ['USER'],
      status: 'ACTIVE',
      emailVerified: true,
    } as never);
  });
  afterEach(async () => {
    await unregisterPushToken();
    act(() => useAuthStore.getState().clearSession());
    jest.restoreAllMocks();
  });

  it('says so, asks the system at a press, and registers the phone after a yes', async () => {
    mockGetPermissions.mockResolvedValue({ granted: false, canAskAgain: true });
    mockRequestPermissions.mockImplementation(async () => {
      mockGetPermissions.mockResolvedValue({ granted: true, canAskAgain: true });
      return { granted: true };
    });
    await open();
    expect(screen.getByText(REFUSED)).toBeOnTheScreen();
    expect(mockRequestPermissions).not.toHaveBeenCalled();

    fireEvent.press(button('Bildirim izni iste')!);
    await settle();
    expect(mockRequestPermissions).toHaveBeenCalledTimes(1);
    expect(screen.queryByText(REFUSED)).toBeNull();
    expect(mockRegisterDeviceToken).toHaveBeenCalledTimes(1);
  });

  it('leads to the settings of the phone once it asks no more, and looks again on the way back', async () => {
    const openSettings = jest.spyOn(Linking, 'openSettings').mockResolvedValue(undefined);
    mockGetPermissions.mockResolvedValue({ granted: false, canAskAgain: true });
    mockRequestPermissions.mockImplementation(async () => {
      mockGetPermissions.mockResolvedValue({ granted: false, canAskAgain: false });
      return { granted: false };
    });
    await open();
    fireEvent.press(button('Bildirim izni iste')!);
    await settle();
    expect(screen.getByText(REFUSED)).toBeOnTheScreen();
    fireEvent.press(button('Ayarları aç')!);
    expect(openSettings).toHaveBeenCalledTimes(1);
    expect(mockRequestPermissions).toHaveBeenCalledTimes(1);

    mockGetPermissions.mockResolvedValue({ granted: true, canAskAgain: true });
    await act(async () => listeners.forEach((listener) => listener('active')));
    expect(screen.queryByText(REFUSED)).toBeNull();
  });

  it('asks once for two presses, and again after a "no"', async () => {
    let refuse = () => {};
    mockGetPermissions.mockResolvedValue({ granted: false, canAskAgain: true });
    mockRequestPermissions.mockImplementation(
      () => new Promise((resolve) => (refuse = () => resolve({ granted: false }))),
    );
    await open();
    fireEvent.press(button('Bildirim izni iste')!);
    fireEvent.press(button('Bildirim izni iste')!);
    await settle();
    expect(mockRequestPermissions).toHaveBeenCalledTimes(1);

    refuse();
    await settle();
    fireEvent.press(button('Bildirim izni iste')!);
    expect(mockRequestPermissions).toHaveBeenCalledTimes(2);
  });

  it.each([
    ['shows them', async () => ({ granted: true, canAskAgain: true })],
    ['does not say', async () => Promise.reject(new Error('unavailable'))],
  ])('is not claimed of one that %s', async (_what, answer) => {
    mockGetPermissions.mockImplementation(answer);
    await open();
    expect(mockGetPermissions).toHaveBeenCalled();
    expect(screen.queryByText(REFUSED)).toBeNull();
  });

  // App Store: no button before the system's question may answer it ("Allow").
  it('has its words in both languages, and none that answers the question', () => {
    expect(tr['profile.prefs.phoneRefuses']).toBe(REFUSED);
    expect(en['profile.prefs.phoneRefuses']).toBe('Your phone does not allow Parkio to show notifications.');
    expect(tr['profile.prefs.askPermission']).toBe('Bildirim izni iste');
    expect(en['profile.prefs.askPermission']).toBe('Ask for notification access');
  });
});
