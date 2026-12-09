import { act, fireEvent, screen } from '@testing-library/react-native';
import { tr } from '@/i18n/translations';
import { renderWithProviders } from '@/test/renderWithProviders';
import { forgetAuthEmail, knownAuthEmail } from '@/features/auth/knownEmail';
import { clearPerUserState } from '@/features/auth/perUserState';
import {
  forgetVerificationResends,
  recordVerificationResend,
  verificationResendWaitSeconds,
} from '@/features/auth/verificationResend';
import { useAuthStore } from '@/state/authStore';
import ForgotPasswordScreen from '../../../../app/(auth)/forgot-password';
import LoginScreen from '../../../../app/(auth)/login';
import RegisterScreen from '../../../../app/(auth)/register';

const mockReplace = jest.fn();

jest.mock('expo-router', () => ({
  Link: ({ children }: { children: unknown }) => children,
  useLocalSearchParams: () => ({}),
  useRouter: () => ({ replace: mockReplace, push: jest.fn(), back: jest.fn(), canGoBack: () => false }),
}));

jest.mock('@/services/api', () => ({
  authApi: {
    register: jest.fn(async () => undefined),
    login: jest.fn(() => new Promise(() => undefined)),
    forgotPassword: jest.fn(async () => undefined),
    getRegistrationMode: jest.fn(async () => ({ mode: 'OPEN' })),
  },
}));
jest.mock('@/services/auth', () => ({
  adoptSession: jest.fn(async () => undefined),
  SessionPersistenceFailure: class SessionPersistenceFailure extends Error {},
}));
jest.mock('@/services/productAnalytics', () => ({ trackProductEvent: jest.fn() }));
jest.mock('@/features/auth/pendingProfile', () => ({
  applyPendingProfile: jest.fn(async () => undefined),
  stashPendingProfile: jest.fn(async () => undefined),
}));

const EMAIL = tr['auth.email'];

/** The sign-in and reset forms start with the address the app was just given. */
describe('known e-mail between auth screens', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    forgetAuthEmail();
    forgetVerificationResends();
  });

  it('opens sign-in with the address just registered', async () => {
    const register = renderWithProviders(<RegisterScreen />);
    fireEvent.changeText(await screen.findByLabelText(tr['profile.account.displayName']), 'Mob Reg');
    fireEvent.changeText(screen.getByLabelText(EMAIL), ' new.driver@parkio.test ');
    fireEvent.changeText(screen.getByLabelText(tr['auth.password']), 'Synthetic-pass-42');
    fireEvent.press(screen.getByRole('checkbox'));
    await act(async () => {
      fireEvent.press(screen.getByRole('button', { name: tr['auth.register.cta'] }));
    });
    expect(mockReplace).toHaveBeenCalled();
    register.unmount();

    renderWithProviders(<LoginScreen />);
    expect(screen.getByLabelText(EMAIL).props.value).toBe('new.driver@parkio.test');
  });

  async function submitSignIn(address: string) {
    fireEvent.changeText(screen.getByLabelText(EMAIL), address);
    fireEvent.changeText(screen.getByLabelText(tr['auth.password']), 'test-password-value');
    await act(async () => {
      fireEvent.press(screen.getByRole('button', { name: tr['auth.login.cta'] }));
    });
  }

  it('opens the reset form with the address submitted on sign-in', async () => {
    const login = renderWithProviders(<LoginScreen />);
    await submitSignIn('driver@parkio.test');
    login.unmount();

    renderWithProviders(<ForgotPasswordScreen />);
    expect(screen.getByLabelText(EMAIL).props.value).toBe('driver@parkio.test');
  });

  it('remembers nothing that was only typed, not submitted', () => {
    const login = renderWithProviders(<LoginScreen />);
    fireEvent.changeText(screen.getByLabelText(EMAIL), 'driver@par');
    login.unmount();

    renderWithProviders(<ForgotPasswordScreen />);
    expect(screen.getByLabelText(EMAIL).props.value).toBe('');
  });

  it('forgets the address when the user empties the field', async () => {
    const login = renderWithProviders(<LoginScreen />);
    await submitSignIn('driver@parkio.test');
    fireEvent.changeText(screen.getByLabelText(EMAIL), '');
    login.unmount();

    renderWithProviders(<ForgotPasswordScreen />);
    expect(screen.getByLabelText(EMAIL).props.value).toBe('');
  });

  it('forgets the address and its resend wait at sign-out', async () => {
    const login = renderWithProviders(<LoginScreen />);
    await submitSignIn('driver@parkio.test');
    login.unmount();
    recordVerificationResend('driver@parkio.test');

    await clearPerUserState();

    expect(knownAuthEmail()).toBe('');
    expect(verificationResendWaitSeconds('driver@parkio.test')).toBe(0);
  });

  it('keeps the address when the session only expired', async () => {
    const login = renderWithProviders(<LoginScreen />);
    await submitSignIn('driver@parkio.test');
    login.unmount();

    useAuthStore.getState().clearSession('expired');

    expect(knownAuthEmail()).toBe('driver@parkio.test');
  });
});
