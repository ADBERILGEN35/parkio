import { act, fireEvent, screen } from '@testing-library/react-native';
import { AppState, type AppStateStatus } from 'react-native';
import { AccountNotVerifiedError } from '@parkio/api-client';
import { tr } from '@/i18n/translations';
import { renderWithProviders } from '@/test/renderWithProviders';
import { forgetVerificationResends } from '@/features/auth/verificationResend';
import CheckEmailScreen from '../../../../app/(auth)/check-email';
import LoginScreen from '../../../../app/(auth)/login';

const mockReplace = jest.fn();
const mockPush = jest.fn();
const mockParams = jest.fn((): Record<string, string> => ({}));
const mockResend = jest.fn();
const mockLogin = jest.fn();
const mockToast = jest.fn();

jest.mock('expo-router', () => ({
  Link: ({ children }: { children: unknown }) => children,
  useLocalSearchParams: () => mockParams(),
  useRouter: () => ({ replace: mockReplace, push: mockPush, back: jest.fn(), canGoBack: () => false }),
}));

jest.mock('@/services/api', () => ({
  authApi: {
    login: (...args: unknown[]) => mockLogin(...args),
    resendVerification: (...args: unknown[]) => mockResend(...args),
    getRegistrationMode: jest.fn(async () => ({ mode: 'OPEN' })),
  },
}));

jest.mock('@/services/auth', () => ({
  adoptSession: jest.fn(async () => undefined),
  SessionPersistenceFailure: class SessionPersistenceFailure extends Error {},
}));
jest.mock('@/services/productAnalytics', () => ({ trackProductEvent: jest.fn() }));
jest.mock('@/providers/ToastProvider', () => ({ useToast: () => ({ show: mockToast }) }));

const EMAIL = 'driver@parkio.test';

function resendButton() {
  return screen.getByRole('button', { name: /^Tekrar gönder/ });
}

async function advanceSeconds(seconds: number) {
  for (let i = 0; i < seconds; i += 1) {
    await act(async () => {
      jest.advanceTimersByTime(1000);
    });
  }
}

/**
 * auth-service sends at most one verification link per address every five minutes and answers a
 * request inside that window with the same success. The app must not offer a resend the server
 * would drop, and must not claim that a link was sent.
 */
describe('verification resend cooldown', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    jest.useFakeTimers();
    forgetVerificationResends();
    mockParams.mockReturnValue({ email: EMAIL });
    mockResend.mockResolvedValue(undefined);
  });

  afterEach(() => {
    jest.useRealTimers();
  });

  it('waits the server cooldown after a resend, not one minute', async () => {
    renderWithProviders(<CheckEmailScreen />);
    await advanceSeconds(60);
    expect(resendButton()).toBeEnabled();

    await act(async () => {
      fireEvent.press(resendButton());
    });
    expect(mockResend).toHaveBeenCalledTimes(1);

    await advanceSeconds(61);
    expect(resendButton()).toBeDisabled();
    fireEvent.press(resendButton());
    expect(mockResend).toHaveBeenCalledTimes(1);

    await advanceSeconds(240);
    expect(resendButton()).toBeEnabled();
  });

  it('says what is true whether or not the server sent a new link', async () => {
    renderWithProviders(<CheckEmailScreen />);
    await advanceSeconds(60);
    await act(async () => {
      fireEvent.press(resendButton());
    });

    expect(mockToast).toHaveBeenCalledWith(tr['auth.checkEmail.resent'], 'success');
    expect(mockToast).not.toHaveBeenCalledWith('Doğrulama e-postası gönderildi.', expect.anything());
  });

  it('keeps the cooldown when the check-email screen opens again', async () => {
    const first = renderWithProviders(<CheckEmailScreen />);
    await advanceSeconds(60);
    await act(async () => {
      fireEvent.press(resendButton());
    });
    first.unmount();

    renderWithProviders(<CheckEmailScreen />);
    await advanceSeconds(90);
    expect(resendButton()).toBeDisabled();
  });

  // MC-07: Android stops timers in the background, where the person reads the mail.
  it('goes by the clock when the app comes back from the mail app', async () => {
    let onChange: (state: AppStateStatus) => void = () => undefined;
    const listen = jest.spyOn(AppState, 'addEventListener').mockImplementation((_type, listener) => {
      onChange = listener as typeof onChange;
      return { remove: jest.fn() } as never;
    });
    renderWithProviders(<CheckEmailScreen />);
    await advanceSeconds(60);
    await act(async () => {
      fireEvent.press(resendButton());
    });
    expect(resendButton()).toBeDisabled();

    jest.setSystemTime(Date.now() + 5 * 60_000);
    act(() => onChange('active'));
    expect(resendButton()).toBeEnabled();
    listen.mockRestore();
  });

  /** Sign-in refused because the address is not verified yet; returns the resend button. */
  async function signInUnverified() {
    mockLogin.mockRejectedValue(
      new AccountNotVerifiedError({
        code: 'ACCOUNT_NOT_VERIFIED',
        message: 'not verified',
        traceId: 'trace-1',
        timestamp: '2026-12-09T00:00:00Z',
      }),
    );
    const view = renderWithProviders(<LoginScreen />);
    fireEvent.changeText(screen.getByLabelText(tr['auth.email']), EMAIL);
    fireEvent.changeText(screen.getByLabelText(tr['auth.password']), 'test-password-value');
    await act(async () => {
      fireEvent.press(screen.getByRole('button', { name: tr['auth.login.cta'] }));
    });
    return { view, cta: screen.getByRole('button', { name: tr['auth.login.notVerifiedCta'] }) };
  }

  // MB-27
  it('takes two presses on sign-in as one, and opens one page', async () => {
    let answer: () => void = () => undefined;
    mockResend.mockReturnValue(new Promise<void>((resolve) => (answer = resolve)));
    const { cta } = await signInUnverified();

    fireEvent.press(cta);
    fireEvent.press(cta);
    expect(cta).toBeBusy();
    await act(async () => answer());

    expect(mockResend).toHaveBeenCalledTimes(1);
    expect(mockPush).toHaveBeenCalledTimes(1);
    expect(cta).not.toBeBusy();
  });

  it('opens nothing once the person has left the sign-in page', async () => {
    let answer: () => void = () => undefined;
    mockResend.mockReturnValue(new Promise<void>((resolve) => (answer = resolve)));
    const { view, cta } = await signInUnverified();
    fireEvent.press(cta);
    view.unmount();

    await act(async () => answer());

    expect(mockPush).not.toHaveBeenCalled();
  });

  it('sends no second request from sign-in inside the cooldown', async () => {
    const { cta } = await signInUnverified();
    await act(async () => {
      fireEvent.press(cta);
    });
    await act(async () => {
      fireEvent.press(cta);
    });

    expect(mockResend).toHaveBeenCalledTimes(1);
    expect(mockPush).toHaveBeenCalledTimes(2);
  });
});
