import { act, fireEvent, screen } from '@testing-library/react-native';
import { tr } from '@/i18n/translations';
import { renderWithProviders } from '@/test/renderWithProviders';
import { forgetAuthEmailForTests } from '@/features/auth/knownEmail';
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
    forgetAuthEmailForTests();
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

  it('opens the reset form with the address typed on sign-in', () => {
    const login = renderWithProviders(<LoginScreen />);
    fireEvent.changeText(screen.getByLabelText(EMAIL), 'driver@parkio.test');
    login.unmount();

    renderWithProviders(<ForgotPasswordScreen />);
    expect(screen.getByLabelText(EMAIL).props.value).toBe('driver@parkio.test');
  });
});
