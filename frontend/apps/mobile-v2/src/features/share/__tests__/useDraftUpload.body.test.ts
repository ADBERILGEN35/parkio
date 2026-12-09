import { act, renderHook } from '@testing-library/react-native';
import { useShareDraftStore } from '@/features/share/state/shareDraftStore';
import { useDraftUpload } from '@/features/share/useDraftUpload';
import * as api from '@/services/api';
import { uploadDraftPhoto } from '../uploadDraftPhoto';

const PHOTO_BYTES = [0xff, 0xd8, 0xff, 0xe0, 0x10, 0x20, 0xff, 0xd9];

jest.mock('@/features/share/prepareImage', () => ({
  deleteAppOwnedDraftPhoto: jest.fn(),
  deleteDraftPhoto: jest.fn(),
  draftPhotoExists: jest.fn(() => true),
}));

jest.mock('expo-file-system', () => ({
  File: class {
    async arrayBuffer() {
      return new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0x10, 0x20, 0xff, 0xd9]).buffer;
    }
  },
  Directory: class {},
  Paths: { document: '/doc', cache: '/cache' },
}));

jest.mock('@/services/api', () => ({
  apiClient: { post: jest.fn() },
  mediaApi: { uploadMedia: jest.fn() },
}));

jest.mock('@/hooks/useOnlineStatus', () => ({ useOnlineStatus: () => true }));

const post = api.apiClient.post as jest.Mock;

async function flush() {
  await act(async () => {
    for (let i = 0; i < 8; i += 1) await Promise.resolve();
  });
}

function decode(body: ArrayBuffer): number[] {
  return Array.from(new Uint8Array(body));
}

function indexOfSequence(haystack: number[], needle: number[]): number {
  for (let i = 0; i + needle.length <= haystack.length; i += 1) {
    if (needle.every((value, j) => haystack[i + j] === value)) return i;
  }
  return -1;
}

/**
 * Android's networking layer reads a `{ uri }` form part from a stream it can read only once. When
 * the HTTP client sends the request again on a fresh connection (a pooled one had been closed
 * while the picker was open), the second copy carries an empty file and the server answers
 * EMPTY_FILE. The photo is therefore sent as bytes, which can be written any number of times.
 */
describe('useDraftUpload request body', () => {
  beforeEach(() => {
    post.mockReset();
    post.mockResolvedValue({ data: { mediaId: 'media-1', status: 'READY' } });
    useShareDraftStore.getState().reset();
  });

  it('sends the photo bytes in a multipart body that does not depend on a file stream', async () => {
    useShareDraftStore.getState().setPhoto({ uri: 'file:///doc/parkio-store/a.jpg', width: 10, height: 10 });
    renderHook(() => useDraftUpload());
    await flush();

    expect(post).toHaveBeenCalledTimes(1);
    const [url, body, config] = post.mock.calls[0] as [
      string,
      ArrayBuffer,
      { headers: Record<string, string>; timeout: number },
    ];
    expect(url).toBe('/media/upload');
    expect(body).toBeInstanceOf(ArrayBuffer);
    const contentType = config.headers['Content-Type'];
    const boundary = /^multipart\/form-data; boundary=(.+)$/.exec(contentType)?.[1];
    expect(boundary).toBeTruthy();
    expect(config.headers['Idempotency-Key']).toBeTruthy();

    const bytes = decode(body);
    const text = String.fromCharCode(...bytes);
    expect(text.startsWith(`--${boundary}\r\n`)).toBe(true);
    expect(text).toContain('Content-Disposition: form-data; name="file"; filename="spot.jpg"');
    expect(text).toContain('Content-Type: image/jpeg');
    expect(text.endsWith(`\r\n--${boundary}--\r\n`)).toBe(true);
    expect(indexOfSequence(bytes, PHOTO_BYTES)).toBeGreaterThan(0);

    expect(useShareDraftStore.getState().mediaId).toBe('media-1');
    expect(useShareDraftStore.getState().uploadPhase).toBe('ready');
  });

  it('adds the claimed region as form fields', async () => {
    useShareDraftStore.getState().setPhoto({ uri: 'file:///doc/parkio-store/a.jpg', width: 10, height: 10 });
    useShareDraftStore.getState().setClaimedRegion({ x: 0.1, y: 0.2, width: 0.3, height: 0.4 });
    renderHook(() => useDraftUpload());
    await flush();

    const text = String.fromCharCode(...decode(post.mock.calls[0][1] as ArrayBuffer));
    expect(text).toContain('name="claimedRegionX"\r\n\r\n0.1\r\n');
    expect(text).toContain('name="claimedRegionHeight"\r\n\r\n0.4\r\n');
  });

  it('builds the multipart body byte for byte', async () => {
    await uploadDraftPhoto({ uri: 'file:///doc/a.jpg', name: 'spot.jpg', type: 'image/jpeg' }, 'key-1', {
      claimedRegion: { x: 0.5, y: 0, width: 0.25, height: 1 },
    });
    const [, body, config] = post.mock.calls[0] as [string, ArrayBuffer, { headers: Record<string, string> }];
    const boundary = /boundary=(.+)$/.exec(config.headers['Content-Type'])?.[1] ?? '';
    const head = (text: string) => Array.from(text, (c) => c.charCodeAt(0));
    const field = (name: string, value: string) =>
      head(`--${boundary}\r\nContent-Disposition: form-data; name="${name}"\r\n\r\n${value}\r\n`);
    const expected = [
      ...head(
        `--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="spot.jpg"\r\n` +
          'Content-Type: image/jpeg\r\n\r\n',
      ),
      ...PHOTO_BYTES,
      ...head('\r\n'),
      ...field('claimedRegionX', '0.5'),
      ...field('claimedRegionY', '0'),
      ...field('claimedRegionWidth', '0.25'),
      ...field('claimedRegionHeight', '1'),
      ...head(`--${boundary}--\r\n`),
    ];
    expect(decode(body)).toEqual(expected);
    expect(config.headers['Idempotency-Key']).toBe('key-1');
  });

  it('refuses a file name or type that would change the part header', async () => {
    await expect(
      uploadDraftPhoto({ uri: 'file:///doc/a.jpg', name: 'a"\r\nX: y.jpg', type: 'image/jpeg' }, 'key-1'),
    ).rejects.toThrow('draft-photo-part-invalid');
    await expect(
      uploadDraftPhoto({ uri: 'file:///doc/a.jpg', name: 'spot.jpg', type: 'image/jpeg\r\nX: y' }, 'key-1'),
    ).rejects.toThrow('draft-photo-part-invalid');
    expect(post).not.toHaveBeenCalled();
  });
});
