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
  const fillRect = vi.fn();
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue({
    drawImage,
    fillRect,
    fillStyle: '',
    imageSmoothingQuality: 'low',
  } as unknown as CanvasRenderingContext2D);
  const toBlob = vi
    .spyOn(HTMLCanvasElement.prototype, 'toBlob')
    .mockImplementation(function (this: HTMLCanvasElement, callback, type) {
      callback(new Blob(['jpeg'], { type }));
    });
  return { drawImage, fillRect, toBlob };
}

describe('fitWithinEdge', () => {
  it('reduces the longer side to the limit and keeps the aspect ratio', () => {
    expect(fitWithinEdge(8000, 6000)).toEqual({ width: 2048, height: 1536 });
    expect(fitWithinEdge(3000, 1000)).toEqual({ width: 2048, height: 683 });
  });

  it('reduces a long photo only until its shorter side is 480 px, the least media-service takes (D-H7)', () => {
    expect(fitWithinEdge(900, 12000)).toEqual({ width: 480, height: 6400 });
    expect(fitWithinEdge(5000, 1000)).toEqual({ width: 2400, height: 480 });
    // Under 480 px already: reduced no further, and never enlarged.
    expect(fitWithinEdge(400, 4000)).toEqual({ width: 400, height: 4000 });
  });

  it('never enlarges a small photo', () => {
    expect(fitWithinEdge(640, 480)).toEqual({ width: 640, height: 480 });
  });
});

describe('prepareSpotPhoto', () => {
  it('decodes with the orientation applied and re-encodes a reduced JPEG', async () => {
    const { decode, close } = stubDecoder(8000, 6000);
    const { drawImage, fillRect, toBlob } = stubCanvas();
    const original = new File(['x'], 'IMG_0001.PNG', { type: 'image/png' });

    const prepared = await prepareSpotPhoto(original);

    expect(decode).toHaveBeenCalledWith(original, { imageOrientation: 'from-image' });
    expect(drawImage).toHaveBeenCalledWith(expect.anything(), 0, 0, 2048, 1536);
    // A white ground first, so transparent PNG areas do not turn black in the JPEG.
    expect(fillRect).toHaveBeenCalledWith(0, 0, 2048, 1536);
    expect(fillRect.mock.invocationCallOrder[0]).toBeLessThan(drawImage.mock.invocationCallOrder[0]!);
    expect(toBlob).toHaveBeenCalledWith(expect.any(Function), 'image/jpeg', expect.any(Number));
    expect(prepared).toMatchObject({ width: 2048, height: 1536 });
    expect(prepared.file.type).toBe('image/jpeg');
    expect(prepared.file.name).toBe('IMG_0001.jpg');
    expect(close).toHaveBeenCalled();
  });

  it('decodes again without options in a browser that rejects the orientation option', async () => {
    const close = vi.fn();
    const decode = vi.fn(async (_file: Blob, options?: ImageBitmapOptions) => {
      if (options) throw new TypeError("The provided value 'from-image' is not a valid enum value");
      return { width: 800, height: 600, close } as unknown as ImageBitmap;
    });
    vi.stubGlobal('createImageBitmap', decode);
    stubCanvas();

    const prepared = await prepareSpotPhoto(new File(['x'], 'a.jpg', { type: 'image/jpeg' }));

    expect(decode).toHaveBeenCalledTimes(2);
    expect(prepared).toMatchObject({ width: 800, height: 600 });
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
