import { act, renderHook } from '@testing-library/react-native';
import { ConflictError } from '@parkio/api-client';
import { useShareDraftStore } from '@/features/share/state/shareDraftStore';
import { useDraftUpload } from '@/features/share/useDraftUpload';
import { readJson, removeJson, writeJson } from '@/services/jsonStore';
import * as upload from '@/features/share/uploadDraftPhoto';

jest.mock('@/features/share/prepareImage', () => ({
  deleteAppOwnedDraftPhoto: jest.fn(),
  deleteDraftPhoto: jest.fn(),
  draftPhotoExists: jest.fn(() => true),
}));

jest.mock('@/features/share/uploadDraftPhoto', () => ({
  uploadDraftPhoto: jest.fn(),
}));

jest.mock('@/hooks/useOnlineStatus', () => ({
  useOnlineStatus: () => true,
}));

const uploadMedia = upload.uploadDraftPhoto as jest.Mock;
const STORED_KEY = 'stored-upload-key-0001';

async function flush() {
  await act(async () => {
    for (let i = 0; i < 5; i += 1) await Promise.resolve();
  });
}

describe('useDraftUpload after the app restarted', () => {
  beforeEach(async () => {
    uploadMedia.mockReset();
    useShareDraftStore.getState().reset();
    await removeJson('share-draft');
  });

  it('keeps the upload key with the saved draft before the upload is sent', async () => {
    uploadMedia.mockImplementation(() => new Promise(() => {}));
    useShareDraftStore.getState().setPhoto({ uri: 'file://draft/photo.jpg', width: 100, height: 100 });
    renderHook(() => useDraftUpload());
    await flush();
    expect(uploadMedia).toHaveBeenCalledTimes(1);
    const sentKey = uploadMedia.mock.calls[0][1] as string;
    await flush();
    const saved = await readJson<{ photo: { uploadKey?: string } }>('share-draft');
    expect(saved?.photo.uploadKey).toBe(sentKey);
  });

  it('sends a resumed photo again under its first key, so the server replays the upload', async () => {
    uploadMedia.mockResolvedValue({ mediaId: 'media-1', status: 'READY' });
    await writeJson('share-draft', {
      step: 'photo',
      photo: { uri: 'file://draft/photo.jpg', width: 100, height: 100, revision: 1, uploadKey: STORED_KEY },
      photoRevision: 1,
      mediaId: null,
      location: null,
      gpsAccuracy: null,
      manualLocationEdited: false,
      addressText: '',
      description: '',
      vehicleTypes: [],
      parkingContext: 'STREET_PARKING',
      legalStatus: null,
      violationReasons: [],
      savedAt: new Date().toISOString(),
    });
    await act(() => useShareDraftStore.getState().hydrate());
    renderHook(() => useDraftUpload());
    await flush();
    expect(uploadMedia).toHaveBeenCalledTimes(1);
    expect(uploadMedia.mock.calls[0][1]).toBe(STORED_KEY);
    expect(useShareDraftStore.getState().mediaId).toBe('media-1');
  });

  it('does not upload a resumed photo again that the server refused as used before', async () => {
    await writeJson('share-draft', {
      step: 'photo',
      photo: { uri: 'file://draft/photo.jpg', width: 100, height: 100, revision: 1, uploadKey: STORED_KEY },
      photoRevision: 1,
      mediaId: null,
      photoAlreadyUsed: true,
      location: null,
      gpsAccuracy: null,
      manualLocationEdited: false,
      addressText: '',
      description: '',
      vehicleTypes: [],
      parkingContext: 'STREET_PARKING',
      legalStatus: null,
      violationReasons: [],
      savedAt: new Date().toISOString(),
    });
    await act(() => useShareDraftStore.getState().hydrate());
    renderHook(() => useDraftUpload());
    await flush();
    expect(uploadMedia).not.toHaveBeenCalled();
    expect(useShareDraftStore.getState().uploadPhase).toBe('duplicate');
  });

  it('does not offer a retry that can only fail again when the photo is a duplicate', async () => {
    uploadMedia.mockRejectedValue(
      new ConflictError({
        code: 'DUPLICATE_MEDIA',
        message: 'duplicate',
        traceId: 'trace-test',
        timestamp: '2026-12-09T10:00:00Z',
      }),
    );
    useShareDraftStore.getState().setPhoto({ uri: 'file://draft/photo.jpg', width: 100, height: 100 });
    renderHook(() => useDraftUpload());
    await flush();
    expect(useShareDraftStore.getState().uploadPhase).toBe('duplicate');
  });
});
