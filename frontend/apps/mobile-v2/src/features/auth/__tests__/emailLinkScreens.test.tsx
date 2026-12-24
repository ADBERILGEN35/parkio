import { fireEvent, screen } from '@testing-library/react-native';
import { ParkioApiError } from '@parkio/api-client';
import { en, tr } from '@/i18n/translations';
import { renderWithProviders } from '@/test/renderWithProviders';
import { listenOnIos } from '@/test/screenReader';
import CheckEmailScreen from '../../../../app/(auth)/check-email';
import ForgotPasswordScreen from '../../../../app/(auth)/forgot-password';
import ResetPasswordScreen from '../../../../app/(auth)/reset-password';
import VerifyEmailScreen from '../../../../app/(auth)/verify-email';

const mockReplace = jest.fn();
const mockPush = jest.fn();
const mockParams = jest.fn((): Record<string, string> => ({}));
const mockVerifyEmail = jest.fn();
const mockForgotPassword = jest.fn();

jest.mock('expo-router', () => ({
  useLocalSearchParams: () => mockParams(),
  useRouter: () => ({ replace: mockReplace, push: mockPush, back: jest.fn(), canGoBack: () => false }),
}));

jest.mock('@/services/api', () => ({
  authApi: {
    verifyEmail: (...args: unknown[]) => mockVerifyEmail(...args),
    resendVerification: jest.fn(async () => undefined),
    forgotPassword: (...args: unknown[]) => mockForgotPassword(...args),
    resetPassword: jest.fn(async () => undefined),
  },
}));

/** What the removed code entry showed: "Doğrulama kodu", "Sıfırlama kodu", "...kodunu yapıştır". */
const CODE_FIELD_TEXT = /doğrulama kodu|sıfırlama kodu/i;
const CODE_PLACEHOLDER = /kod/i;

function pressEveryButton() {
  for (const button of screen.getAllByRole('button')) {
    fireEvent.press(button);
  }
}

/**
 * #688 (AUTH-15): verification and reset emails carry web links only, and mobile has no app links,
 * so no email contains a code to type. Each screen explains the email link and sign-in instead.
 */
describe('email link screens', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    mockParams.mockReturnValue({});
  });

  /**
   * Which email a registration sends depends on the address: a verification link, a link to choose a
   * password, or a note to someone who already has an account. The screen cannot know which.
   */
  it.each([
    ['tr', tr],
    ['en', en],
  ])('check email says nothing about a link or an account (%s)', (_locale, texts) => {
    const shown = `${texts['auth.checkEmail.body']} ${texts['auth.checkEmail.openLink']}`;
    expect(shown).not.toMatch(/bağlantı|doğrula|hesa[bp]|şifre/i);
    expect(shown).not.toMatch(/\blink\b|verif|account|password/i);
    expect(shown).not.toContain('{');
    // A resend reaches only an address that still waits for verification. One sentence: a toast shows
    // three lines for a few seconds, and more text would be cut on a small screen.
    expect(texts['auth.checkEmail.resent']).toMatch(
      /^(Bu adres hâlâ doğrulanmayı bekliyorsa|If this address still needs verification),? [^.]+\.$/,
    );
  });

  it('check email leads to sign-in, not to a code screen', () => {
    mockParams.mockReturnValue({ email: 'driver@parkio.test' });
    renderWithProviders(<CheckEmailScreen />);

    expect(screen.getByText(tr['auth.checkEmail.body'])).toBeOnTheScreen();
    expect(screen.getByText(tr['auth.checkEmail.openLink'])).toBeOnTheScreen();
    // On its own line, so a typing mistake shows next to "Wrong address?".
    expect(screen.getByText('driver@parkio.test')).toBeOnTheScreen();
    expect(screen.queryByText(CODE_FIELD_TEXT)).toBeNull();

    pressEveryButton();
    expect(mockPush).not.toHaveBeenCalledWith(
      expect.objectContaining({ pathname: '/(auth)/verify-email' }),
    );
    expect(mockReplace).toHaveBeenCalledWith('/(auth)/login');
  });

  /** The server sends a reset email only when the account can reset, and does not say which it was. */
  it.each([
    ['tr', tr, /^Bu adresle bir hesap varsa /],
    ['en', en, /^If this address has an account, /],
  ])('forgot password does not claim that a link was sent (%s)', (_locale, texts, condition) => {
    expect(texts['auth.forgot.sentTitle']).not.toMatch(/gönderildi|\bsent\b/i);
    expect(texts['auth.forgot.sentBody']).toMatch(condition);
  });

  it('forgot password, once sent, leads to sign-in and offers no code screen', async () => {
    mockForgotPassword.mockResolvedValue(undefined);
    renderWithProviders(<ForgotPasswordScreen />);
    fireEvent.changeText(screen.getByLabelText(tr['auth.email']), 'driver@parkio.test');
    fireEvent.press(screen.getByRole('button', { name: tr['auth.forgot.cta'] }));

    expect(await screen.findByText(tr['auth.forgot.sentBody'])).toBeOnTheScreen();
    expect(screen.getByText(tr['auth.forgot.sentTitle'])).toBeOnTheScreen();
    expect(screen.queryByText(CODE_FIELD_TEXT)).toBeNull();

    pressEveryButton();
    expect(mockPush).not.toHaveBeenCalledWith('/(auth)/reset-password');
    expect(mockReplace).toHaveBeenCalledWith('/(auth)/login');
  });

  it('verify email without a link explains the email link instead of asking for a code', () => {
    renderWithProviders(<VerifyEmailScreen />);

    expect(screen.getByText(tr['auth.verify.openLinkBody'])).toBeOnTheScreen();
    expect(screen.queryByText(CODE_FIELD_TEXT)).toBeNull();
    expect(screen.queryByPlaceholderText(CODE_PLACEHOLDER)).toBeNull();
    expect(mockVerifyEmail).not.toHaveBeenCalled();

    fireEvent.press(screen.getByRole('button', { name: tr['onboarding.welcome.signIn'] }));
    expect(mockReplace).toHaveBeenCalledWith('/(auth)/login');
  });

  // AY-16: the page becomes another one in its place, and nothing said that the address is confirmed.
  it('verify email says it when the address is confirmed', async () => {
    const said = listenOnIos();
    mockParams.mockReturnValue({ token: 'link-token' });
    mockVerifyEmail.mockResolvedValue(undefined);
    renderWithProviders(<VerifyEmailScreen />);
    expect(said()).toEqual([]);

    expect(await screen.findByText(tr['auth.verify.successBody'])).toBeOnTheScreen();
    expect(said()).toEqual([tr['auth.verify.successTitle']]);
    jest.restoreAllMocks();
  });

  it('verify email from a spent link offers sign-in and a new link, but no code field', async () => {
    mockParams.mockReturnValue({ token: 'spent-token', email: 'driver@parkio.test' });
    mockVerifyEmail.mockRejectedValue(
      new ParkioApiError(400, {
        code: 'INVALID_VERIFICATION_TOKEN',
        message: 'Email verification token is invalid or expired.',
        traceId: 'trc_spent',
        timestamp: new Date().toISOString(),
      }),
    );
    renderWithProviders(<VerifyEmailScreen />);

    expect(await screen.findByText(tr['apiError.INVALID_VERIFICATION_TOKEN'])).toBeOnTheScreen();
    expect(screen.queryByText(CODE_FIELD_TEXT)).toBeNull();
    expect(screen.queryByPlaceholderText(CODE_PLACEHOLDER)).toBeNull();
    expect(screen.getByRole('button', { name: tr['auth.login.notVerifiedCta'] })).toBeOnTheScreen();
  });

  it('reset password without a link explains the email link and shows no form', () => {
    renderWithProviders(<ResetPasswordScreen />);

    expect(screen.getByText(tr['auth.reset.openLinkBody'])).toBeOnTheScreen();
    expect(screen.queryByText(CODE_FIELD_TEXT)).toBeNull();
    expect(screen.queryByPlaceholderText(CODE_PLACEHOLDER)).toBeNull();
    expect(screen.queryByLabelText(tr['auth.reset.newPassword'])).toBeNull();

    fireEvent.press(screen.getByRole('button', { name: tr['onboarding.welcome.signIn'] }));
    expect(mockReplace).toHaveBeenCalledWith('/(auth)/login');
  });

  it('reset password from a link asks for the new password only', () => {
    mockParams.mockReturnValue({ token: 'synthetic-reset-token' });
    renderWithProviders(<ResetPasswordScreen />);

    expect(screen.getByLabelText(tr['auth.reset.newPassword'])).toBeOnTheScreen();
    expect(screen.queryByText(CODE_FIELD_TEXT)).toBeNull();
    expect(screen.queryByPlaceholderText(CODE_PLACEHOLDER)).toBeNull();
  });
});
