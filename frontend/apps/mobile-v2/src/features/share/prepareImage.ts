import { ImageManipulator, SaveFormat } from 'expo-image-manipulator';
import { Directory, File, Paths } from 'expo-file-system';
import { MEDIA_MIN_SHORT_SIDE_PX, meetsMinimumPhotoSize } from '@parkio/validation';
import { PhotoTooSmallError } from './photoTooSmall';
import type { DraftPhoto } from './state/shareDraftStore';

/** Longest edge after preparation — plenty for AI validation + display. */
const MAX_EDGE = 1600;
const JPEG_QUALITY = 0.75;

const DRAFT_DIR = 'parkio-store';
const LEGACY_DRAFT_PHOTO = 'draft-photo.jpg';
const DRAFT_PHOTO_PREFIX = 'draft-photo-';

let draftCopySeq = 0;

/**
 * Prepare a captured/picked image for upload: downscale to ≤1600px, re-encode
 * as JPEG (which also drops EXIF client-side — the server strips it again,
 * defense in depth), then copy into the document dir so a persisted draft
 * survives cache eviction and cold starts. A wide panorama is reduced less, so that its shorter
 * side stays large enough for the server; a photo that is too small as taken is refused with
 * {@link PhotoTooSmallError} before anything is uploaded.
 *
 * Each prepared image gets a unique durable filename so React Native Image does
 * not reuse a cached bitmap when the user replaces the photo.
 */
export async function prepareImage(input: {
  uri: string;
  width?: number;
  height?: number;
}): Promise<Omit<DraftPhoto, 'revision'>> {
  // The size the camera or picker reports can be missing or taken before orientation, so the
  // decoded image is measured: only its longer side is limited, and a small photo is never enlarged.
  const decoded = await ImageManipulator.manipulate(input.uri).renderAsync();
  let resized: typeof decoded | null = null;
  try {
    if (!meetsMinimumPhotoSize(decoded.width, decoded.height)) {
      throw new PhotoTooSmallError(decoded.width, decoded.height);
    }
    const target = reducedSize(decoded.width, decoded.height);
    if (target) {
      resized = await ImageManipulator.manipulate(decoded).resize(target).renderAsync();
    }
    const output = resized ?? decoded;
    const saved = await output.saveAsync({ compress: JPEG_QUALITY, format: SaveFormat.JPEG });
    const durable = await persistDraftCopy(saved.uri);
    return { uri: durable ?? saved.uri, width: saved.width, height: saved.height };
  } finally {
    resized?.release();
    decoded.release();
  }
}

/** The one side to resize to (the other follows), or null when the photo is small enough already. */
function reducedSize(width: number, height: number): { width: number } | { height: number } | null {
  const portrait = height > width;
  const longSide = Math.max(width, height);
  const shortSide = Math.min(width, height);
  if (longSide <= MAX_EDGE) {
    return null;
  }
  // The platform rounds the side that follows down, so it must land above the minimum, not on it.
  if ((shortSide * MAX_EDGE) / longSide > MEDIA_MIN_SHORT_SIDE_PX + 1) {
    return portrait ? { height: MAX_EDGE } : { width: MAX_EDGE };
  }
  if (shortSide === MEDIA_MIN_SHORT_SIDE_PX) {
    return null;
  }
  return portrait ? { width: MEDIA_MIN_SHORT_SIDE_PX } : { height: MEDIA_MIN_SHORT_SIDE_PX };
}

function nextDraftPhotoFileName(): string {
  draftCopySeq += 1;
  return `${DRAFT_PHOTO_PREFIX}${draftCopySeq}-${Date.now()}.jpg`;
}

/** Copy the prepared JPEG into the document dir; resolves with the durable uri once it is written. */
async function persistDraftCopy(sourceUri: string): Promise<string | null> {
  let destination: File | null = null;
  try {
    const dir = new Directory(Paths.document, DRAFT_DIR);
    if (!dir.exists) {
      dir.create({ intermediates: true });
    }
    destination = new File(Paths.document, DRAFT_DIR, nextDraftPhotoFileName());
    // copy() runs on a native background thread: the destination exists, still empty, before the
    // promise resolves. Handing its uri out earlier let the upload read zero bytes.
    await new File(sourceUri).copy(destination);
    return destination.uri;
  } catch (error) {
    console.warn('[share] persisting draft photo failed (using cache uri)', error);
    try {
      if (destination?.exists) {
        destination.delete();
      }
    } catch {
      // Unreferenced; a discarded or published draft removes it with the rest.
    }
    return null;
  }
}

/** Remove one app-owned draft photo file when safe. */
export function deleteAppOwnedDraftPhoto(uri: string | null | undefined): void {
  if (!isAppOwnedDraftPhotoUri(uri)) {
    return;
  }
  try {
    const file = new File(uri!);
    if (file.exists) {
      file.delete();
    }
  } catch (error) {
    console.warn('[share] deleteAppOwnedDraftPhoto failed', error);
  }
}

/** Remove all persisted draft photos (draft discarded or published). */
export function deleteDraftPhoto(): void {
  try {
    const dir = new Directory(Paths.document, DRAFT_DIR);
    if (!dir.exists) {
      return;
    }
    for (const entry of dir.list()) {
      const name = entry.uri.split('/').pop() ?? '';
      if (
        name === LEGACY_DRAFT_PHOTO ||
        (name.startsWith(DRAFT_PHOTO_PREFIX) && name.endsWith('.jpg'))
      ) {
        entry.delete();
      }
    }
  } catch (error) {
    console.warn('[share] deleteDraftPhoto failed', error);
  }
}

/**
 * True only for the app-owned draft copy under the document directory.
 * User gallery/camera cache URIs must never be deleted by cancel/reset.
 */
export function isAppOwnedDraftPhotoUri(uri: string | null | undefined): boolean {
  if (!uri) {
    return false;
  }
  const name = uri.split('/').pop() ?? '';
  if (name === LEGACY_DRAFT_PHOTO) {
    return uri.includes(`/${DRAFT_DIR}/`);
  }
  return name.startsWith(DRAFT_PHOTO_PREFIX) && name.endsWith('.jpg') && uri.includes(`/${DRAFT_DIR}/`);
}

/** True when a draft photo uri still resolves to a readable local file. */
export function draftPhotoExists(uri: string | null | undefined): boolean {
  if (!uri) {
    return false;
  }
  try {
    return new File(uri).exists;
  } catch (error) {
    console.warn('[share] draftPhotoExists check failed', error);
    return false;
  }
}

/** Test-only reset for deterministic draft filenames. */
export function resetDraftPhotoCopySeq(): void {
  draftCopySeq = 0;
}
