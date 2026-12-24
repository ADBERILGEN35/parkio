import { fireEvent, screen, waitFor } from '@testing-library/react-native';
import { en } from '@/i18n/translations';
import { renderWithProviders } from '@/test/renderWithProviders';
import AboutScreen from '../../../../app/(main)/profile/about';

const mockOpenURL = jest.fn();
const mockToastShow = jest.fn();

jest.mock('expo-linking', () => ({
  openURL: (...args: unknown[]) => mockOpenURL(...args),
}));

jest.mock('expo-router', () => ({
  useRouter: () => ({ replace: jest.fn(), push: jest.fn(), back: jest.fn(), canGoBack: () => false }),
}));

jest.mock('@/providers/ToastProvider', () => ({
  useToast: () => ({ show: (...args: unknown[]) => mockToastShow(...args) }),
}));

/** PG-10: only a suspended person was told an address to write to. */
describe('help and contact on About', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    mockOpenURL.mockResolvedValue(true);
  });

  it('opens a mail to the support address, which the row also shows', async () => {
    renderWithProviders(<AboutScreen />);
    expect(screen.getByText('Yardım ve iletişim')).toBeTruthy();
    expect(screen.getByText('info@parkio.dev')).toBeTruthy();

    fireEvent.press(screen.getByRole('link', { name: 'Yardım ve iletişim, info@parkio.dev' }));

    await waitFor(() => expect(mockOpenURL).toHaveBeenCalledWith('mailto:info@parkio.dev'));
    expect(mockToastShow).not.toHaveBeenCalled();
  });

  it('names the address when the phone has no mail app', async () => {
    mockOpenURL.mockRejectedValue(new Error('No app can open the URL.'));
    renderWithProviders(<AboutScreen />);

    fireEvent.press(screen.getByRole('link', { name: 'Yardım ve iletişim, info@parkio.dev' }));

    await waitFor(() =>
      expect(mockToastShow).toHaveBeenCalledWith(
        'E-posta uygulaması açılamadı. Bize info@parkio.dev adresinden yazabilirsiniz.',
        'error',
      ),
    );
  });

  it('has the same words in English', () => {
    expect(en['support.title']).toBe('Help and contact');
    expect(en['support.noMailApp']).toBe('No mail app could be opened. You can write to us at {email}.');
  });
});
