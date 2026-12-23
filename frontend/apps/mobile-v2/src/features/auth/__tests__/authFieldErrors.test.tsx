import { act, fireEvent, screen, within } from '@testing-library/react-native';
import { ConflictError, ValidationError } from '@parkio/api-client';
import { tr } from '@/i18n/translations';
import { renderWithProviders } from '@/test/renderWithProviders';
import ForgotPasswordScreen from '../../../../app/(auth)/forgot-password';
import RegisterScreen from '../../../../app/(auth)/register';
import ResetPasswordScreen from '../../../../app/(auth)/reset-password';

const mockRegister = jest.fn();
const mockForgotPassword = jest.fn();
const mockResetPassword = jest.fn();
const mockParams = jest.fn((): Record<string, string> => ({}));

jest.mock('expo-router', () => ({
  Link: ({ children }: { children: unknown }) => children,
  useLocalSearchParams: () => mockParams(),
  useRouter: () => ({ replace: jest.fn(), push: jest.fn(), back: jest.fn(), canGoBack: () => false }),
}));

jest.mock('@/services/api', () => ({
  authApi: {
    register: (...args: unknown[]) => mockRegister(...args),
    forgotPassword: (...args: unknown[]) => mockForgotPassword(...args),
    resetPassword: (...args: unknown[]) => mockResetPassword(...args),
    getRegistrationMode: jest.fn(async () => ({ mode: 'OPEN' })),
  },
}));
jest.mock('@/services/productAnalytics', () => ({ trackProductEvent: jest.fn() }));

const NAME = tr['profile.account.displayName'];
const EMAIL = tr['auth.email'];
const PASSWORD = tr['auth.password'];
const STRONG = 'Synthetic-pass-42';

/** The field's own box: its label, input and the message under it. */
function field(label: string) {
  let node = screen.getByLabelText(label).parent;
  while (node && !within(node).queryByText(label)) node = node.parent;
  if (!node) throw new Error(`no field ${label}`);
  return within(node);
}

function fill(values: { name?: string; email?: string; password?: string }) {
  if (values.name !== undefined) fireEvent.changeText(screen.getByLabelText(NAME), values.name);
  if (values.email !== undefined) fireEvent.changeText(screen.getByLabelText(EMAIL), values.email);
  if (values.password !== undefined) {
    fireEvent.changeText(screen.getByLabelText(PASSWORD), values.password);
  }
}

async function submitRegistration() {
  fireEvent.press(screen.getByRole('checkbox'));
  await act(async () => {
    fireEvent.press(screen.getByRole('button', { name: tr['auth.register.cta'] }));
  });
}

function apiBody(code: string, fieldErrors?: { field: string; message: string }[]) {
  return {
    code,
    message: 'English server text',
    traceId: 'trace-1',
    timestamp: '2026-12-09T00:00:00Z',
    ...(fieldErrors ? { fieldErrors } : {}),
  };
}

describe('registration field errors', () => {
  beforeEach(() => {
    jest.clearAllMocks();
  });

  async function renderRegister() {
    renderWithProviders(<RegisterScreen />);
    await screen.findByLabelText(NAME);
  }

  it('marks an invalid e-mail on the e-mail field, not as a generic error under the password', async () => {
    await renderRegister();
    fill({ name: 'Mob Reg', email: 'notanemail', password: STRONG });
    await submitRegistration();

    expect(field(EMAIL).getByText(tr['auth.invalidEmail'])).toBeOnTheScreen();
    expect(screen.queryByText(tr['common.error.generic'])).toBeNull();
    expect(mockRegister).not.toHaveBeenCalled();
  });

  it('states the name length rule for a name that is filled but too short or too long', async () => {
    await renderRegister();
    fill({ name: 'M', email: 'driver@parkio.test', password: STRONG });
    await submitRegistration();
    expect(field(NAME).getByText(tr['auth.register.nameLength'])).toBeOnTheScreen();
    expect(screen.queryByText(tr['common.requiredField'])).toBeNull();

    fill({ name: 'x'.repeat(56) });
    await act(async () => {
      fireEvent.press(screen.getByRole('button', { name: tr['auth.register.cta'] }));
    });
    expect(field(NAME).getByText(tr['auth.register.nameLength'])).toBeOnTheScreen();
  });

  // C22: user-service's rule on the name as typed, so a control character is never trimmed away.
  it.each([
    ['a tab inside it', 'Mob\tReg'],
    ['a newline at its end', 'Mob Reg\n'],
  ])('refuses a name with %s, with the field message, and registers nothing', async (_case, name) => {
    await renderRegister();
    fill({ name, email: 'driver@parkio.test', password: STRONG });
    await submitRegistration();

    expect(field(NAME).getByText('Görünen ad: bu değeri kontrol edin.')).toBeOnTheScreen();
    expect(screen.queryByText(tr['auth.register.nameLength'])).toBeNull();
    expect(mockRegister).not.toHaveBeenCalled();
  });

  // D-D5: the profile starts with this name, on whichever device the account first signs in.
  it('sends the typed name with the registration, as the server stores it', async () => {
    mockRegister.mockResolvedValue({ user: { id: 'user-a' } });
    await renderRegister();
    fill({ name: '  Mob Reg ', email: 'driver@parkio.test', password: STRONG });
    await submitRegistration();
    expect(mockRegister).toHaveBeenCalledWith({
      email: 'driver@parkio.test',
      password: STRONG,
      displayName: 'Mob Reg',
      locale: 'tr',
    });
  });

  // The server keeps the no-break spaces that JavaScript's trim() removes.
  it('asks for a name only when nothing is left of it on the server', async () => {
    await renderRegister();
    fill({ name: '\u00a0', email: 'driver@parkio.test', password: STRONG });
    await submitRegistration();
    expect(field(NAME).getByText(tr['auth.register.nameLength'])).toBeOnTheScreen();
    expect(screen.queryByText(tr['common.requiredField'])).toBeNull();

    fill({ name: '\u3000 ' });
    await act(async () => {
      fireEvent.press(screen.getByRole('button', { name: tr['auth.register.cta'] }));
    });
    expect(field(NAME).getByText(tr['common.requiredField'])).toBeOnTheScreen();
    expect(mockRegister).not.toHaveBeenCalled();
  });

  it('marks every empty field at once', async () => {
    await renderRegister();
    await act(async () => {
      fireEvent.press(screen.getByRole('button', { name: tr['auth.register.cta'] }));
    });

    expect(field(NAME).getByText(tr['common.requiredField'])).toBeOnTheScreen();
    expect(field(EMAIL).getByText(tr['common.requiredField'])).toBeOnTheScreen();
    expect(field(PASSWORD).getByText(tr['common.requiredField'])).toBeOnTheScreen();
  });

  it('puts the server answer for a taken address on the e-mail field', async () => {
    mockRegister.mockRejectedValue(new ConflictError(apiBody('EMAIL_ALREADY_EXISTS')));
    await renderRegister();
    fill({ name: 'Mob Reg', email: 'seed@parkio.test', password: STRONG });
    await submitRegistration();

    expect(field(EMAIL).getByText(tr['apiError.EMAIL_ALREADY_EXISTS'])).toBeOnTheScreen();
    expect(field(PASSWORD).queryByText(tr['apiError.EMAIL_ALREADY_EXISTS'])).toBeNull();
  });

  it('follows the field path of a server validation error', async () => {
    mockRegister.mockRejectedValue(
      new ValidationError(400, apiBody('VALIDATION_FAILED', [{ field: 'email', message: 'must be a well-formed email address' }])),
    );
    await renderRegister();
    fill({ name: 'Mob Reg', email: 'driver@parkio.test', password: STRONG });
    await submitRegistration();

    expect(field(EMAIL).getByText(tr['auth.invalidEmail'])).toBeOnTheScreen();
  });

  it('shows a server error that fits no field above the button', async () => {
    mockRegister.mockRejectedValue(new ValidationError(400, apiBody('MALFORMED_REQUEST')));
    await renderRegister();
    fill({ name: 'Mob Reg', email: 'driver@parkio.test', password: STRONG });
    await submitRegistration();

    expect(screen.getByText(tr['apiError.MALFORMED_REQUEST'])).toBeOnTheScreen();
    for (const label of [NAME, EMAIL, PASSWORD]) {
      expect(field(label).queryByText(tr['apiError.MALFORMED_REQUEST'])).toBeNull();
    }
  });

  it('drops a field message once the user edits that field', async () => {
    mockRegister.mockRejectedValue(new ConflictError(apiBody('EMAIL_ALREADY_EXISTS')));
    await renderRegister();
    fill({ name: 'Mob Reg', email: 'seed@parkio.test', password: STRONG });
    await submitRegistration();

    fill({ email: 'other@parkio.test' });
    expect(screen.queryByText(tr['apiError.EMAIL_ALREADY_EXISTS'])).toBeNull();
  });
});

describe('password reset field errors', () => {
  beforeEach(() => {
    jest.clearAllMocks();
  });

  it('says that a filled address is not valid instead of "required"', async () => {
    renderWithProviders(<ForgotPasswordScreen />);
    fireEvent.changeText(screen.getByLabelText(EMAIL), 'not-an-email');
    await act(async () => {
      fireEvent.press(screen.getByRole('button', { name: tr['auth.forgot.cta'] }));
    });

    expect(field(EMAIL).getByText(tr['auth.invalidEmail'])).toBeOnTheScreen();
    expect(mockForgotPassword).not.toHaveBeenCalled();
  });

  it('puts a weak new password on the new-password field with the rule, not a generic error', async () => {
    mockParams.mockReturnValue({ token: 'link-token' });
    renderWithProviders(<ResetPasswordScreen />);
    fireEvent.changeText(screen.getByLabelText(tr['auth.reset.newPassword']), 'short');
    fireEvent.changeText(screen.getByLabelText(tr['auth.reset.confirmPassword']), 'short');
    await act(async () => {
      fireEvent.press(screen.getByRole('button', { name: tr['auth.reset.cta'] }));
    });

    expect(field(tr['auth.reset.newPassword']).getByText(tr['auth.passwordRulesUnmet'])).toBeOnTheScreen();
    expect(screen.queryByText(tr['common.error.generic'])).toBeNull();
    expect(mockResetPassword).not.toHaveBeenCalled();
  });
});
