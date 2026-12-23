import { act, fireEvent, screen } from '@testing-library/react-native';
import { AccountNotVerifiedError } from '@parkio/api-client';
import { tr } from '@/i18n/translations';
import { ToastProvider, useToast } from '@/providers/ToastProvider';
import { renderWithProviders } from '@/test/renderWithProviders';
import { Button } from '../Button';
import LoginScreen from '../../../../app/(auth)/login';
import VerifyEmailScreen from '../../../../app/(auth)/verify-email';

const mockParams = jest.fn((): Record<string, string> => ({}));
const mockLogin = jest.fn();

jest.mock('expo-router', () => ({
  Link: ({ children }: { children: unknown }) => children,
  useLocalSearchParams: () => mockParams(),
  useRouter: () => ({ replace: jest.fn(), push: jest.fn(), back: jest.fn(), canGoBack: () => false }),
}));
jest.mock('@/services/api', () => ({
  authApi: {
    login: (...args: unknown[]) => mockLogin(...args),
    getRegistrationMode: jest.fn(async () => ({ mode: 'OPEN' })),
  },
}));
jest.mock('@/services/auth', () => ({
  adoptSession: jest.fn(async () => undefined),
  SessionPersistenceFailure: class SessionPersistenceFailure extends Error {},
}));
jest.mock('@/services/productAnalytics', () => ({ trackProductEvent: jest.fn() }));

/** MC-16: these lost their last word on a 360 dp phone. */
describe('texts that need more than one line on a narrow phone', () => {
  const resendLines = () => screen.getByText(tr['auth.login.notVerifiedCta']).props.numberOfLines;

  it('the resend button on the sign-in screen can wrap', async () => {
    mockLogin.mockRejectedValue(
      new AccountNotVerifiedError({
        code: 'ACCOUNT_NOT_VERIFIED',
        message: 'not verified',
        traceId: 'trace-1',
        timestamp: '2026-12-23T00:00:00Z',
      }),
    );
    renderWithProviders(<LoginScreen />);
    fireEvent.changeText(screen.getByLabelText(tr['auth.email']), 'driver@parkio.test');
    fireEvent.changeText(screen.getByLabelText(tr['auth.password']), 'Synthetic-pass-42');
    await act(async () => {
      fireEvent.press(screen.getByRole('button', { name: tr['auth.login.cta'] }));
    });
    expect(resendLines()).toBeUndefined();
  });

  it('the resend button on the confirmation screen can wrap', () => {
    mockParams.mockReturnValue({ email: 'driver@parkio.test' });
    renderWithProviders(<VerifyEmailScreen />);
    expect(resendLines()).toBeUndefined();
  });

  it('a toast shows its whole message', () => {
    function Shower() {
      const toast = useToast();
      return <Button label="show" onPress={() => toast.show(tr['profile.signOutAllFailed'], 'error')} />;
    }
    renderWithProviders(
      <ToastProvider>
        <Shower />
      </ToastProvider>,
    );
    fireEvent.press(screen.getByRole('button', { name: 'show' }));
    expect(screen.getByText(tr['profile.signOutAllFailed']).props.numberOfLines).toBeUndefined();
  });
});
