import { useCallback, useEffect, useRef } from 'react';
import {
  RateLimitError,
  createIdempotencyKey,
  isParkioApiError,
  type MediaFilePart,
  type ParkioApiError,
} from '@parkio/api-client';
import { isValidClaimedRegion } from '@parkio/types';
import { useOnlineStatus } from '@/hooks/useOnlineStatus';
import { retryAfterMs } from '@/lib/retryAfter';
import {
  PHOTO_ALREADY_USED_CODES,
  PHOTO_PACE_CODE,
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

/** The server names seconds. A longer wait belongs to the driver, who can press "try again". */
const BUSY_WAIT_MAX_MS = 60_000;

/** How long the server asked to wait because it had no room for a photo (503); null for any other failure. */
function busyForMs(error: unknown): number | null {
  if (!isParkioApiError(error) || error.status !== 503) return null;
  const waitMs = retryAfterMs(error);
  return waitMs !== null && waitMs <= BUSY_WAIT_MAX_MS ? waitMs : null;
}

/** Ends early when the upload is stopped. */
function pause(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    const done = () => {
      clearTimeout(timer);
      signal.removeEventListener('abort', done);
      resolve();
    };
    const timer = setTimeout(done, ms);
    signal.addEventListener('abort', done);
  });
}

/** When the server takes a photo again; null when it did not say. */
function retryAt(error: ParkioApiError): number | null {
  const waitMs = retryAfterMs(error);
  return waitMs === null ? null : Date.now() + waitMs;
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
    const send = () => {
      useShareDraftStore.getState().setUpload('uploading', 0);
      return uploadDraftPhoto(filePart, uploadKey, {
        signal: abort.signal,
        claimedRegion: optionalRegion,
        onUploadProgress: (event) => {
          const total = event.total ?? 0;
          if (total > 0 && isCurrent()) {
            useShareDraftStore.getState().setUpload('uploading', event.loaded / total);
          }
        },
      });
    };
    try {
      const response = await send().catch(async (error: unknown) => {
        const waitMs = busyForMs(error);
        if (waitMs === null || !isCurrent()) throw error;
        // The server had no room for a moment, often because it still worked on the photo before this one. Once more
        // by itself, under the same key; then it is the driver's turn.
        await pause(waitMs, abort.signal);
        if (abort.signal.aborted || !isCurrent()) throw error;
        return send();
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
        store.setUpload('failed', undefined, PHOTO_QUOTA_CODE, retryAt(error));
      } else if (error instanceof RateLimitError) {
        store.setUpload('failed', undefined, PHOTO_PACE_CODE, retryAt(error));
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
