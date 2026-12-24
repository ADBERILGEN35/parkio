import { AccessibilityInfo } from 'react-native';
import { act, fireEvent, screen } from '@testing-library/react-native';
import type { Spot } from '@parkio/types';
import { ToastProvider } from '@/providers/ToastProvider';
import { renderWithProviders } from '@/test/renderWithProviders';
import { listenOnIos } from '@/test/screenReader';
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
jest.mock('@/features/share/useShareWizardBack', () => ({ useShareWizardBack: () => ({}) }));
jest.mock('@/features/share/useDraftUpload', () => ({ useDraftUpload: () => ({}) }));
jest.mock('@/features/share/steps/ReviewStep', () => ({ ReviewStep: () => null }));
const mockPublished = { id: '00000000-0000-4000-8000-0000000007a2', status: 'ACTIVE' } as Spot;
jest.mock('@/features/share/useCreateSpot', () => ({
  useCreateSpot: () => ({ publish: async () => mockPublished, phase: 'idle' }),
}));

async function share() {
  const draft = useShareDraftStore.getState();
  draft.reset();
  draft.setPhoto({ uri: 'file://draft.jpg', width: 10, height: 10 });
  draft.setMediaId('00000000-0000-4000-8000-0000000007a1');
  draft.setStep('review');
  renderWithProviders(
    <ToastProvider>
      <ShareWizardScreen />
    </ToastProvider>,
  );

  await act(async () => fireEvent.press(screen.getByRole('button', { name: 'Paylaş' })));
}

/** MB-19: with a large text the two buttons stood below the window, and nothing led out of the page. */
it('lets the page after sharing scroll, down to its last button', async () => {
  await share();
  const page = screen.getByTestId('share-success-scroll');
  expect(page).toContainElement(screen.getByText('Yerlerime git'));
  expect(page).toContainElement(screen.getByText('Haritaya dön'));
});

/** AY-16: the page took the place of the last step, and a screen reader stayed on a button that was gone. */
it('leads a screen reader to the title of the page after sharing, which it reads there', async () => {
  const said = listenOnIos();
  const move = jest.spyOn(AccessibilityInfo, 'sendAccessibilityEvent');
  move.mockClear();
  await share();

  const title = screen.getByRole('header', { name: 'Yerinizi paylaştınız!' });
  expect(title.props.accessible).toBe(true);
  expect(move.mock.calls).toEqual([[expect.anything(), 'focus']]);
  // Announced besides, it would be heard twice.
  expect(said()).toEqual([]);
});
