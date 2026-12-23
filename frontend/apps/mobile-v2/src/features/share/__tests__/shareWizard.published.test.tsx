import { AccessibilityInfo } from 'react-native';
import { act, screen } from '@testing-library/react-native';
import { ToastProvider } from '@/providers/ToastProvider';
import { tr } from '@/i18n/translations';
import { renderWithProviders } from '@/test/renderWithProviders';
import { useShareDraftStore } from '../state/shareDraftStore';
import ShareWizardScreen from '../../../../app/(main)/share';

jest.mock('expo-router', () => ({
  useRouter: () => ({ back: jest.fn(), push: jest.fn(), replace: jest.fn(), dismissAll: jest.fn() }),
  useLocalSearchParams: () => ({}),
}));
jest.mock('@/services/api', () => ({ parkingApi: {} }));
jest.mock('@/features/share/pickMedia', () => ({ takeLostGalleryPick: async () => null }));
jest.mock('@/features/share/prepareImage', () => ({
  deleteAppOwnedDraftPhoto: jest.fn(),
  deleteDraftPhoto: jest.fn(),
  draftPhotoExists: () => true,
}));
jest.mock('@/features/share/useShareWizardBack', () => ({ useShareWizardBack: () => ({}) }));
jest.mock('@/features/share/useDraftUpload', () => ({ useDraftUpload: () => ({}) }));
jest.mock('@/features/share/steps/PhotoStep', () => ({ PhotoStep: () => null }));
jest.mock('@/features/share/steps/LocationStep', () => ({ LocationStep: () => null }));
jest.mock('@/features/share/steps/DetailsStep', () => ({ DetailsStep: () => null }));
jest.mock('@/features/share/steps/ReviewStep', () => ({ ReviewStep: () => null }));
jest.mock('@/features/share/steps/SuccessStep', () => ({ SuccessStep: () => null }));

/** Publishing empties the draft, which then stands on step 1 until the success screen comes. */
it('says no step when the draft was published and emptied', async () => {
  const say = jest.spyOn(AccessibilityInfo, 'announceForAccessibility').mockImplementation(() => undefined);
  const draft = useShareDraftStore.getState();
  draft.reset();
  draft.setPhoto({ uri: 'file://draft.jpg', width: 10, height: 10 });
  draft.setStep('details');
  renderWithProviders(
    <ToastProvider>
      <ShareWizardScreen />
    </ToastProvider>,
  );
  await act(async () => useShareDraftStore.getState().setStep('review'));
  expect(say.mock.calls).toEqual([[`4 / 4, ${tr['share.step.review']}`]]);
  await act(async () => useShareDraftStore.getState().reset());
  expect(screen.getByText('1 / 4')).toBeOnTheScreen();
  expect(say).toHaveBeenCalledTimes(1);
});
