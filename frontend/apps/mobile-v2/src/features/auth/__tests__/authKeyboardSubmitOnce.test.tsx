import { act, fireEvent, screen } from '@testing-library/react-native';
import { tr } from '@/i18n/translations';
import { renderWithProviders } from '@/test/renderWithProviders';
import ForgotPasswordScreen from '../../../../app/(auth)/forgot-password';
import LoginScreen from '../../../../app/(auth)/login';

const mockReplace = jest.fn();
const mockLogin = jest.fn();
const mockForgotPassword = jest.fn();

jest.mock('expo-router', () => ({
  Link: ({ children }: { children: unknown }) => children,
  useLocalSearchParams: () => ({}),
  useRouter: () => ({ replace: mockReplace, push: jest.fn(), back: jest.fn(), canGoBack: () => false }),
}));

jest.mock('@/services/api', () => ({
  authApi: {
    login: (...args: unknown[]) => mockLogin(...args),
    forgotPassword: (...args: unknown[]) => mockForgotPassword(...args),
    getRegistrationMode: jest.fn(async () => ({ mode: 'OPEN' })),
    resendVerification: jest.fn(async () => undefined),
  },
}));

jest.mock('@/services/auth', () => ({
  adoptSession: jest.fn(async () => undefined),
  SessionPersistenceFailure: class SessionPersistenceFailure extends Error {},
}));
jest.mock('@/services/productAnalytics', () => ({ trackProductEvent: jest.fn() }));
jest.mock('@/features/auth/pendingProfile', () => ({ applyPendingProfile: jest.fn(async () => undefined) }));

function never<T>(): Promise<T> {
  return new Promise<T>(() => undefined);
}

/**
 * The keyboard's submit key is not disabled like the button: while a request is pending, a second
 * press must not send a second one (a second login would make a second session).
 */
describe('keyboard submit while a request is pending', () => {
  beforeEach(() => {
    jest.clearAllMocks();
  });

  it('sends one sign-in for two presses of the keyboard submit key', async () => {
    mockLogin.mockReturnValue(never());
    renderWithProviders(<LoginScreen />);
    fireEvent.changeText(screen.getByLabelText(tr['auth.email']), 'driver@parkio.test');
    const password = screen.getByLabelText(tr['auth.password']);
    fireEvent.changeText(password, 'test-password-value');

    await act(async () => {
      fireEvent(password, 'submitEditing');
      fireEvent(password, 'submitEditing');
    });
    await act(async () => {
      fireEvent(password, 'submitEditing');
    });

    expect(mockLogin).toHaveBeenCalledTimes(1);
  });

  it('sends one reset request for two presses of the keyboard submit key', async () => {
    mockForgotPassword.mockReturnValue(never());
    renderWithProviders(<ForgotPasswordScreen />);
    const email = screen.getByLabelText(tr['auth.email']);
    fireEvent.changeText(email, 'driver@parkio.test');

    await act(async () => {
      fireEvent(email, 'submitEditing');
      fireEvent(email, 'submitEditing');
    });
    await act(async () => {
      fireEvent(email, 'submitEditing');
    });

    expect(mockForgotPassword).toHaveBeenCalledTimes(1);
  });
});
