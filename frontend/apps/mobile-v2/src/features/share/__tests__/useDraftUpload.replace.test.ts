import { act, renderHook } from '@testing-library/react-native';
import { useShareDraftStore } from '@/features/share/state/shareDraftStore';
import { useDraftUpload } from '@/features/share/useDraftUpload';
import * as upload from '@/features/share/uploadDraftPhoto';

interface UploadOptions {
  signal: AbortSignal;
  onUploadProgress: (event: { loaded: number; total: number }) => void;
}

const mockSettle: { resolve: (mediaId: string) => void; reject: () => void }[] = [];

jest.mock('@/features/share/uploadDraftPhoto', () => ({
  uploadDraftPhoto: jest.fn(
    () =>
      new Promise((resolve, reject) => {
        mockSettle.push({
          resolve: (mediaId) => resolve({ mediaId, status: 'READY' }),
          reject: () => reject(new Error('aborted')),
        });
      }),
  ),
}));

jest.mock('@/hooks/useOnlineStatus', () => ({ useOnlineStatus: () => true }));

const uploadMedia = upload.uploadDraftPhoto as jest.Mock;
const uploadCall = (index: number) =>
  uploadMedia.mock.calls[index] as [{ uri: string }, string, UploadOptions];

async function flush() {
  await act(async () => {
    await Promise.resolve();
    await Promise.resolve();
  });
}

/** The new photo used to wait for an upload that never started, so the spot could not be shared. */
describe('useDraftUpload when the photo is replaced during its upload', () => {
  beforeEach(() => {
    uploadMedia.mockClear();
    mockSettle.length = 0;
    useShareDraftStore.getState().reset();
  });

  const pick = (uri: string) =>
    act(() => useShareDraftStore.getState().setPhoto({ uri, width: 100, height: 100 }));

  it.each([
    ['another file', 'file://draft/b.jpg'],
    ['the same file', 'file://draft/a.jpg'],
  ])('aborts the old upload and starts the new one (%s)', async (_case, secondUri) => {
    pick('file://draft/a.jpg');
    renderHook(() => useDraftUpload());
    await flush();

    pick(secondUri);
    await flush();

    expect(uploadMedia).toHaveBeenCalledTimes(2);
    expect(uploadCall(0)[2].signal.aborted).toBe(true);
    expect(uploadCall(1)[2].signal.aborted).toBe(false);
    expect(uploadCall(1)[0].uri).toBe(secondUri);
    // Another photo under the old key would be refused as a conflict.
    expect(uploadCall(1)[1]).not.toBe(uploadCall(0)[1]);
  });

  it.each(['resolves', 'rejects'] as const)('ignores the old upload when it %s late', async (end) => {
    pick('file://draft/a.jpg');
    const { result } = renderHook(() => useDraftUpload());
    await flush();
    pick('file://draft/b.jpg');
    await flush();

    act(() => uploadCall(1)[2].onUploadProgress({ loaded: 40, total: 100 }));
    act(() => uploadCall(0)[2].onUploadProgress({ loaded: 90, total: 100 }));
    if (end === 'resolves') {
      mockSettle[0]?.resolve('media-a');
    } else {
      mockSettle[0]?.reject();
    }
    await flush();
    expect(useShareDraftStore.getState()).toMatchObject({
      mediaId: null,
      uploadPhase: 'uploading',
      uploadProgress: 0.4,
    });

    mockSettle[1]?.resolve('media-b');
    await flush();
    expect(useShareDraftStore.getState()).toMatchObject({ mediaId: 'media-b', uploadPhase: 'ready' });
    expect(uploadMedia).toHaveBeenCalledTimes(2);
    expect(() => result.current.cancel()).not.toThrow();
  });
});
