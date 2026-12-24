import { act, fireEvent, renderHook, screen } from '@testing-library/react-native';
import { ConflictError, ParkioApiError, RateLimitError, ServerError, ValidationError } from '@parkio/api-client';
import type { Translator } from '@/i18n/LocaleProvider';
import { en, tr } from '@/i18n/translations';
import { renderWithProviders } from '@/test/renderWithProviders';
import { listenOnIos } from '@/test/screenReader';
import { draftPhotoExists } from '../prepareImage';
import { useShareDraftStore } from '../state/shareDraftStore';
import { PhotoStep } from '../steps/PhotoStep';
import { useDraftUpload } from '../useDraftUpload';
import { publishErrorMessage } from '../publishErrorMessage';
import * as upload from '../uploadDraftPhoto';

jest.mock('@/features/share/prepareImage', () => ({
  deleteAppOwnedDraftPhoto: jest.fn(),
  deleteDraftPhoto: jest.fn(),
  draftPhotoExists: jest.fn(() => true),
}));
jest.mock('@/features/share/uploadDraftPhoto', () => ({
  ...jest.requireActual('@/features/share/uploadDraftPhoto'),
  uploadDraftPhoto: jest.fn(),
}));
jest.mock('@/hooks/useOnlineStatus', () => ({ useOnlineStatus: () => true }));

const uploadDraftPhoto = upload.uploadDraftPhoto as jest.Mock;
const envelope = (code: string) => ({
  code,
  message: 'refused',
  traceId: 'trace-test',
  timestamp: '2026-12-09T10:00:00Z',
});

async function flush() {
  await act(async () => {
    for (let i = 0; i < 6; i += 1) await Promise.resolve();
  });
}

function renderPhotoStep() {
  const handlers = {
    onRetake: jest.fn(),
    onPickGallery: jest.fn(),
    onCancelUpload: jest.fn(),
    onRetryUpload: jest.fn(),
  };
  renderWithProviders(<PhotoStep {...handlers} />);
  return handlers;
}

describe('a photo the server refuses', () => {
  beforeEach(() => {
    uploadDraftPhoto.mockReset();
    useShareDraftStore.getState().reset();
    useShareDraftStore.getState().setPhoto({ uri: 'file://draft/photo.jpg', width: 100, height: 100 });
  });

  it.each(['DUPLICATE_MEDIA', 'MEDIA_ALREADY_USED'])(
    'says the photo was used before and offers another photo instead of a retry (%s)',
    async (code) => {
      uploadDraftPhoto.mockRejectedValue(new ConflictError(envelope(code)));
      renderHook(() => useDraftUpload());
      await flush();
      expect(useShareDraftStore.getState().uploadPhase).toBe('duplicate');

      const handlers = renderPhotoStep();
      expect(
        screen.getByText('Bu fotoğraf daha önce kullanıldı. Yeni bir fotoğraf çekin veya başka bir fotoğraf seçin.'),
      ).toBeTruthy();
      expect(screen.queryByText('Tekrar dene')).toBeNull();
      fireEvent.press(screen.getByText('Başka fotoğraf seç'));
      expect(handlers.onPickGallery).toHaveBeenCalledTimes(1);
    },
  );

  it('shows the reason for another refusal and offers another photo', async () => {
    uploadDraftPhoto.mockRejectedValue(new ValidationError(400, envelope('UNSUPPORTED_MEDIA_TYPE')));
    renderHook(() => useDraftUpload());
    await flush();
    renderPhotoStep();
    expect(screen.getByText('Bu dosya türü desteklenmiyor. Lütfen bir fotoğraf seçin.')).toBeTruthy();
    expect(screen.getByText('Başka fotoğraf seç')).toBeTruthy();
    expect(screen.queryByText('Tekrar dene')).toBeNull();
  });

  it('keeps the retry for a server failure', async () => {
    uploadDraftPhoto.mockRejectedValue(new ServerError(500, envelope('INTERNAL_ERROR')));
    renderHook(() => useDraftUpload());
    await flush();
    renderPhotoStep();
    expect(screen.getByText('Yükleme başarısız')).toBeTruthy();
    expect(screen.getByText('Tekrar dene')).toBeTruthy();
  });

  it.each([
    ['a too large file', new ParkioApiError(413, envelope('FILE_TOO_LARGE')), 'FILE_TOO_LARGE'],
    ['an empty file at the server', new ValidationError(400, envelope('EMPTY_FILE')), 'EMPTY_FILE'],
    ['a photo below the server minimum', new ValidationError(422, envelope('IMAGE_TOO_SMALL')), 'IMAGE_TOO_SMALL'],
    [
      'a progressive photo the server cannot decode within its limits',
      new ValidationError(422, envelope('PROGRESSIVE_IMAGE_TOO_LARGE')),
      'PROGRESSIVE_IMAGE_TOO_LARGE',
    ],
  ])('asks for another photo after %s', async (_case, error, code) => {
    uploadDraftPhoto.mockRejectedValue(error);
    renderHook(() => useDraftUpload());
    await flush();
    expect(useShareDraftStore.getState().uploadErrorCode).toBe(code);
    renderPhotoStep();
    expect(screen.getByText('Başka fotoğraf seç')).toBeTruthy();
  });

  it('says why a progressive photo is refused in its own sentence', async () => {
    uploadDraftPhoto.mockRejectedValue(new ValidationError(422, envelope('PROGRESSIVE_IMAGE_TOO_LARGE')));
    renderHook(() => useDraftUpload());
    await flush();
    renderPhotoStep();
    expect(screen.getByText(tr['share.upload.progressiveTooLarge'])).toBeTruthy();
  });

  it('keeps the retry when the prepared file was empty on the phone (it may not have been written yet)', async () => {
    uploadDraftPhoto.mockRejectedValue(new upload.EmptyDraftPhotoError());
    renderHook(() => useDraftUpload());
    await flush();
    expect(useShareDraftStore.getState().uploadPhase).toBe('failed');
    expect(useShareDraftStore.getState().uploadErrorCode).toBeNull();
    renderPhotoStep();
    expect(screen.getByText('Tekrar dene')).toBeTruthy();
  });

  it('says when the daily upload limit frees a place, from Retry-After', async () => {
    const cause = { response: { headers: { 'retry-after': String(5 * 3600 - 30) } } };
    uploadDraftPhoto.mockRejectedValue(new RateLimitError(envelope('MEDIA_QUOTA_EXCEEDED'), { cause }));
    renderHook(() => useDraftUpload());
    await flush();
    expect(useShareDraftStore.getState().uploadErrorCode).toBe('MEDIA_QUOTA_EXCEEDED');
    renderPhotoStep();
    expect(screen.getByText(tr['share.upload.quotaExceededHours'].replace('{hours}', '5'))).toBeTruthy();
    expect(screen.queryByText(tr['share.upload.chooseAnother'])).toBeNull();
  });

  it('says the daily limit in minutes when the place frees soon, and without a time when none is sent', async () => {
    const cause = { response: { headers: { 'retry-after': '600' } } };
    uploadDraftPhoto.mockRejectedValue(new RateLimitError(envelope('MEDIA_QUOTA_EXCEEDED'), { cause }));
    renderHook(() => useDraftUpload());
    await flush();
    const first = renderWithProviders(
      <PhotoStep onRetake={jest.fn()} onPickGallery={jest.fn()} onCancelUpload={jest.fn()} onRetryUpload={jest.fn()} />,
    );
    expect(screen.getByText(tr['share.upload.quotaExceededMinutes'].replace('{minutes}', '10'))).toBeTruthy();
    // The precise sentence wins over the catalogue's "within 24 hours": one wait on the screen.
    expect(screen.queryByText(tr['apiError.MEDIA_QUOTA_EXCEEDED'])).not.toBeOnTheScreen();
    expect(screen.queryByText(tr['share.upload.quotaExceeded'])).not.toBeOnTheScreen();
    first.unmount();

    useShareDraftStore.getState().setUpload('idle', 0);
    uploadDraftPhoto.mockRejectedValue(new RateLimitError(envelope('MEDIA_QUOTA_EXCEEDED')));
    renderHook(() => useDraftUpload());
    await flush();
    renderPhotoStep();
    expect(screen.getByText(tr['share.upload.quotaExceeded'])).toBeTruthy();
  });

  it('gives the daily limit in minutes up to two hours and without a time for an implausible wait', async () => {
    const cause = { response: { headers: { 'retry-after': String(61 * 60) } } };
    uploadDraftPhoto.mockRejectedValue(new RateLimitError(envelope('MEDIA_QUOTA_EXCEEDED'), { cause }));
    renderHook(() => useDraftUpload());
    await flush();
    const first = renderWithProviders(
      <PhotoStep onRetake={jest.fn()} onPickGallery={jest.fn()} onCancelUpload={jest.fn()} onRetryUpload={jest.fn()} />,
    );
    expect(screen.getByText(tr['share.upload.quotaExceededMinutes'].replace('{minutes}', '61'))).toBeTruthy();
    first.unmount();

    useShareDraftStore.getState().setUpload('idle', 0);
    const huge = { response: { headers: { 'retry-after': String(30 * 24 * 3600) } } };
    uploadDraftPhoto.mockRejectedValue(new RateLimitError(envelope('MEDIA_QUOTA_EXCEEDED'), { cause: huge }));
    renderHook(() => useDraftUpload());
    await flush();
    renderPhotoStep();
    expect(screen.getByText(tr['share.upload.quotaExceeded'])).toBeTruthy();
  });

  // A photo is counted per hour as well as per day; that limit read "upload failed", and every "try again" missed.
  it('says when to go on after too many uploads in a short time, and keeps the photo', async () => {
    const cause = { response: { headers: { 'retry-after': String(9 * 60 + 5) } } };
    uploadDraftPhoto.mockRejectedValue(new RateLimitError(envelope('RATE_LIMITED'), { cause }));
    renderHook(() => useDraftUpload());
    await flush();
    const handlers = renderPhotoStep();
    expect(
      screen.getByText(
        'Kısa sürede çok fazla yükleme denediniz. Yaklaşık 10 dakika sonra yeniden yükleyebilirsiniz.',
      ),
    ).toBeTruthy();
    expect(en['share.upload.tooManyMinutes']).toBe(
      'Too many upload attempts in a short time. You can upload again in about {minutes} minutes.',
    );
    // Another picture would be refused too.
    expect(screen.queryByText('Başka fotoğraf seç')).toBeNull();
    fireEvent.press(screen.getByText('Tekrar dene'));
    expect(handlers.onRetryUpload).toHaveBeenCalledTimes(1);
    expect(useShareDraftStore.getState().photo?.uri).toBe('file://draft/photo.jpg');
  });

  it('asks to wait a little when no time is sent', async () => {
    uploadDraftPhoto.mockRejectedValue(new RateLimitError(envelope('RATE_LIMITED')));
    renderHook(() => useDraftUpload());
    await flush();
    renderPhotoStep();
    expect(screen.getByText(tr['apiError.RATE_LIMITED'])).toBeTruthy();
    expect(screen.getByText('Tekrar dene')).toBeTruthy();
  });

  it('keeps the minutes that it has named, and does not say new ones as they pass', async () => {
    jest.useFakeTimers({ now: Date.parse('2026-12-24T09:00:00Z') });
    try {
      const said = listenOnIos();
      const step = () => (
        <PhotoStep onRetake={jest.fn()} onPickGallery={jest.fn()} onCancelUpload={jest.fn()} onRetryUpload={jest.fn()} />
      );
      const view = renderWithProviders(step());
      act(() => useShareDraftStore.getState().setUpload('failed', undefined, 'RATE_LIMITED', Date.now() + 10 * 60_000));
      jest.setSystemTime(Date.now() + 3 * 60_000);
      view.rerender(step());
      expect(screen.getByText(/Yaklaşık 10 dakika sonra/)).toBeTruthy();
      expect(said()).toHaveLength(1);
    } finally {
      jest.useRealTimers();
      jest.restoreAllMocks();
    }
  });

  it.each([
    ['an upload still in progress', new ConflictError(envelope('IDEMPOTENCY_REQUEST_IN_PROGRESS'))],
    ['a key conflict', new ConflictError(envelope('IDEMPOTENCY_KEY_CONFLICT'))],
    ['a refused session', new ParkioApiError(401, envelope('UNAUTHORIZED'))],
    ['a forbidden request', new ParkioApiError(403, envelope('FORBIDDEN'))],
  ])('keeps the retry after %s', async (_case, error) => {
    uploadDraftPhoto.mockRejectedValue(error);
    renderHook(() => useDraftUpload());
    await flush();
    expect(useShareDraftStore.getState().uploadPhase).toBe('failed');
    expect(useShareDraftStore.getState().uploadErrorCode).toBeNull();
    renderPhotoStep();
    expect(screen.getByText('Tekrar dene')).toBeTruthy();
    expect(screen.queryByText('Başka fotoğraf seç')).toBeNull();
  });

  it('sends the user back to the photo with the rest of the draft kept when publishing refuses the photo', () => {
    const store = useShareDraftStore.getState();
    store.setMediaId('media-1');
    store.setDescription('Synthetic note');
    store.setStep('review');
    const t: Translator = (key) => tr[key];
    expect(publishErrorMessage(new ConflictError(envelope('MEDIA_ALREADY_USED')), t)).toBe(
      'Bu fotoğraf daha önce kullanıldı. Yeni bir fotoğraf çekin veya başka bir fotoğraf seçin.',
    );
    const after = useShareDraftStore.getState();
    expect(after.step).toBe('photo');
    expect(after.mediaId).toBeNull();
    expect(after.uploadPhase).toBe('duplicate');
    expect(after.description).toBe('Synthetic note');
  });

  describe('publishing with a photo the server no longer has', () => {
    const t: Translator = (key) => tr[key];

    beforeEach(() => {
      const store = useShareDraftStore.getState();
      store.setUploadKey('first-key');
      store.setMediaId('media-1');
      store.setUpload('ready', 1);
      store.setDescription('Synthetic note');
      store.setStep('review');
    });

    afterEach(() => jest.mocked(draftPhotoExists).mockReturnValue(true));

    it('uploads the same photo again under a new key and keeps the rest of the draft', async () => {
      uploadDraftPhoto.mockResolvedValue({ mediaId: 'media-2', status: 'READY' });
      renderHook(() => useDraftUpload());
      await flush();
      expect(uploadDraftPhoto).not.toHaveBeenCalled();

      let message = '';
      act(() => {
        message = publishErrorMessage(new ValidationError(422, envelope('MEDIA_UNAVAILABLE')), t);
      });
      expect(message).toBe(tr['share.upload.uploadingAgain']);
      await flush();

      expect(uploadDraftPhoto).toHaveBeenCalledTimes(1);
      expect(uploadDraftPhoto.mock.calls[0][0]).toMatchObject({ uri: 'file://draft/photo.jpg' });
      // The old key would replay the first upload's answer: the media that is gone.
      expect(uploadDraftPhoto.mock.calls[0][1]).not.toBe('first-key');
      const after = useShareDraftStore.getState();
      expect(after.mediaId).toBe('media-2');
      expect(after.uploadPhase).toBe('ready');
      expect(after.step).toBe('review');
      expect(after.description).toBe('Synthetic note');
    });

    it('asks for a new photo when the draft file is gone from the phone too', () => {
      jest.mocked(draftPhotoExists).mockReturnValue(false);
      expect(publishErrorMessage(new ValidationError(422, envelope('MEDIA_UNAVAILABLE')), t)).toBe(
        tr['share.draft.photoMissing'],
      );
      const after = useShareDraftStore.getState();
      expect(after.photo).toBeNull();
      expect(after.mediaId).toBeNull();
      expect(after.step).toBe('photo');
      expect(after.description).toBe('Synthetic note');
    });
  });
});
