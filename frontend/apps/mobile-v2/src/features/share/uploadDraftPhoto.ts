import { File } from 'expo-file-system';
import {
  IDEMPOTENCY_HEADER,
  createIdempotencyKey,
  type MediaFilePart,
  type UploadMediaOptions,
} from '@parkio/api-client';
import type { UploadMediaResponse } from '@parkio/types';
import { apiClient } from '@/services/api';

/** Thrown before sending when the prepared photo file has no content. */
export class EmptyDraftPhotoError extends Error {
  constructor() {
    super('draft-photo-empty');
    this.name = 'EmptyDraftPhotoError';
  }
}

const SAFE_FILE_NAME = /^[A-Za-z0-9._-]{1,64}$/;
const SAFE_CONTENT_TYPE = /^image\/[a-z0-9.+-]{1,32}$/;

/** Encodes header text; callers pass ASCII only (field names, numbers and the checked values). */
function ascii(text: string): Uint8Array {
  const out = new Uint8Array(text.length);
  for (let i = 0; i < text.length; i += 1) {
    out[i] = text.charCodeAt(i) & 0xff;
  }
  return out;
}

function concat(chunks: Uint8Array[]): ArrayBuffer {
  const total = chunks.reduce((sum, chunk) => sum + chunk.byteLength, 0);
  const out = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    out.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return out.buffer;
}

/**
 * Uploads the prepared draft photo as an in-memory multipart body.
 *
 * Reading the bytes first lets an empty file be caught on the phone, and a byte body is written
 * again in full if the networking layer repeats the request. The prepared photo is at most
 * 1600 px on its longer side, so holding it in memory is cheap.
 */
export async function uploadDraftPhoto(
  file: MediaFilePart,
  idempotencyKey: string,
  options?: UploadMediaOptions,
): Promise<UploadMediaResponse> {
  // Both go into the part header as they are: only plain tokens are accepted.
  if (!SAFE_FILE_NAME.test(file.name) || !SAFE_CONTENT_TYPE.test(file.type)) {
    throw new Error('draft-photo-part-invalid');
  }
  const photo = new Uint8Array(await new File(file.uri).arrayBuffer());
  if (photo.byteLength === 0) {
    throw new EmptyDraftPhotoError();
  }
  const boundary = `parkio-${createIdempotencyKey()}`;
  const chunks: Uint8Array[] = [
    ascii(
      `--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="${file.name}"\r\n` +
        `Content-Type: ${file.type}\r\n\r\n`,
    ),
    photo,
    ascii('\r\n'),
  ];
  const region = options?.claimedRegion;
  if (region) {
    const fields: [string, number][] = [
      ['claimedRegionX', region.x],
      ['claimedRegionY', region.y],
      ['claimedRegionWidth', region.width],
      ['claimedRegionHeight', region.height],
    ];
    for (const [name, value] of fields) {
      chunks.push(
        ascii(`--${boundary}\r\nContent-Disposition: form-data; name="${name}"\r\n\r\n${String(value)}\r\n`),
      );
    }
  }
  chunks.push(ascii(`--${boundary}--\r\n`));

  const response = await apiClient.post<UploadMediaResponse>('/media/upload', concat(chunks), {
    headers: {
      [IDEMPOTENCY_HEADER]: idempotencyKey,
      'Content-Type': `multipart/form-data; boundary=${boundary}`,
    },
    signal: options?.signal,
    onUploadProgress: options?.onUploadProgress,
    // Same budget as the shared media client: a photo on a slow link can outlive the 30 s default.
    timeout: 120_000,
  });
  return response.data;
}
