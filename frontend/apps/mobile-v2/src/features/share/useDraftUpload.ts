import { useCallback, useEffect, useRef } from 'react';
import { createIdempotencyKey, isParkioApiError, type MediaFilePart } from '@parkio/api-client';
import { isValidClaimedRegion } from '@parkio/types';
import { useOnlineStatus } from '@/hooks/useOnlineStatus';
import { retryAfterMs } from '@/lib/retryAfter';
import {
  PHOTO_ALREADY_USED_CODES,
  PHOTO_QUOTA_CODE,
  PHOTO_REFUSED_CODES,
  useShareDraftStore,
} from './state/shareDraftStore';
import { EmptyDraftPhotoError, uploadDraftPhoto } from './uploadDraftPhoto';

interface UploadRun {
  photoKey: string;
  abort: AbortController;
  cancelledByUser: boolean;
}

/** One picked photo. A retry keeps it; another pick, also into the same file, changes it. */
function draftPhotoKey(): string | null {
  const { generation, photo } = useShareDraftStore.getState();
  return photo ? `${generation}:${photo.revision ?? 0}:${photo.uri}` : null;
}

/**
 * Background upload for the share draft: starts when a prepared photo exists,
 * reports progress into the store, survives step navigation, queues offline
 * (auto-retries on reconnect), and reuses one idempotency key per photo so
 * retries dedupe server-side instead of duplicating uploads. A replaced photo
 * aborts its upload, so the new photo starts at once.
 */
export function useDraftUpload() {
  const online = useOnlineStatus();
  const onlineRef = useRef(online);
  useEffect(() => {
    onlineRef.current = online;
  }, [online]);

  const photo = useShareDraftStore((s) => s.photo);
  const mediaId = useShareDraftStore((s) => s.mediaId);
  const phase = useShareDraftStore((s) => s.uploadPhase);
  const activeRef = useRef<UploadRun | null>(null);

  const run = useCallback(async () => {
    const state = useShareDraftStore.getState();
    const currentPhoto = state.photo;
    const region = currentPhoto?.claimedRegion ?? null;
    const optionalRegion = isValidClaimedRegion(region) ? region : undefined;
    const photoKey = draftPhotoKey();
    if (!currentPhoto || !photoKey || state.mediaId) {
      return;
    }
    if (activeRef.current) {
      if (activeRef.current.photoKey === photoKey) {
        return;
      }
      activeRef.current.abort.abort();
      activeRef.current = null;
    }
    if (!onlineRef.current) {
      state.setUpload('offline');
      return;
    }

    // One idempotency key per photo, kept with the saved draft: retries, also after a restart,
    // are replayed server-side. A replay only returns this user's own earlier answer.
    let uploadKey = currentPhoto.uploadKey;
    if (!uploadKey) {
      uploadKey = createIdempotencyKey();
      state.setUploadKey(uploadKey);
    }

    const filePart: MediaFilePart = {
      uri: currentPhoto.uri,
      name: 'spot.jpg',
      type: 'image/jpeg',
    };

    const abort = new AbortController();
    const upload: UploadRun = { photoKey, abort, cancelledByUser: false };
    activeRef.current = upload;
    // False once the photo is replaced or removed: a late result must not touch the new one.
    const isCurrent = () => activeRef.current === upload && draftPhotoKey() === photoKey;
    state.setUpload('uploading', 0);
    try {
      const response = await uploadDraftPhoto(filePart, uploadKey, {
        signal: abort.signal,
        claimedRegion: optionalRegion,
        onUploadProgress: (event) => {
          const total = event.total ?? 0;
          if (total > 0 && isCurrent()) {
            useShareDraftStore.getState().setUpload('uploading', event.loaded / total);
          }
        },
      });
      if (!isCurrent()) {
        return;
      }
      const store = useShareDraftStore.getState();
      store.setMediaId(response.mediaId);
      store.setUpload(response.status === 'READY' ? 'ready' : 'scanning', 1);
    } catch (error) {
      if (!isCurrent()) {
        return;
      }
      const store = useShareDraftStore.getState();
      if (abort.signal.aborted) {
        // 'idle' would auto-start the same upload again; only a wizard leave resumes later.
        store.setUpload(upload.cancelledByUser ? 'cancelled' : 'idle', 0);
      } else if (!onlineRef.current) {
        store.setUpload('offline');
      } else if (isParkioApiError(error) && PHOTO_ALREADY_USED_CODES.includes(error.code)) {
        store.setUpload('duplicate');
      } else if (isParkioApiError(error) && error.code === PHOTO_QUOTA_CODE) {
        const waitMs = retryAfterMs(error);
        store.setUpload('failed', undefined, PHOTO_QUOTA_CODE, waitMs === null ? null : Date.now() + waitMs);
      } else {
        console.warn('[share] upload failed', error);
        // Only a refusal of the picture itself says why and asks for another one. A file found
        // empty on the phone may only not have been written yet, so that one keeps the retry.
        const refusedCode =
          !(error instanceof EmptyDraftPhotoError) &&
          isParkioApiError(error) &&
          PHOTO_REFUSED_CODES.includes(error.code)
            ? error.code
            : null;
        store.setUpload('failed', undefined, refusedCode);
      }
    } finally {
      if (activeRef.current === upload) {
        activeRef.current = null;
      }
    }
  }, []);

  // Auto-start when a photo lands or connectivity returns.
  useEffect(() => {
    if (!photo || mediaId) {
      return;
    }
    if (online && (phase === 'idle' || phase === 'offline')) {
      void run();
    } else if (!online && phase === 'idle') {
      useShareDraftStore.getState().setUpload('offline');
    }
  }, [photo, mediaId, phase, online, run]);

  // Abort in-flight upload when the hook unmounts (wizard leave / cancel).
  useEffect(() => {
    return () => {
      activeRef.current?.abort.abort();
    };
  }, []);

  const cancel = useCallback(() => {
    if (activeRef.current) {
      activeRef.current.cancelledByUser = true;
      activeRef.current.abort.abort();
    }
  }, []);

  const retry = useCallback(() => {
    if (!activeRef.current) {
      useShareDraftStore.getState().setUpload('idle', 0);
      void run();
    }
  }, [run]);

  return { cancel, retry };
}
