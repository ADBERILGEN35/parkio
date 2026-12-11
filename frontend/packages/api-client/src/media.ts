import type { AxiosInstance, AxiosProgressEvent, GenericAbortSignal } from 'axios';
import {
  MEDIA_VARIANTS,
  type ClaimedRegion,
  type MediaAccessUrl,
  type MediaVariant,
  type UploadMediaResponse,
} from '@parkio/types';
import { IDEMPOTENCY_HEADER } from './idempotency';
import { withUuidPathId } from './pathId';
import type { RequestOptions } from './request-options';

/** Options of the photo link calls. */
export type MediaAccessUrlOptions = RequestOptions & {
  /** Asks for this copy; left out, the server answers the original. */
  variant?: MediaVariant;
};

/** The `variant` query parameter, sent only when a known copy was asked for. */
export function mediaVariantParams(
  variant: MediaVariant | undefined,
): { params?: { variant: MediaVariant } } {
  return variant !== undefined && (MEDIA_VARIANTS as readonly string[]).includes(variant)
    ? { params: { variant } }
    : {};
}

/**
 * React Native multipart descriptor. RN's `FormData` accepts a
 * `{ uri, name, type }` object in place of a web `File`/`Blob`; the native
 * networking layer streams the file at `uri` without ever loading the bytes
 * into JS memory. Web continues to pass a real `File`.
 */
export interface MediaFilePart {
  uri: string;
  name: string;
  type: string;
}

export type UploadMediaFile = File | MediaFilePart;

/** Per-call upload controls. Both platforms share the same implementation. */
export interface UploadMediaOptions {
  /** AbortController signal — abort it to cancel an in-flight upload. */
  signal?: GenericAbortSignal;
  /** Progress callback driven by the XHR upload events (bytes loaded / total). */
  onUploadProgress?: (event: AxiosProgressEvent) => void;
  /** Optional claimed parking region annotation (normalized [0,1]). */
  claimedRegion?: ClaimedRegion | null;
}

export function createMediaApi(client: AxiosInstance) {
  return {
    uploadMedia(
      file: UploadMediaFile,
      idempotencyKey: string,
      options?: UploadMediaOptions,
    ): Promise<UploadMediaResponse> {
      const form = new FormData();
      // Web passes a DOM `File`; React Native passes a `{ uri, name, type }`
      // part. `FormData` accepts both at runtime, but the RN shape is not
      // assignable to the DOM `FormData` typings — cast at this single boundary.
      form.append('file', file as unknown as Blob);
      const region = options?.claimedRegion;
      if (region) {
        form.append('claimedRegionX', String(region.x));
        form.append('claimedRegionY', String(region.y));
        form.append('claimedRegionWidth', String(region.width));
        form.append('claimedRegionHeight', String(region.height));
      }
      return client
        .post<UploadMediaResponse>('/media/upload', form, {
          headers: {
            [IDEMPOTENCY_HEADER]: idempotencyKey,
            'Content-Type': 'multipart/form-data',
          },
          signal: options?.signal,
          onUploadProgress: options?.onUploadProgress,
          // XMLHttpRequest wherever there is one (browsers, React Native): fetch reports no upload
          // progress. Node, which has none, sends it with its http module.
          adapter: ['xhr', 'http'],
          // Multipart uploads of multi-MB photos on slow cellular links can
          // legitimately outlive the client's default 30s timeout — give them
          // their own budget instead of failing a healthy transfer mid-flight.
          timeout: 120_000,
        })
        .then((r) => r.data);
    },

    /**
     * Short-lived signed URL for a medium (`GET /media/{mediaId}/access-url`); URLs expire, so do
     * not cache them long. A media-service older than small copies ignores `variant` and answers
     * the original: read the answer with `effectiveMediaVariant`.
     */
    getMediaAccessUrl(mediaId: string, options?: MediaAccessUrlOptions): Promise<MediaAccessUrl> {
      return withUuidPathId(mediaId, 'mediaId', (id) =>
        client
          .get<MediaAccessUrl>(`/media/${id}/access-url`, {
            signal: options?.signal,
            ...mediaVariantParams(options?.variant),
          })
          .then((r) => r.data),
      );
    },
  };
}

export type MediaApi = ReturnType<typeof createMediaApi>;
