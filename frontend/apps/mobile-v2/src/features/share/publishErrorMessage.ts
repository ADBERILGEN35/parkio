import { isParkioApiError } from '@parkio/api-client';
import type { Translator } from '@/i18n/LocaleProvider';
import { describeApiError } from '@/lib/apiErrors';
import { PHOTO_ALREADY_USED_CODES, useShareDraftStore } from './state/shareDraftStore';

/**
 * The message for a failed publish. The draft is kept in every case; when the photo was used
 * before or is too old, the wizard goes back to the photo step so that only the photo has to
 * change. A photo the server has cleaned up since its upload is uploaded again from the draft.
 */
export function publishErrorMessage(error: unknown, t: Translator): string {
  if (error instanceof Error && error.message === 'draft-incomplete') {
    return t('share.mediaNotReady');
  }
  if (error instanceof Error && error.message === 'draft-photo-too-old') {
    useShareDraftStore.getState().dropOldPhoto();
    return t('share.draft.photoTooOld');
  }
  if (isParkioApiError(error) && PHOTO_ALREADY_USED_CODES.includes(error.code)) {
    useShareDraftStore.getState().markPhotoAlreadyUsed();
    return t('share.upload.duplicate');
  }
  if (isParkioApiError(error) && error.code === 'MEDIA_UNAVAILABLE') {
    return useShareDraftStore.getState().uploadPhotoAgain()
      ? t('share.upload.uploadingAgain')
      : t('share.draft.photoMissing');
  }
  return describeApiError(error, t).message;
}
