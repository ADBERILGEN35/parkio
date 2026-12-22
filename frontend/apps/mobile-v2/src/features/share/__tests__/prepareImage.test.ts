// The decoded size of the next picture; a resize renders at the requested longer side.
const mockDecoded = { width: 800, height: 600 };

jest.mock('expo-image-manipulator', () => {
  const image = (width: number, height: number) => ({
    width,
    height,
    saveAsync: jest.fn(async () => ({ uri: '/cache/prepared-temp.jpg', width, height })),
    release: jest.fn(),
  });
  return {
    SaveFormat: { JPEG: 'jpeg' },
    ImageManipulator: {
      manipulate: jest.fn((source: unknown) => {
        let size = typeof source === 'string' ? { ...mockDecoded } : null;
        const context: { resize: (target: { width?: number; height?: number }) => unknown; renderAsync: () => Promise<unknown> } = {
          resize: jest.fn((target: { width?: number; height?: number }) => {
            const from = source as { width: number; height: number };
            size = target.width
              ? { width: target.width, height: Math.round((from.height * target.width) / from.width) }
              : { width: Math.round((from.width * target.height!) / from.height), height: target.height! };
            return context;
          }),
          renderAsync: jest.fn(async () => image(size!.width, size!.height)),
        };
        return context;
      }),
    },
  };
});

import { File, Paths } from 'expo-file-system';
import { PhotoTooSmallError } from '../photoTooSmall';
import { prepareImage, resetDraftPhotoCopySeq, isAppOwnedDraftPhotoUri } from '../prepareImage';

describe('prepareImage', () => {
  beforeEach(() => {
    resetDraftPhotoCopySeq();
    new File('/cache/prepared-temp.jpg').write('jpeg-bytes');
  });

  it('writes each prepared photo to a unique durable uri', async () => {
    const first = await prepareImage({ uri: 'file://source-a.jpg', width: 2000, height: 1500 });
    const second = await prepareImage({ uri: 'file://source-b.jpg', width: 2000, height: 1500 });

    expect(first.uri).not.toBe(second.uri);
    expect(isAppOwnedDraftPhotoUri(first.uri)).toBe(true);
    expect(isAppOwnedDraftPhotoUri(second.uri)).toBe(true);
    expect(new File(first.uri).exists).toBe(true);
    expect(new File(second.uri).exists).toBe(true);
    expect(first.uri).toContain(`${Paths.document}/parkio-store/draft-photo-`);
  });

  it('resolves only after the draft copy has been written', async () => {
    // The native copy runs on a background thread and can finish well after the call returns.
    const realCopy = File.prototype.copy;
    const copyControl: { finish: (() => void) | null } = { finish: null };
    const copy = jest.spyOn(File.prototype, 'copy').mockImplementation(function (this: File, destination) {
      return new Promise<void>((resolve, reject) => {
        copyControl.finish = () => void realCopy.call(this, destination).then(resolve, reject);
      });
    });
    try {
      let settled = false;
      const pending = prepareImage({ uri: 'file://source-a.jpg' }).then((result) => {
        settled = true;
        return result;
      });
      while (!copyControl.finish) {
        await new Promise((resolve) => setTimeout(resolve, 0));
      }
      await new Promise((resolve) => setTimeout(resolve, 0));
      expect(settled).toBe(false);

      copyControl.finish();
      const prepared = await pending;
      expect(new File(prepared.uri).textSync()).toBe('jpeg-bytes');
    } finally {
      copy.mockRestore();
    }
  });

  it('falls back to the complete prepared file when the draft copy fails', async () => {
    const warn = jest.spyOn(console, 'warn').mockImplementation(() => {});
    const copy = jest.spyOn(File.prototype, 'copy').mockImplementation(function (this: File, destination) {
      // A failed copy can leave a half-written destination behind.
      (destination as File).write('');
      return Promise.reject(new Error('disk-full'));
    });
    try {
      const prepared = await prepareImage({ uri: 'file://source-a.jpg' });
      expect(prepared.uri).toBe('/cache/prepared-temp.jpg');
      expect(new File(prepared.uri).textSync()).toBe('jpeg-bytes');
      const written = (copy.mock.calls[0]![0] as File).uri;
      expect(new File(written).exists).toBe(false);
    } finally {
      copy.mockRestore();
      warn.mockRestore();
    }
  });
});
describe('prepareImage size', () => {
  beforeEach(() => new File('/cache/prepared-temp.jpg').write('jpeg-bytes'));

  async function prepared(decoded: { width: number; height: number }, reported = decoded) {
    Object.assign(mockDecoded, decoded);
    return prepareImage({ uri: 'file://photo.jpg', ...reported });
  }

  it('limits the longer side of a portrait photo', async () => {
    expect(await prepared({ width: 3000, height: 4000 })).toMatchObject({ width: 1200, height: 1600 });
  });

  it('limits the longer side of a landscape photo', async () => {
    expect(await prepared({ width: 4000, height: 3000 })).toMatchObject({ width: 1600, height: 1200 });
  });

  it('never enlarges a small photo, also when no size was reported', async () => {
    Object.assign(mockDecoded, { width: 640, height: 480 });
    expect(await prepareImage({ uri: 'file://small.jpg' })).toMatchObject({ width: 640, height: 480 });
  });

  it('keeps the shorter side of a wide panorama at the size the server asks for', async () => {
    expect(await prepared({ width: 8000, height: 1000 })).toMatchObject({ width: 3840, height: 480 });
    expect(await prepared({ width: 600, height: 6000 })).toMatchObject({ width: 480, height: 4800 });
  });

  it.each([
    [{ width: 479, height: 2000 }],
    [{ width: 2000, height: 479 }],
    [{ width: 300, height: 300 }],
  ])('refuses a photo the server would refuse as too small (%p), before writing a draft copy', async (decoded) => {
    const copy = jest.spyOn(File.prototype, 'copy');
    try {
      await expect(prepared(decoded)).rejects.toBeInstanceOf(PhotoTooSmallError);
      expect(copy).not.toHaveBeenCalled();
    } finally {
      copy.mockRestore();
    }
  });

  it('uses the decoded size, not a reported size taken before rotation', async () => {
    expect(
      await prepared({ width: 3000, height: 4000 }, { width: 4000, height: 3000 }),
    ).toMatchObject({ width: 1200, height: 1600 });
  });
});
