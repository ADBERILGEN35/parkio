import { afterEach, describe, expect, it, vi } from 'vitest';
import { fitWithinEdge, prepareSpotPhoto, UnreadablePhotoError } from './UploadPagePhoto';

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

function stubDecoder(width: number, height: number) {
  const close = vi.fn();
  const decode = vi.fn(async () => ({ width, height, close }) as unknown as ImageBitmap);
  vi.stubGlobal('createImageBitmap', decode);
  return { decode, close };
}

function stubCanvas() {
  const drawImage = vi.fn();
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue({
    drawImage,
    imageSmoothingQuality: 'low',
  } as unknown as CanvasRenderingContext2D);
  const toBlob = vi
    .spyOn(HTMLCanvasElement.prototype, 'toBlob')
    .mockImplementation(function (this: HTMLCanvasElement, callback, type) {
      callback(new Blob(['jpeg'], { type }));
    });
  return { drawImage, toBlob };
}

describe('fitWithinEdge', () => {
  it('reduces the longer side to the limit and keeps the aspect ratio', () => {
    expect(fitWithinEdge(8000, 6000)).toEqual({ width: 2048, height: 1536 });
    expect(fitWithinEdge(900, 12000)).toEqual({ width: 154, height: 2048 });
  });

  it('never enlarges a small photo', () => {
    expect(fitWithinEdge(640, 480)).toEqual({ width: 640, height: 480 });
  });
});

describe('prepareSpotPhoto', () => {
  it('decodes with the orientation applied and re-encodes a reduced JPEG', async () => {
    const { decode, close } = stubDecoder(8000, 6000);
    const { drawImage, toBlob } = stubCanvas();
    const original = new File(['x'], 'IMG_0001.PNG', { type: 'image/png' });

    const prepared = await prepareSpotPhoto(original);

    expect(decode).toHaveBeenCalledWith(original, { imageOrientation: 'from-image' });
    expect(drawImage).toHaveBeenCalledWith(expect.anything(), 0, 0, 2048, 1536);
    expect(toBlob).toHaveBeenCalledWith(expect.any(Function), 'image/jpeg', expect.any(Number));
    expect(prepared).toMatchObject({ width: 2048, height: 1536 });
    expect(prepared.file.type).toBe('image/jpeg');
    expect(prepared.file.name).toBe('IMG_0001.jpg');
    expect(close).toHaveBeenCalled();
  });

  it('refuses a file the browser cannot decode', async () => {
    vi.stubGlobal(
      'createImageBitmap',
      vi.fn(async () => {
        throw new DOMException('cannot decode', 'InvalidStateError');
      }),
    );

    await expect(prepareSpotPhoto(new File(['x'], 'a.jpg', { type: 'image/jpeg' }))).rejects.toBeInstanceOf(
      UnreadablePhotoError,
    );
  });

  it('refuses when the encoder produces nothing', async () => {
    const { close } = stubDecoder(100, 100);
    stubCanvas().toBlob.mockImplementation((callback) => callback(null));

    await expect(prepareSpotPhoto(new File(['x'], 'a.jpg', { type: 'image/jpeg' }))).rejects.toBeInstanceOf(
      UnreadablePhotoError,
    );
    expect(close).toHaveBeenCalled();
  });
});
