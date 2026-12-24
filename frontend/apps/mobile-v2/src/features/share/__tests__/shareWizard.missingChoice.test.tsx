import { act, fireEvent, screen } from '@testing-library/react-native';
import { ToastProvider } from '@/providers/ToastProvider';
import { renderWithProviders } from '@/test/renderWithProviders';
import { useShareDraftStore } from '../state/shareDraftStore';
import ShareWizardScreen from '../../../../app/(main)/share';

jest.mock('expo-router', () => ({
  useRouter: () => ({ back: jest.fn(), push: jest.fn(), replace: jest.fn(), dismissAll: jest.fn() }),
  useLocalSearchParams: () => ({}),
}));
jest.mock('@/services/api', () => ({ parkingApi: {} }));
jest.mock('@/features/map/MapSurface', () => ({ MapSurface: () => null }));
jest.mock('@/features/share/pickMedia', () => ({ takeLostGalleryPick: async () => null }));
jest.mock('@/features/share/prepareImage', () => ({
  deleteAppOwnedDraftPhoto: jest.fn(),
  deleteDraftPhoto: jest.fn(),
  draftPhotoExists: () => true,
}));
jest.mock('@/features/share/useShareWizardBack', () => ({
  useShareWizardBack: () => ({ cancelConfirmVisible: false }),
}));
jest.mock('@/features/share/useDraftUpload', () => ({ useDraftUpload: () => ({}) }));
jest.mock('@/features/share/useCreateSpot', () => ({
  useCreateSpot: () => ({ publish: jest.fn(), phase: 'idle' }),
}));

const BOTH = 'Önce araç uyumunu ve yasal durumu seçin.';
const VEHICLE = 'Önce araç uyumunu seçin.';
const LEGAL = 'Önce yasal durumu seçin.';

/** MB-27: the button stayed grey, and nothing said which of the two choices it waits for. */
describe('the details step says what is still missing', () => {
  const next = () => screen.getByRole('button', { name: 'Devam et' });

  beforeEach(() => {
    const draft = useShareDraftStore.getState();
    draft.reset();
    draft.setPhoto({ uri: 'file://draft.jpg', width: 10, height: 10 });
    draft.setStep('details');
    renderWithProviders(
      <ToastProvider>
        <ShareWizardScreen />
      </ToastProvider>,
    );
  });

  it('names both choices, then the one that is left, and goes quiet once the button works', () => {
    expect(next()).toBeDisabled();
    expect(screen.getByText(BOTH)).toHaveProp('accessibilityLiveRegion', 'polite');

    fireEvent.press(screen.getByRole('button', { name: 'Sedan' }));
    expect(screen.queryByText(BOTH)).toBeNull();
    expect(screen.getByText(LEGAL)).toBeOnTheScreen();

    act(() => useShareDraftStore.getState().setLegalStatus('LEGAL'));
    expect(next()).toBeEnabled();
    expect(screen.queryByText(/^Önce /)).toBeNull();

    fireEvent.press(screen.getByRole('button', { name: 'Sedan' }));
    expect(next()).toBeDisabled();
    expect(screen.getByText(VEHICLE)).toBeOnTheScreen();
  });

  it('leaves a risky place to its own explanation', () => {
    act(() => useShareDraftStore.getState().setLegalStatus('ILLEGAL_OR_RISKY'));

    expect(next()).toBeDisabled();
    expect(screen.getByText('Riskli yerler paylaşılamaz')).toBeOnTheScreen();
    expect(screen.queryByText(/^Önce /)).toBeNull();
  });
});
