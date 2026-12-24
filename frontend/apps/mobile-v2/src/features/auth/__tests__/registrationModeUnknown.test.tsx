import type { ReactNode } from 'react';
import { act, fireEvent, screen, waitFor } from '@testing-library/react-native';
import { onlineManager } from '@tanstack/react-query';
import { ServerError } from '@parkio/api-client';
import { tr } from '@/i18n/translations';
import { renderWithProviders } from '@/test/renderWithProviders';
import RegisterScreen from '../../../../app/(auth)/register';

// jest.mock calls are hoisted above the imports; the factories read these mocks only when called.
const mockGetRegistrationMode = jest.fn();
const mockReplace = jest.fn();

jest.mock('expo-router', () => ({
  Link: ({ children }: { children: ReactNode }) => children,
  useRouter: () => ({ replace: mockReplace, push: jest.fn(), back: jest.fn(), canGoBack: () => false }),
}));

jest.mock('@/services/api', () => ({
  authApi: {
    getRegistrationMode: (...args: unknown[]) => mockGetRegistrationMode(...args),
    register: jest.fn(),
  },
}));

jest.mock('@/providers/ToastProvider', () => ({ useToast: () => ({ show: jest.fn() }) }));
jest.mock('@/services/productAnalytics', () => ({ trackProductEvent: jest.fn() }));

const closed = () => screen.queryByText(tr['auth.register.closedTitle']);
const form = () => screen.queryByLabelText(tr['auth.email']);
const waitlist = () => screen.queryByRole('button', { name: tr['auth.register.joinWaitlist'] });

/** MB-12: "closed" is an answer of the server, never the state before it or without it. */
describe('the sign-up page while it is not known whether registration is open', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    act(() => onlineManager.setOnline(true));
  });

  afterEach(() => {
    act(() => onlineManager.setOnline(true));
  });

  it('waits with a sign: neither "closed" nor the form', async () => {
    mockGetRegistrationMode.mockReturnValue(new Promise(() => undefined));
    renderWithProviders(<RegisterScreen />);
    await act(async () => undefined);

    expect(closed()).toBeNull();
    expect(waitlist()).toBeNull();
    expect(form()).toBeNull();
    expect(screen.getByText('Kaydın açık olup olmadığı kontrol ediliyor…')).toBeOnTheScreen();
    // A request that never answers keeps nobody here.
    fireEvent.press(screen.getByRole('button', { name: tr['auth.register.loginLink'] }));
    expect(mockReplace).toHaveBeenCalledWith('/(auth)/login');
  });

  it('says that there is no connection, and shows the form when it is back', async () => {
    act(() => onlineManager.setOnline(false));
    mockGetRegistrationMode.mockResolvedValue({ mode: 'OPEN' });
    renderWithProviders(<RegisterScreen />);

    expect(await screen.findByText(tr['common.offline'])).toBeOnTheScreen();
    expect(closed()).toBeNull();

    act(() => onlineManager.setOnline(true));

    await waitFor(() => expect(form()).toBeOnTheScreen());
  });

  it('says that the answer could not be read, and asks again on request', async () => {
    mockGetRegistrationMode
      .mockRejectedValueOnce(
        new ServerError(503, {
          code: 'SERVICE_UNAVAILABLE',
          message: 'English server text',
          traceId: 'trace-1',
          timestamp: '2026-12-24T00:00:00Z',
        }),
      )
      .mockResolvedValue({ mode: 'OPEN' });
    renderWithProviders(<RegisterScreen />);

    expect(await screen.findByText('Kayıt durumu öğrenilemedi')).toBeOnTheScreen();
    expect(screen.getByText(tr['apiError.SERVICE_UNAVAILABLE'])).toBeOnTheScreen();
    expect(closed()).toBeNull();
    expect(waitlist()).toBeNull();

    fireEvent.press(screen.getByRole('button', { name: tr['common.retry'] }));

    await waitFor(() => expect(form()).toBeOnTheScreen());
  });

  it('says "closed" when the server says so, and links to the terms and the privacy policy', async () => {
    mockGetRegistrationMode.mockResolvedValue({ mode: 'CLOSED' });
    renderWithProviders(<RegisterScreen />);

    await waitFor(() => expect(closed()).toBeOnTheScreen());
    expect(screen.getByRole('link', { name: tr['legal.terms'] })).toBeOnTheScreen();
    expect(screen.getByRole('link', { name: tr['legal.privacy'] })).toBeOnTheScreen();
  });
});
