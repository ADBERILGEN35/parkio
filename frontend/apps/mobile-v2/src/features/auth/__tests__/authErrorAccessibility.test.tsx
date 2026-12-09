import { createRef } from 'react';
import { TextInput } from 'react-native';
import { act, fireEvent, render, screen, within } from '@testing-library/react-native';
import { ConflictError, ValidationError } from '@parkio/api-client';
import { tr } from '@/i18n/translations';
import { renderWithProviders } from '@/test/renderWithProviders';
import ForgotPasswordScreen from '../../../../app/(auth)/forgot-password';
import LoginScreen from '../../../../app/(auth)/login';
import RegisterScreen from '../../../../app/(auth)/register';
import ResetPasswordScreen from '../../../../app/(auth)/reset-password';

const mockRegister = jest.fn();
const mockLogin = jest.fn();
const mockParams = jest.fn((): Record<string, string> => ({}));

jest.mock('expo-router', () => ({
  Link: ({ children }: { children: unknown }) => children,
  useLocalSearchParams: () => mockParams(),
  useRouter: () => ({ replace: jest.fn(), push: jest.fn(), back: jest.fn(), canGoBack: () => false }),
}));
jest.mock('@/services/api', () => ({
  authApi: {
    register: (...args: unknown[]) => mockRegister(...args),
    login: (...args: unknown[]) => mockLogin(...args),
    forgotPassword: jest.fn(async () => undefined),
    resetPassword: jest.fn(async () => undefined),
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

const NAME = tr['profile.account.displayName'];
const EMAIL = tr['auth.email'];
const PASSWORD = tr['auth.password'];
const STRONG = 'Synthetic-pass-42';

/** Spies on `focus()` of every text input; returns the labels of the inputs focused, in order. */
function spyOnFocus(): () => string[] {
  const probe = createRef<TextInput>();
  const probeRender = render(<TextInput ref={probe} />);
  const spy = jest.spyOn(Object.getPrototypeOf(probe.current) as { focus: () => void }, 'focus');
  probeRender.unmount();
  return () =>
    spy.mock.contexts.map(
      (instance) => (instance as { props: { accessibilityLabel?: string } }).props.accessibilityLabel ?? '',
    );
}

function errorRegion(text: string) {
  let node = screen.getByText(text).parent;
  while (node && node.props.accessibilityRole !== 'alert') node = node.parent;
  return node;
}

function apiBody(code: string) {
  return { code, message: 'English server text', traceId: 'trace-1', timestamp: '2026-12-09T00:00:00Z' };
}

/** A screen-reader user hears the error and lands on the field it is about. */
describe('auth form errors for assistive technology', () => {
  let focusedLabels: () => string[];

  beforeEach(() => {
    jest.clearAllMocks();
    focusedLabels = spyOnFocus();
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  it('announces a field error, ties it to its input and focuses the first invalid field', async () => {
    renderWithProviders(<RegisterScreen />);
    fireEvent.changeText(await screen.findByLabelText(NAME), 'Mob Reg');
    await act(async () => {
      fireEvent.press(screen.getByRole('button', { name: tr['auth.register.cta'] }));
    });

    let field = screen.getByLabelText(EMAIL).parent;
    while (field && !within(field).queryByText(EMAIL)) field = field.parent;
    const region = within(field!).UNSAFE_getByProps({ accessibilityRole: 'alert' });
    expect(region.props.accessibilityLiveRegion).toBe('polite');
    expect(within(region).getByText(tr['common.requiredField'])).toBeOnTheScreen();
    expect(screen.getByLabelText(EMAIL).props.accessibilityHint).toBe(tr['common.requiredField']);
    expect(screen.getByLabelText(NAME).props.accessibilityHint).toBeUndefined();
    expect(focusedLabels()).toEqual([EMAIL]);
  });

  it('focuses the field a server error is about', async () => {
    mockRegister.mockRejectedValue(new ConflictError(apiBody('EMAIL_ALREADY_EXISTS')));
    renderWithProviders(<RegisterScreen />);
    fireEvent.changeText(await screen.findByLabelText(NAME), 'Mob Reg');
    fireEvent.changeText(screen.getByLabelText(EMAIL), 'seed@parkio.test');
    fireEvent.changeText(screen.getByLabelText(PASSWORD), STRONG);
    fireEvent.press(screen.getByRole('checkbox'));
    await act(async () => {
      fireEvent.press(screen.getByRole('button', { name: tr['auth.register.cta'] }));
    });

    expect(focusedLabels()).toEqual([EMAIL]);
  });

  it('announces an error that fits no field', async () => {
    mockRegister.mockRejectedValue(new ValidationError(400, apiBody('MALFORMED_REQUEST')));
    renderWithProviders(<RegisterScreen />);
    fireEvent.changeText(await screen.findByLabelText(NAME), 'Mob Reg');
    fireEvent.changeText(screen.getByLabelText(EMAIL), 'driver@parkio.test');
    fireEvent.changeText(screen.getByLabelText(PASSWORD), STRONG);
    fireEvent.press(screen.getByRole('checkbox'));
    await act(async () => {
      fireEvent.press(screen.getByRole('button', { name: tr['auth.register.cta'] }));
    });

    expect(errorRegion(tr['apiError.MALFORMED_REQUEST'])?.props.accessibilityLiveRegion).toBe('polite');
  });

  it('focuses the password field, which carries the sign-in error', async () => {
    mockLogin.mockRejectedValue(new ValidationError(400, apiBody('INVALID_CREDENTIALS')));
    renderWithProviders(<LoginScreen />);
    fireEvent.changeText(screen.getByLabelText(EMAIL), 'driver@parkio.test');
    fireEvent.changeText(screen.getByLabelText(PASSWORD), 'test-password-value');
    await act(async () => {
      fireEvent.press(screen.getByRole('button', { name: tr['auth.login.cta'] }));
    });

    expect(screen.getByLabelText(PASSWORD).props.accessibilityHint).toBe(tr['apiError.INVALID_CREDENTIALS']);
    expect(focusedLabels()).toEqual([PASSWORD]);
  });

  it('focuses the e-mail field of the reset request', async () => {
    renderWithProviders(<ForgotPasswordScreen />);
    fireEvent.changeText(screen.getByLabelText(EMAIL), 'not-an-email');
    await act(async () => {
      fireEvent.press(screen.getByRole('button', { name: tr['auth.forgot.cta'] }));
    });

    expect(focusedLabels()).toEqual([EMAIL]);
  });

  it('focuses the new password when it breaks the rules', async () => {
    mockParams.mockReturnValue({ token: 'link-token' });
    renderWithProviders(<ResetPasswordScreen />);
    fireEvent.changeText(screen.getByLabelText(tr['auth.reset.newPassword']), 'short');
    await act(async () => {
      fireEvent.press(screen.getByRole('button', { name: tr['auth.reset.cta'] }));
    });

    expect(focusedLabels()).toEqual([tr['auth.reset.newPassword']]);
  });
});
