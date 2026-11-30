import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { ReactNode } from 'react';
import { StyleSheet } from 'react-native';
import { fireEvent, screen, waitFor } from '@testing-library/react-native';
import { tr } from '@/i18n/translations';
import { renderWithProviders } from '@/test/renderWithProviders';
import AboutScreen from '../../../../app/(main)/profile/about';
import RegisterScreen from '../../../../app/(auth)/register';

const mockOpenURL = jest.fn();
const mockToastShow = jest.fn();

jest.mock('expo-linking', () => ({
  openURL: (...args: unknown[]) => mockOpenURL(...args),
}));

jest.mock('expo-router', () => ({
  Link: ({ children }: { children: ReactNode }) => children,
  useRouter: () => ({ replace: jest.fn(), push: jest.fn(), back: jest.fn(), canGoBack: () => false }),
}));

jest.mock('@/services/api', () => ({
  authApi: {
    getRegistrationMode: jest.fn(async () => ({ mode: 'OPEN' })),
    register: jest.fn(),
  },
}));

jest.mock('@/providers/ToastProvider', () => ({
  useToast: () => ({ show: (...args: unknown[]) => mockToastShow(...args) }),
}));

jest.mock('@/services/productAnalytics', () => ({ trackProductEvent: jest.fn() }));
jest.mock('@/features/auth/pendingProfile', () => ({ stashPendingProfile: jest.fn(async () => undefined) }));

// The canonical documents, as web links them at sign-up (RegisterPage) and the marketing site serves.
const TERMS_URL = 'https://parkio.dev/terms/';
const PRIVACY_URL = 'https://parkio.dev/privacy/';

/**
 * #671: mobile sign-up asks for consent to the terms of use and the privacy policy, so the
 * consent row must let the user read both, at the same URLs as web. About links them too.
 */
describe('legal document links', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    mockOpenURL.mockResolvedValue(true);
  });

  it('uses the URLs web links at sign-up', () => {
    const webRegisterPage = readFileSync(
      join(__dirname, '../../../../../web/src/pages/RegisterPage.tsx'),
      'utf8',
    );
    expect(webRegisterPage).toContain(`href="${TERMS_URL}"`);
    expect(webRegisterPage).toContain(`href="${PRIVACY_URL}"`);
  });

  it('links both documents from the consent row without toggling the consent', async () => {
    renderWithProviders(<RegisterScreen />);

    const terms = await screen.findByRole('link', { name: tr['legal.terms'] });
    fireEvent.press(terms);
    await waitFor(() => expect(mockOpenURL).toHaveBeenCalledWith(TERMS_URL));

    fireEvent.press(screen.getByRole('link', { name: tr['legal.privacy'] }));
    await waitFor(() => expect(mockOpenURL).toHaveBeenCalledWith(PRIVACY_URL));

    expect(mockOpenURL).toHaveBeenCalledTimes(2);
    expect(screen.getByRole('checkbox')).not.toBeChecked();
  });

  it('gives each consent-row link a 44pt touch target', async () => {
    renderWithProviders(<RegisterScreen />);

    for (const name of [tr['legal.terms'], tr['legal.privacy']]) {
      const link = await screen.findByRole('link', { name });
      const style = StyleSheet.flatten(link.props.style);
      expect(style.minHeight).toBeGreaterThanOrEqual(44);
      expect(style.minWidth).toBeGreaterThanOrEqual(44);
    }
  });

  it.each([
    ['the consent row', () => renderWithProviders(<RegisterScreen />)],
    ['About', () => renderWithProviders(<AboutScreen />)],
  ])('says so in a toast when %s cannot open a document', async (_place, render) => {
    mockOpenURL.mockRejectedValue(new Error('No app can open the URL.'));
    render();

    fireEvent.press(await screen.findByRole('link', { name: tr['legal.privacy'] }));

    await waitFor(() => expect(mockToastShow).toHaveBeenCalledWith(tr['legal.openFailed'], 'error'));
    expect(mockOpenURL).toHaveBeenCalledWith(PRIVACY_URL);
  });

  it('links both documents from About', async () => {
    renderWithProviders(<AboutScreen />);

    fireEvent.press(screen.getByRole('link', { name: tr['legal.terms'] }));
    await waitFor(() => expect(mockOpenURL).toHaveBeenCalledWith(TERMS_URL));

    fireEvent.press(screen.getByRole('link', { name: tr['legal.privacy'] }));
    await waitFor(() => expect(mockOpenURL).toHaveBeenCalledWith(PRIVACY_URL));
  });
});
