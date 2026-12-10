import { z } from 'zod';

// Mirrors media-service parkio.media settings (allowed-content-types / max-file-size).
// No WebP: media-service cannot decode it, so it is refused here before any upload.
export const ALLOWED_IMAGE_TYPES = ['image/jpeg', 'image/png'] as const;
export const MEDIA_MAX_FILE_SIZE_BYTES = 10 * 1024 * 1024; // 10MB

export function isAllowedImageType(type: string): boolean {
  return ALLOWED_IMAGE_TYPES.includes(type as (typeof ALLOWED_IMAGE_TYPES)[number]);
}

/**
 * The shorter side a spot photo needs, in pixels: media-service refuses a smaller one with 422
 * IMAGE_TOO_SMALL. Mirrors the media-service default; check before uploading.
 */
export const MEDIA_MIN_SHORT_SIDE_PX = 480;

/** Whether an image of `width` x `height` pixels is large enough to upload as a spot photo. */
export function meetsMinimumPhotoSize(width: number, height: number): boolean {
  return Number.isFinite(width) && Number.isFinite(height) && Math.min(width, height) >= MEDIA_MIN_SHORT_SIDE_PX;
}

export const mediaUploadSchema = z.object({
  file: z
    .instanceof(File)
    .refine((f) => f.size > 0, 'Choose a photo to upload')
    .refine((f) => isAllowedImageType(f.type), {
      message: 'Only JPEG and PNG images are allowed',
    })
    .refine((f) => f.size <= MEDIA_MAX_FILE_SIZE_BYTES, 'Photo must be at most 10MB'),
});

export type MediaUploadFormValues = z.infer<typeof mediaUploadSchema>;
