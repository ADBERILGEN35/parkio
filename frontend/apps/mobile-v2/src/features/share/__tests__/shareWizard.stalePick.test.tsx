import { act, fireEvent } from '@testing-library/react-native';
import { ToastProvider } from '@/providers/ToastProvider';
import { renderWithProviders } from '@/test/renderWithProviders';

const mockPickImage = jest.fn();
const mockPrepareImage = jest.fn();
const mockDeleteDraftPhoto = jest.fn();

jest.mock('expo-router', () => ({
  useRouter: () => ({ back: jest.fn(), push: jest.fn(), replace: jest.fn(), dismissAll: jest.fn() }),
  useLocalSearchParams: () => ({ source: 'gallery' }),
}));

jest.mock('@/features/share/pickMedia', () => ({
  openAppSettings: jest.fn(),
  pickImageFromGallery: () => mockPickImage(),
  takeLostGalleryPick: async () => null,
}));

jest.mock('@/features/share/prepareImage', () => ({
  prepareImage: (...args: unknown[]) => mockPrepareImage(...args),
  deleteAppOwnedDraftPhoto: (uri: string) => mockDeleteDraftPhoto(uri),
  deleteDraftPhoto: jest.fn(),
  draftPhotoExists: () => true,
}));

jest.mock('@/features/share/useShareWizardBack', () => ({
  useShareWizardBack: () => ({
    cancelConfirmVisible: false,
    cancelling: false,
    handleShareBack: jest.fn(),
    dismissCancelConfirm: jest.fn(),
    confirmCancelShare: jest.fn(),
    markExitAllowed: jest.fn(),
  }),
}));

jest.mock('@/features/share/useCreateSpot', () => ({
  useCreateSpot: () => ({ publish: jest.fn(), phase: 'idle' }),
}));

jest.mock('@/features/share/useDraftUpload', () => ({
  useDraftUpload: () => ({ cancel: jest.fn(), retry: jest.fn() }),
}));

jest.mock('@/features/share/steps/PhotoStep', () => {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const { Pressable, Text } = require('react-native');
  return {
    PhotoStep: ({ onPickGallery }: { onPickGallery: () => void }) => (
      <Pressable onPress={onPickGallery}>
        <Text>pick-again</Text>
      </Pressable>
    ),
  };
});

jest.mock('@/features/share/steps/LocationStep', () => ({ LocationStep: () => null }));
jest.mock('@/features/share/steps/DetailsStep', () => ({ DetailsStep: () => null }));
jest.mock('@/features/share/steps/ReviewStep', () => ({ ReviewStep: () => null }));
jest.mock('@/features/share/steps/SuccessStep', () => ({ SuccessStep: () => null }));

import { tr } from '@/i18n/translations';
import { resetMediaSelectionGuard } from '../mediaSelectionGuard';
import { PhotoTooSmallError } from '../photoTooSmall';
import { useShareDraftStore } from '../state/shareDraftStore';
import ShareWizardScreen from '../../../../app/(main)/share';

const prepared = (name: string) => ({ uri: `/doc/parkio-store/${name}.jpg`, width: 100, height: 80 });

describe('share wizard: a gallery pick overtaken by a newer one', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    resetMediaSelectionGuard();
    useShareDraftStore.getState().reset();
    mockPickImage.mockResolvedValue({ status: 'picked', asset: { uri: 'file://picked.jpg' } });
  });

  it('deletes the draft copy of the older pick when it finishes last', async () => {
    let finishFirst: (value: ReturnType<typeof prepared>) => void = () => {};
    mockPrepareImage
      .mockImplementationOnce(() => new Promise((resolve) => (finishFirst = resolve)))
      .mockImplementationOnce(async () => prepared('draft-photo-2-0'));

    const view = renderWithProviders(<ShareWizardScreen />);
    await act(async () => {});
    expect(mockPrepareImage).toHaveBeenCalledTimes(1);

    fireEvent.press(view.getByText('pick-again'));
    await act(async () => {});
    expect(useShareDraftStore.getState().photo?.uri).toBe('/doc/parkio-store/draft-photo-2-0.jpg');

    await act(async () => finishFirst(prepared('draft-photo-1-0')));

    expect(useShareDraftStore.getState().photo?.uri).toBe('/doc/parkio-store/draft-photo-2-0.jpg');
    expect(mockDeleteDraftPhoto).toHaveBeenCalledWith('/doc/parkio-store/draft-photo-1-0.jpg');
    expect(mockDeleteDraftPhoto).not.toHaveBeenCalledWith('/doc/parkio-store/draft-photo-2-0.jpg');
  });

  it('says why a too small photo cannot be used and keeps the photo there was', async () => {
    mockPrepareImage
      .mockImplementationOnce(async () => prepared('draft-photo-1-0'))
      .mockImplementationOnce(async () => {
        throw new PhotoTooSmallError(400, 300);
      });
    const view = renderWithProviders(
      <ToastProvider>
        <ShareWizardScreen />
      </ToastProvider>,
    );
    await act(async () => {});
    fireEvent.press(view.getByText('pick-again'));
    await act(async () => {});

    expect(view.getByText(tr['apiError.IMAGE_TOO_SMALL'])).toBeTruthy();
    expect(view.queryByText(tr['common.error.generic'])).toBeNull();
    expect(useShareDraftStore.getState().photo?.uri).toBe('/doc/parkio-store/draft-photo-1-0.jpg');
  });
});
