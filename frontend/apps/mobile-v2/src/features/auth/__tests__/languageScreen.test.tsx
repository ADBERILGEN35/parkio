import { fireEvent, screen, waitFor } from '@testing-library/react-native';
import { readJson, removeJson } from '@/services/jsonStore';
import { useAuthStore } from '@/state/authStore';
import { renderWithProviders } from '@/test/renderWithProviders';
import LanguageScreen from '../../../../app/(onboarding)/language';

jest.mock('expo-router', () => ({ useRouter: () => ({ push: jest.fn() }) }));

/** MC-09 */
it('keeps the language of the first screen for the account that signs in next', async () => {
  await removeJson('locale-unsent');
  useAuthStore.setState({ status: 'anonymous', user: null });
  renderWithProviders(<LanguageScreen />);
  fireEvent.press(screen.getByRole('button', { name: 'English' }));
  await waitFor(async () =>
    expect(await readJson('locale-unsent')).toEqual({ locale: 'en', userId: null }),
  );
  await removeJson('locale-unsent');
  await removeJson('locale');
});
