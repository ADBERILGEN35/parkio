import { act, renderHook } from '@testing-library/react-native';
import { useShareDraftStore } from '@/features/share/state/shareDraftStore';
import { useDraftUpload } from '@/features/share/useDraftUpload';
import * as upload from '@/features/share/uploadDraftPhoto';

// Like the real client: a pending upload rejects as soon as its signal aborts.
jest.mock('@/features/share/uploadDraftPhoto', () => ({
  uploadDraftPhoto: jest.fn(
    (_file: unknown, _key: unknown, opts?: { signal?: AbortSignal }) =>
      new Promise((_resolve, reject) => {
        opts?.signal?.addEventListener('abort', () => reject(new Error('aborted')));
      }),
  ),
}));

jest.mock('@/hooks/useOnlineStatus', () => ({
  useOnlineStatus: () => true,
}));

const uploadMedia = upload.uploadDraftPhoto as jest.Mock;

async function flush() {
  await act(async () => {
    await Promise.resolve();
    await Promise.resolve();
  });
}

describe('useDraftUpload cancel (#676 SHARE-05)', () => {
  beforeEach(() => {
    uploadMedia.mockClear();
    useShareDraftStore.getState().reset();
    useShareDraftStore.getState().setPhoto({ uri: 'file://draft/photo.jpg', width: 100, height: 100 });
  });

  it('Cancel stops the upload and does not start it again', async () => {
    const { result } = renderHook(() => useDraftUpload());
    await flush();
    expect(uploadMedia).toHaveBeenCalledTimes(1);
    expect(useShareDraftStore.getState().uploadPhase).toBe('uploading');

    act(() => {
      result.current.cancel();
    });
    await flush();

    expect(useShareDraftStore.getState().uploadPhase).toBe('cancelled');
    expect(uploadMedia).toHaveBeenCalledTimes(1);
  });

  it('retry after Cancel uploads the same photo again', async () => {
    const { result } = renderHook(() => useDraftUpload());
    await flush();
    act(() => {
      result.current.cancel();
    });
    await flush();

    act(() => {
      result.current.retry();
    });
    await flush();

    expect(uploadMedia).toHaveBeenCalledTimes(2);
    expect(useShareDraftStore.getState().uploadPhase).toBe('uploading');
    // The same photo under the same key, so the server dedupes the retried upload.
    const [[firstFile, firstKey], [secondFile, secondKey]] = uploadMedia.mock.calls as [
      { uri: string },
      string,
    ][];
    expect(secondFile.uri).toBe('file://draft/photo.jpg');
    expect(secondFile.uri).toBe(firstFile.uri);
    expect(typeof firstKey).toBe('string');
    expect(secondKey).toBe(firstKey);
  });

  it('leaving the wizard mid-upload still resumes the upload when it reopens', async () => {
    const first = renderHook(() => useDraftUpload());
    await flush();
    first.unmount();
    await flush();
    expect(useShareDraftStore.getState().uploadPhase).toBe('idle');

    renderHook(() => useDraftUpload());
    await flush();

    expect(uploadMedia).toHaveBeenCalledTimes(2);
  });
});
