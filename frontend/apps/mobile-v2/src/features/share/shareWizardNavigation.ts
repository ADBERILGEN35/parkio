import {
  SHARE_STEPS,
  type DraftPhoto,
  type ShareStep,
  type UploadPhase,
} from '@/features/share/state/shareDraftStore';

/** Previous wizard step, or `null` when already on the first step (`photo`). */
export function previousShareStep(step: ShareStep): ShareStep | null {
  const index = SHARE_STEPS.indexOf(step);
  if (index <= 0) {
    return null;
  }
  return SHARE_STEPS[index - 1] ?? null;
}

export function isFirstShareStep(step: ShareStep): boolean {
  return SHARE_STEPS.indexOf(step) <= 0;
}

/**
 * Whether the photo step may continue: a photo is chosen and its upload has neither failed nor
 * been cancelled. A cancelled upload starts again only on an explicit retry (#676), so going on
 * would reach Review with nothing uploading. A duplicate needs another photo. The claimed region
 * stays optional.
 */
export function canContinueFromPhoto(photo: DraftPhoto | null, uploadPhase: UploadPhase): boolean {
  return (
    photo !== null &&
    uploadPhase !== 'failed' &&
    uploadPhase !== 'cancelled' &&
    uploadPhase !== 'duplicate'
  );
}

export type ShareBackDecision =
  | { type: 'step'; step: ShareStep }
  | { type: 'confirm-cancel' };

/**
 * Pure back decision for the in-wizard flow. Does not navigate or mutate state.
 * Camera is a nested route outside SHARE_STEPS and is handled separately.
 */
export function decideShareBack(step: ShareStep): ShareBackDecision {
  const previous = previousShareStep(step);
  if (previous) {
    return { type: 'step', step: previous };
  }
  return { type: 'confirm-cancel' };
}
