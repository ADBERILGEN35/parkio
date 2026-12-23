import { act } from '@testing-library/react-native';
import * as ImagePicker from 'expo-image-picker';
import { tr } from '@/i18n/translations';
import { renderWithProviders } from '@/test/renderWithProviders';

const mockParams: { source?: string } = {};
const mockPrepareImage = jest.fn();
const mockDeleteDraftPhoto = jest.fn();
const mockToast = jest.fn();
const mockStep: { pickAgain?: () => void } = {};

jest.mock('expo-router', () => ({
  useRouter: () => ({ back: jest.fn(), push: jest.fn(), replace: jest.fn(), dismissAll: jest.fn() }),
  useLocalSearchParams: () => mockParams,
}));
jest.mock('@/providers/ToastProvider', () => ({ useToast: () => ({ show: mockToast }) }));
jest.mock('expo-image-picker', () => ({
  launchImageLibraryAsync: jest.fn(),
  getPendingResultAsync: jest.fn(),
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

jest.mock('@/features/share/steps/PhotoStep', () => ({
  PhotoStep: ({ onPickGallery }: { onPickGallery: () => void }) => {
    mockStep.pickAgain = onPickGallery;
    return null;
  },
}));
jest.mock('@/features/share/steps/LocationStep', () => ({ LocationStep: () => null }));
jest.mock('@/features/share/steps/DetailsStep', () => ({ DetailsStep: () => null }));
jest.mock('@/features/share/steps/ReviewStep', () => ({ ReviewStep: () => null }));
jest.mock('@/features/share/steps/SuccessStep', () => ({ SuccessStep: () => null }));

import { resetMediaSelectionGuard } from '../mediaSelectionGuard';
import { useShareDraftStore } from '../state/shareDraftStore';
import ShareWizardScreen from '../../../../app/(main)/share';

const launch = ImagePicker.launchImageLibraryAsync as jest.Mock;
const pending = ImagePicker.getPendingResultAsync as jest.Mock;
const LOST = { canceled: false, assets: [{ uri: 'file://lost.jpg', width: 100, height: 80 }] };
const photo = () => useShareDraftStore.getState().photo?.uri;

async function open(source?: string) {
  mockParams.source = source;
  renderWithProviders(<ShareWizardScreen />);
  await act(async () => {
    for (let i = 0; i < 6; i += 1) await Promise.resolve();
  });
}

/** MM-19: Android may end the app while the gallery is open; it keeps the photo that was chosen. */
describe('share wizard after Android ended the app under the gallery', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    resetMediaSelectionGuard();
    useShareDraftStore.getState().reset();
    pending.mockResolvedValue(LOST);
    launch.mockResolvedValue({ canceled: true, assets: null });
    mockPrepareImage.mockImplementation(async (asset: { uri: string }) => ({ ...asset, uri: `${asset.uri}#copy` }));
  });

  it.each([['gallery'], [undefined]])('shows the chosen photo (source %s)', async (source) => {
    await open(source);
    expect(photo()).toBe('file://lost.jpg#copy');
    expect(launch).not.toHaveBeenCalled();
  });

  it('puts it in the place of the photo that was being replaced', async () => {
    useShareDraftStore.getState().setPhoto({ uri: 'file://old.jpg', width: 1, height: 1 });
    await open();
    expect(photo()).toBe('file://lost.jpg#copy');
  });

  it('does not touch a draft that is past its photo', async () => {
    useShareDraftStore.getState().setPhoto({ uri: 'file://old.jpg', width: 1, height: 1 });
    useShareDraftStore.getState().setStep('details');
    await open();
    expect(photo()).toBe('file://old.jpg');
  });

  it.each([
    ['nothing waits', null],
    ['the pick was cancelled', { canceled: true, assets: null }],
    ['the pick had failed', { code: 'ERR', message: 'x' }],
  ])('opens the gallery as usual when %s', async (_what, answer) => {
    pending.mockResolvedValue(answer);
    await open('gallery');
    expect(launch).toHaveBeenCalledTimes(1);
    expect(photo()).toBeUndefined();
  });

  it.each([
    ['only a restart helps', 'Attempting to launch an unregistered ActivityResultLauncher', 'share.gallery.needsRestart'],
    ['another try may help', 'boom', 'common.error.generic'],
  ] as const)('says what to do when the gallery fails and %s', async (_what, message, key) => {
    pending.mockResolvedValue(null);
    launch.mockRejectedValue(new Error(message));
    await open('gallery');
    expect(mockToast.mock.calls).toEqual([[tr[key], 'error']]);
  });

  it('keeps the photo when the button was tapped while the gallery was opening', async () => {
    let answer: (value: typeof LOST) => void = () => {};
    pending.mockResolvedValue(null);
    launch
      .mockReturnValueOnce(new Promise((resolve) => (answer = resolve)))
      .mockResolvedValue({ canceled: true, assets: null });
    await open('gallery');
    await act(async () => mockStep.pickAgain?.());
    await act(async () => answer(LOST));
    expect(photo()).toBe('file://lost.jpg#copy');
  });

  it('does not put an old pick in the way of the camera, nor keep it for later', async () => {
    await open('camera');
    expect(pending).toHaveBeenCalledTimes(1);
    expect(photo()).toBeUndefined();
  });
});
