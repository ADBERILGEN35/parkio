import { MEDIA_MIN_SHORT_SIDE_PX } from '@parkio/validation';

/** Longest edge of a shared spot photo; larger camera images are reduced in the browser. */
export const SPOT_PHOTO_MAX_EDGE = 2048;
const JPEG_QUALITY = 0.85;

export interface PreparedSpotPhoto {
  file: File;
  width: number;
  height: number;
}

/** The browser could not decode the chosen file as an image. */
export class UnreadablePhotoError extends Error {
  constructor() {
    super('The photo could not be read');
    this.name = 'UnreadablePhotoError';
  }
}

/**
 * Size that fits `maxEdge` on the longer side, keeping the aspect ratio; never enlarges. A long
 * photo (a panorama) is reduced only until its shorter side is {@link MEDIA_MIN_SHORT_SIDE_PX}:
 * media-service refuses a smaller one, so the reduction must not make a good photo too small.
 */
export function fitWithinEdge(
  width: number,
  height: number,
  maxEdge: number = SPOT_PHOTO_MAX_EDGE,
): { width: number; height: number } {
  const longest = Math.max(width, height);
  if (longest <= maxEdge) return { width, height };
  const scale = Math.max(maxEdge / longest, Math.min(1, MEDIA_MIN_SHORT_SIDE_PX / Math.min(width, height)));
  return {
    width: Math.max(1, Math.round(width * scale)),
    height: Math.max(1, Math.round(height * scale)),
  };
}

function jpegName(name: string): string {
  const base = name.replace(/\.[^./\\]+$/, '');
  return `${base || 'photo'}.jpg`;
}

/**
 * Decodes with the EXIF orientation applied. Browsers that know only the older option values
 * reject `from-image` with a TypeError; they apply the orientation by default, so decode
 * again without options instead of calling a readable photo unreadable.
 */
async function decodeOriented(file: File): Promise<ImageBitmap> {
  try {
    return await createImageBitmap(file, { imageOrientation: 'from-image' });
  } catch (error) {
    if (error instanceof TypeError) return createImageBitmap(file);
    throw error;
  }
}

/**
 * Decodes the photo with its orientation applied, reduces it ({@link fitWithinEdge}) and re-encodes
 * it as JPEG. Large camera and panorama images then upload quickly and stay inside the server's
 * pixel limits, and a file the browser cannot read is refused before anything is sent.
 */
export async function prepareSpotPhoto(file: File): Promise<PreparedSpotPhoto> {
  if (typeof createImageBitmap !== 'function' || typeof document === 'undefined') {
    throw new UnreadablePhotoError();
  }
  let bitmap: ImageBitmap;
  try {
    bitmap = await decodeOriented(file);
  } catch {
    throw new UnreadablePhotoError();
  }
  try {
    if (bitmap.width < 1 || bitmap.height < 1) throw new UnreadablePhotoError();
    const { width, height } = fitWithinEdge(bitmap.width, bitmap.height);
    const canvas = document.createElement('canvas');
    canvas.width = width;
    canvas.height = height;
    const context = canvas.getContext('2d');
    if (!context) throw new UnreadablePhotoError();
    context.imageSmoothingQuality = 'high';
    // JPEG has no transparency: without a white ground a transparent PNG area turns black.
    context.fillStyle = '#ffffff';
    context.fillRect(0, 0, width, height);
    context.drawImage(bitmap, 0, 0, width, height);
    const blob = await new Promise<Blob | null>((resolve) =>
      canvas.toBlob(resolve, 'image/jpeg', JPEG_QUALITY),
    );
    if (!blob) throw new UnreadablePhotoError();
    return {
      file: new File([blob], jpegName(file.name), {
        type: 'image/jpeg',
        lastModified: file.lastModified,
      }),
      width,
      height,
    };
  } finally {
    bitmap.close();
  }
}
