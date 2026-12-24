import { act, renderHook } from '@testing-library/react-native';
import { ServerError } from '@parkio/api-client';
import { useShareDraftStore } from '@/features/share/state/shareDraftStore';
import * as upload from '@/features/share/uploadDraftPhoto';
import { useDraftUpload } from '@/features/share/useDraftUpload';

jest.mock('@/features/share/uploadDraftPhoto', () => ({
  ...jest.requireActual('@/features/share/uploadDraftPhoto'),
  uploadDraftPhoto: jest.fn(),
}));
jest.mock('@/hooks/useOnlineStatus', () => ({ useOnlineStatus: () => true }));

const uploadDraftPhoto = upload.uploadDraftPhoto as jest.Mock;
const draft = () => useShareDraftStore.getState();

const refusal = (status: number, code: string, seconds?: number) =>
  new ServerError(
    status,
    { code, message: code, traceId: 'trace-test', timestamp: '2026-12-24T09:00:00Z' },
    seconds === undefined ? {} : { cause: { response: { headers: { 'retry-after': String(seconds) } } } },
  );
/** The server has no room for a photo and may say when to come back. */
const busy = (seconds?: number) => refusal(503, 'SERVICE_UNAVAILABLE', seconds);

const pass = (ms: number) => act(async () => jest.advanceTimersByTimeAsync(ms));

describe('a photo that comes while the server has no room for it', () => {
  beforeEach(() => {
    jest.useFakeTimers();
    jest.spyOn(console, 'warn').mockImplementation(() => undefined);
    uploadDraftPhoto.mockReset();
    act(() => {
      draft().reset();
      draft().setPhoto({ uri: 'file://draft/photo.jpg', width: 100, height: 100 });
    });
  });
  afterEach(() => {
    jest.useRealTimers();
    jest.restoreAllMocks();
  });

  it('is sent once more by itself after the wait that the server names', async () => {
    uploadDraftPhoto
      .mockRejectedValueOnce(busy(5))
      .mockResolvedValueOnce({ mediaId: 'media-1', status: 'READY' });
    renderHook(() => useDraftUpload());
    await pass(4_900);
    expect(uploadDraftPhoto).toHaveBeenCalledTimes(1);
    expect(draft().uploadPhase).toBe('uploading');

    await pass(200);
    expect(uploadDraftPhoto).toHaveBeenCalledTimes(2);
    expect(draft()).toMatchObject({ uploadPhase: 'ready', mediaId: 'media-1' });
    // The same photo under the same key: an upload that did arrive is not counted twice.
    const [first, second] = uploadDraftPhoto.mock.calls as [{ uri: string }, string][];
    expect(second?.[0].uri).toBe('file://draft/photo.jpg');
    expect(second?.[1]).toBe(first?.[1]);
  });

  it('fails in the ordinary way the second time, and keeps the photo for a retry', async () => {
    uploadDraftPhoto.mockRejectedValue(busy(5));
    const { result } = renderHook(() => useDraftUpload());
    await pass(5_000);
    expect(draft()).toMatchObject({ uploadPhase: 'failed', uploadErrorCode: null });
    await pass(60_000);
    expect(uploadDraftPhoto).toHaveBeenCalledTimes(2);
    expect(draft().photo?.uri).toBe('file://draft/photo.jpg');

    uploadDraftPhoto.mockReset().mockResolvedValue({ mediaId: 'media-1', status: 'READY' });
    act(() => result.current.retry());
    await pass(0);
    expect(draft().uploadPhase).toBe('ready');
  });

  it.each([
    ['the server names no time', busy()],
    ['the wait is longer than a minute', busy(300)],
    ['the server failed in another way', refusal(500, 'INTERNAL_ERROR', 5)],
  ])('is not sent again by itself when %s', async (_name, error) => {
    uploadDraftPhoto.mockRejectedValue(error);
    renderHook(() => useDraftUpload());
    await pass(120_000);
    expect(uploadDraftPhoto).toHaveBeenCalledTimes(1);
    expect(draft().uploadPhase).toBe('failed');
  });

  it('is left alone when the driver stops it during the wait', async () => {
    uploadDraftPhoto.mockRejectedValue(busy(5));
    const { result } = renderHook(() => useDraftUpload());
    await pass(1_000);
    act(() => result.current.cancel());
    // At once, not when the wait is over.
    await pass(0);
    expect(draft().uploadPhase).toBe('cancelled');
    await pass(10_000);
    expect(uploadDraftPhoto).toHaveBeenCalledTimes(1);
    expect(draft().uploadPhase).toBe('cancelled');
    expect(draft().photo?.uri).toBe('file://draft/photo.jpg');
  });

  it('is not sent for a page that was left during the wait; the next visit starts anew', async () => {
    uploadDraftPhoto.mockRejectedValue(busy(5));
    const { unmount } = renderHook(() => useDraftUpload());
    await pass(1_000);
    unmount();
    await pass(10_000);
    expect(uploadDraftPhoto).toHaveBeenCalledTimes(1);
    expect(draft()).toMatchObject({ uploadPhase: 'idle', photo: { uri: 'file://draft/photo.jpg' } });
  });

  // Signing out throws the draft away while the page is still there.
  it('is not sent when the draft goes during the wait', async () => {
    uploadDraftPhoto.mockRejectedValue(busy(5));
    renderHook(() => useDraftUpload());
    await pass(1_000);
    await act(() => draft().cancelAndClear());
    await pass(10_000);
    expect(uploadDraftPhoto).toHaveBeenCalledTimes(1);
    expect(draft()).toMatchObject({ uploadPhase: 'idle', photo: null });
  });

  it('gives way to another photo that is picked during the wait', async () => {
    uploadDraftPhoto
      .mockRejectedValueOnce(busy(5))
      .mockResolvedValueOnce({ mediaId: 'media-2', status: 'READY' });
    renderHook(() => useDraftUpload());
    await pass(1_000);
    act(() => draft().setPhoto({ uri: 'file://draft/other.jpg', width: 100, height: 100 }));
    await pass(10_000);
    expect(uploadDraftPhoto).toHaveBeenCalledTimes(2);
    expect((uploadDraftPhoto.mock.calls[1] as [{ uri: string }])[0].uri).toBe('file://draft/other.jpg');
    expect(draft()).toMatchObject({ uploadPhase: 'ready', mediaId: 'media-2' });
  });
});
