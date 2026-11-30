import { act, fireEvent, screen, waitFor } from '@testing-library/react-native';
import { UnauthorizedError } from '@parkio/api-client';
import { en, tr } from '@/i18n/translations';
import { renderWithProviders } from '@/test/renderWithProviders';
import ChangePasswordScreen from '../../../../app/(main)/profile/change-password';

// jest.mock calls are hoisted above the imports; the factories read these mocks only when called.
const mockCalls: string[] = [];
const mockReplace = jest.fn((href: string) => mockCalls.push(`replace ${href}`));
const mockBack = jest.fn(() => mockCalls.push('back'));
const mockChangePassword = jest.fn();
const mockSignOut = jest.fn(async () => {
  mockCalls.push('signOut');
});
const mockUnregisterPushToken = jest.fn(async () => {
  mockCalls.push('unregisterPushToken');
});
const mockRegisterForPushNotifications = jest.fn(async () => {
  mockCalls.push('registerForPushNotifications');
  return null;
});
const mockToast = jest.fn((message: string) => mockCalls.push(`toast ${message}`));
const mockHasPushRegistration = jest.fn(() => true);

jest.mock('expo-router', () => ({
  useRouter: () => ({ replace: mockReplace, push: jest.fn(), back: mockBack, canGoBack: () => true }),
}));

jest.mock('@/services/api', () => ({
  authApi: { changePassword: (...args: unknown[]) => mockChangePassword(...args) },
}));

jest.mock('@/services/auth', () => ({
  signOut: () => mockSignOut(),
}));

jest.mock('@/services/pushNotifications', () => ({
  hasPushRegistration: () => mockHasPushRegistration(),
  unregisterPushToken: () => mockUnregisterPushToken(),
  registerForPushNotifications: () => mockRegisterForPushNotifications(),
}));

jest.mock('@/providers/ToastProvider', () => ({
  useToast: () => ({ show: (message: string) => mockToast(message) }),
}));

const NEW_PASSWORD = 'Fresh-password-2';

function submit() {
  fireEvent.changeText(screen.getByLabelText(tr['profile.password.current']), 'Current-password-1');
  fireEvent.changeText(screen.getByLabelText(tr['profile.password.new']), NEW_PASSWORD);
  fireEvent.press(screen.getByRole('button', { name: tr['common.save'] }));
}

/**
 * #672 (AUTH-05): a successful password change revokes every session on the server, this one
 * included. Mobile does what web does: it releases this device's push token (while the session
 * can still authorize that), signs out, and says why.
 */
describe('change password', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    mockCalls.length = 0;
    mockHasPushRegistration.mockReturnValue(true);
  });

  function failChange() {
    mockChangePassword.mockImplementation(async () => {
      mockCalls.push('changePassword');
      throw new UnauthorizedError({
        code: 'INVALID_CREDENTIALS',
        message: 'Invalid email or password.',
        traceId: 'trace-test',
        timestamp: '2026-11-30T10:00:00Z',
      });
    });
  }

  it('explains the sign-out in Turkish (siz) and English', () => {
    expect(tr['profile.password.changed']).toBe(
      'Şifreniz değiştirildi ve tüm cihazlardaki oturumlarınız kapatıldı. Yeni şifrenizle tekrar giriş yapın.',
    );
    expect(en['profile.password.changed']).toBe(
      'Password changed, and your sessions on all devices were closed. Sign in again with your new password.',
    );
  });

  it('releases the push token, changes the password, signs out and explains why', async () => {
    mockChangePassword.mockImplementation(async () => {
      mockCalls.push('changePassword');
    });
    renderWithProviders(<ChangePasswordScreen />);

    submit();

    await waitFor(() => expect(mockReplace).toHaveBeenCalledWith('/(auth)/login'));
    expect(mockChangePassword).toHaveBeenCalledWith({
      currentPassword: 'Current-password-1',
      newPassword: NEW_PASSWORD,
    });
    expect(mockCalls).toEqual([
      'unregisterPushToken',
      'changePassword',
      'signOut',
      `toast ${tr['profile.password.changed']}`,
      'replace /(auth)/login',
    ]);
    expect(mockBack).not.toHaveBeenCalled();
    expect(mockRegisterForPushNotifications).not.toHaveBeenCalled();
  });

  it('keeps the session and takes the push token back when the change fails', async () => {
    failChange();
    renderWithProviders(<ChangePasswordScreen />);

    submit();

    await waitFor(() => expect(mockRegisterForPushNotifications).toHaveBeenCalledTimes(1));
    expect(mockCalls).toEqual(['unregisterPushToken', 'changePassword', 'registerForPushNotifications']);
    expect(mockSignOut).not.toHaveBeenCalled();
    expect(mockReplace).not.toHaveBeenCalled();
    expect(mockBack).not.toHaveBeenCalled();
  });

  // From the review of #697: with no registration to give back, a failed change (e.g. a mistyped
  // current password) must not register: that can show the OS permission dialog again.
  it('registers nothing after a failed change when no push token was registered', async () => {
    mockHasPushRegistration.mockReturnValue(false);
    failChange();
    renderWithProviders(<ChangePasswordScreen />);

    submit();

    await waitFor(() => expect(mockChangePassword).toHaveBeenCalledTimes(1));
    await act(async () => undefined);
    expect(mockCalls).toEqual(['unregisterPushToken', 'changePassword']);
    expect(mockRegisterForPushNotifications).not.toHaveBeenCalled();
    expect(mockSignOut).not.toHaveBeenCalled();
  });
});
