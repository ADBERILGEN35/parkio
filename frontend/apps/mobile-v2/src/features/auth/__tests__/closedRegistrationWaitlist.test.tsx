import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { ReactNode } from 'react';
import { fireEvent, screen, waitFor } from '@testing-library/react-native';
import type { RegistrationMode } from '@parkio/types';
import { en } from '@/i18n/translations';
import { renderWithProviders } from '@/test/renderWithProviders';
import RegisterScreen from '../../../../app/(auth)/register';

const mockOpenURL = jest.fn();
const mockToastShow = jest.fn();
let mockMode: RegistrationMode = 'CLOSED';

jest.mock('expo-linking', () => ({
  openURL: (...args: unknown[]) => mockOpenURL(...args),
}));

jest.mock('expo-router', () => ({
  Link: ({ children }: { children: ReactNode }) => children,
  useRouter: () => ({ replace: jest.fn(), push: jest.fn(), back: jest.fn(), canGoBack: () => false }),
}));

jest.mock('@/services/api', () => ({
  authApi: { getRegistrationMode: jest.fn(async () => ({ mode: mockMode })), register: jest.fn() },
}));

jest.mock('@/providers/ToastProvider', () => ({
  useToast: () => ({ show: (...args: unknown[]) => mockToastShow(...args) }),
}));

jest.mock('@/services/productAnalytics', () => ({ trackProductEvent: jest.fn() }));

const WAITLIST_URL = 'https://parkio.dev/#waitlist';

/** PG-4: "new accounts will open soon", without the list that says when. */
describe('registration that is not open', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    mockOpenURL.mockResolvedValue(true);
  });

  it.each([
    ['CLOSED', 'Kayıt şu anda kapalı'],
    ['INVITE', 'Kayıt yalnızca davetle'],
  ] as const)('leads to the waiting list while it is %s', async (mode, title) => {
    mockMode = mode;
    renderWithProviders(<RegisterScreen />);
    await screen.findByText(title);

    fireEvent.press(screen.getByRole('button', { name: 'Bekleme listesine katıl' }));

    await waitFor(() => expect(mockOpenURL).toHaveBeenCalledWith(WAITLIST_URL));
    expect(mockToastShow).not.toHaveBeenCalled();
  });

  it('says so when no browser opens', async () => {
    mockMode = 'CLOSED';
    mockOpenURL.mockRejectedValue(new Error('No app can open the URL.'));
    renderWithProviders(<RegisterScreen />);

    fireEvent.press(await screen.findByRole('button', { name: 'Bekleme listesine katıl' }));

    await waitFor(() =>
      expect(mockToastShow).toHaveBeenCalledWith(
        'Bağlantı açılamadı. Lütfen daha sonra yeniden deneyin.',
        'error',
      ),
    );
  });

  it('is not offered while registration is open', async () => {
    mockMode = 'OPEN';
    renderWithProviders(<RegisterScreen />);
    expect(await screen.findByLabelText('E-posta')).toBeTruthy();
    expect(screen.queryByText('Bekleme listesine katıl')).toBeNull();
  });

  it('uses the words and the address of the landing page', () => {
    const landing = join(__dirname, '../../../../../../../web/marketing');
    expect(readFileSync(join(landing, 'index.html'), 'utf8')).toContain('id="waitlist"');
    const texts = readFileSync(join(landing, 'i18n.js'), 'utf8');
    expect(texts).toContain("'cta.waitlist': 'Bekleme listesine katıl'");
    expect(texts).toContain(`'cta.waitlist': '${en['auth.register.joinWaitlist']}'`);
  });
});
