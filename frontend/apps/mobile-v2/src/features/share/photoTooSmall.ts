import type { Translator } from '@/i18n/LocaleProvider';

/** The photo's shorter side is below what media-service accepts; another photo is needed. */
export class PhotoTooSmallError extends Error {
  constructor(width: number, height: number) {
    super(`photo is ${width}x${height}`);
    this.name = 'PhotoTooSmallError';
  }
}

/** What a photo that could not be prepared says: the server's own sentence when it is too small. */
export function prepareFailureMessage(error: unknown, t: Translator): string {
  return t(error instanceof PhotoTooSmallError ? 'apiError.IMAGE_TOO_SMALL' : 'common.error.generic');
}
