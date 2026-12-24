import { create } from 'zustand';
import type {
  ClaimedRegion,
  CreateSpotRequest,
  LegalStatus,
  ParkingContext,
  SpotVehicleType,
  ViolationReason,
} from '@parkio/types';
import {
  deleteAppOwnedDraftPhoto,
  deleteDraftPhoto,
  draftPhotoExists,
} from '@/features/share/prepareImage';
import { createIdempotencyKey } from '@parkio/api-client';
import { haversineMeters } from '@parkio/geo';
import { readJson, removeJson, writeJson } from '@/services/jsonStore';

/**
 * Share-flow draft — the wizard's single source of truth, persisted across
 * cold starts (brief §12.5.10: "Yarım kalan paylaşımın var — devam et / sil").
 *
 * Transient upload mechanics (progress %, abort controller) live in the upload
 * hook; only durable results (mediaId, photo file copied into the document
 * dir) are stored here.
 */
export type ShareStep = 'photo' | 'location' | 'details' | 'review';

export const SHARE_STEPS: ShareStep[] = ['photo', 'location', 'details', 'review'];

export type UploadPhase =
  | 'idle'
  | 'preparing'
  | 'uploading'
  | 'scanning'
  | 'ready'
  | 'failed'
  | 'offline'
  /** The user cancelled the upload; it starts again only on an explicit retry. */
  | 'cancelled'
  /** This user already uploaded the same picture under another key; a retry cannot succeed. */
  | 'duplicate';

/** Error codes that mean this picture was used before: only another picture can go on. */
export const PHOTO_ALREADY_USED_CODES: readonly string[] = ['DUPLICATE_MEDIA', 'MEDIA_ALREADY_USED'];

/**
 * Codes by which media-service refuses the picture itself. A retry of the same picture gets the
 * same answer; any other failure (in progress, key conflict, auth, server) keeps the retry.
 */
export const PHOTO_REFUSED_CODES: readonly string[] = [
  'EMPTY_FILE',
  'FILE_TOO_LARGE',
  'IMAGE_TOO_SMALL',
  'INVALID_CLAIMED_REGION',
  'INVALID_IMAGE',
  'MEDIA_INFECTED',
  'PROGRESSIVE_IMAGE_TOO_LARGE',
  'UNSUPPORTED_MEDIA_TYPE',
];

/**
 * The account reached its daily photo limit: any new picture is refused until the time the
 * answer's Retry-After gives, so the step says when instead of asking for another picture.
 */
export const PHOTO_QUOTA_CODE = 'MEDIA_QUOTA_EXCEEDED';

/** Too many attempts in a short time, whatever became of them; it passes like the daily limit, only sooner. */
export const PHOTO_PACE_CODE = 'RATE_LIMITED';

/** The server refused the picture itself, so that only another one can go on; at a limit a retry later does. */
export function isPhotoRefused(errorCode: string | null): boolean {
  return errorCode !== null && errorCode !== PHOTO_QUOTA_CODE && errorCode !== PHOTO_PACE_CODE;
}

export interface DraftPhoto {
  /** Local uri of the prepared (resized/compressed) JPEG, inside the app sandbox. */
  uri: string;
  width: number;
  height: number;
  /** Monotonic identity for preview cache busting and race-safe hydration. */
  revision?: number;
  /** When the driver took or chose it. Absent only until a draft of an older version is read. */
  chosenAt?: string;
  /** Optional legacy annotation; not required for upload or continue. */
  claimedRegion?: ClaimedRegion | null;
  /**
   * Idempotency key of this photo's upload. Saved with the draft so an upload whose answer was
   * lost (app killed) is replayed by the server after a restart instead of refused as a duplicate.
   */
  uploadKey?: string;
}

/**
 * A place is shared as free now, and parking-service publishes none that is older than this. It
 * counts from the create, so only the phone knows that the picture itself is older (MB-5).
 */
const PHOTO_MAX_AGE_MS = 30 * 60_000;

export function isDraftPhotoTooOld(photo: DraftPhoto | null, graceMs = 0): boolean {
  const chosenAt = Date.parse(photo?.chosenAt ?? '');
  return Number.isFinite(chosenAt) && Date.now() - chosenAt > PHOTO_MAX_AGE_MS + graceMs;
}

/** What placed the pin: the phone's fix, a drag of the map, a picked address, or the parking that just ended. */
export type PinSource = 'gps' | 'manual' | 'address' | 'just-left';

/** The app put the pin there by itself, for the moment of the photo: no correction by hand. */
const placedByApp = (source: PinSource | null | undefined) => source === 'gps' || source === 'just-left';

export interface DraftLocation {
  latitude: number;
  longitude: number;
}

interface PersistedDraft {
  step: ShareStep;
  photo: DraftPhoto | null;
  photoRevision: number;
  mediaId: string | null;
  /** The server refused this photo as used before; kept so a resumed draft does not offer it again. */
  photoAlreadyUsed?: boolean;
  location: DraftLocation | null;
  gpsAccuracy: number | null;
  manualLocationEdited: boolean;
  /** Absent in drafts saved before it existed. */
  pinSource?: PinSource | null;
  /** With the source 'just-left': when the driver left that place. */
  leftAt?: number | null;
  addressText: string;
  /**
   * Where the picked suggestion that filled `addressText` lies; null for a typed address.
   * Absent in drafts saved before it existed.
   */
  addressPlace?: DraftLocation | null;
  description: string;
  vehicleTypes: SpotVehicleType[];
  parkingContext: ParkingContext;
  legalStatus: LegalStatus | null;
  violationReasons: ViolationReason[];
  /**
   * The idempotency key of each request body this draft has sent (#719): the server replays a
   * create whose answer was lost, on a plain retry, after an edit that was taken back, and after a
   * restart of the app. An edited body has its own key, so it is never refused as a conflict.
   * Absent in drafts saved before it existed.
   */
  publishKeys?: Record<string, string>;
  savedAt: string;
}

interface ShareDraftState extends Omit<PersistedDraft, 'savedAt'> {
  hydrated: boolean;
  /** True when a persisted draft with real content was found on cold start. */
  resumableDraft: boolean;
  /**
   * Monotonic session generation. Bumped on reset/cancel so late async
   * camera/gallery/persist work cannot revive a cancelled flow.
   */
  generation: number;
  uploadPhase: UploadPhase;
  uploadProgress: number;
  /** The code by which the picture itself was refused (phase 'failed'); null for any other failure. */
  uploadErrorCode: string | null;
  /** Device time from which a refused upload may succeed (daily limit), when the server said. */
  uploadRetryAt: number | null;

  hydrate: () => Promise<void>;
  setStep: (step: ShareStep) => void;
  setPhoto: (photo: DraftPhoto) => void;
  setClaimedRegion: (claimedRegion: ClaimedRegion | null) => void;
  clearPhoto: () => void;
  setUpload: (phase: UploadPhase, progress?: number, errorCode?: string | null, retryAt?: number | null) => void;
  /** The photo is too old to say that the place is free: back to the photo step for a new one. */
  dropOldPhoto: () => void;
  /** The server refused the uploaded picture as used before: back to the photo step for another. */
  markPhotoAlreadyUsed: () => void;
  /**
   * The server no longer has the uploaded picture: the draft's own copy is uploaded again. False
   * when the phone has no copy either; the draft is then back at the photo step.
   */
  uploadPhotoAgain: () => boolean;
  setUploadKey: (uploadKey: string) => void;
  setMediaId: (mediaId: string | null) => void;
  /**
   * `source` defaults to 'manual' for a manual move and to 'gps' otherwise. `accuracy` is that of
   * the fix that places the pin; without one the draft says nothing about its accuracy. `leftAt`
   * belongs to 'just-left'.
   */
  setLocation: (
    location: DraftLocation,
    options?: { manual?: boolean; source?: PinSource; accuracy?: number | null; leftAt?: number },
  ) => void;
  /** Typed address text: it describes the pin wherever the user puts it. */
  setAddressText: (addressText: string) => void;
  /** A picked place suggestion: its text and the pin move to it together. */
  pickAddress: (addressText: string, place: DraftLocation) => void;
  setDescription: (description: string) => void;
  toggleVehicleType: (vehicleType: SpotVehicleType) => void;
  setParkingContext: (parkingContext: ParkingContext) => void;
  setLegalStatus: (legalStatus: LegalStatus) => void;
  toggleViolationReason: (reason: ViolationReason) => void;
  /** The key under which this draft sends this request body. */
  publishKeyFor: (request: CreateSpotRequest) => string;
  dismissResume: () => void;
  /** Clears in-memory + persisted draft and deletes the local draft photo file. */
  reset: () => void;
  /**
   * Confirmed cancel: bump generation, clear memory + disk, delete app-owned
   * draft photo. Safe to call repeatedly.
   */
  cancelAndClear: () => Promise<void>;
  /** True when `generation` still matches the caller's captured value. */
  isGenerationCurrent: (generation: number) => boolean;
}

const STORE_KEY = 'share-draft';

const EMPTY: Omit<
  PersistedDraft,
  'savedAt'
> = {
  step: 'photo',
  photo: null,
  photoRevision: 0,
  mediaId: null,
  photoAlreadyUsed: false,
  location: null,
  gpsAccuracy: null,
  manualLocationEdited: false,
  pinSource: null,
  leftAt: null,
  addressText: '',
  addressPlace: null,
  description: '',
  vehicleTypes: [],
  parkingContext: 'STREET_PARKING',
  legalStatus: null,
  violationReasons: [],
  publishKeys: {},
};

/** A pin this close to a picked place is still described by its address (an entrance, a corner). */
const ADDRESS_PLACE_RADIUS_M = 50;

function leavesAddressPlace(place: DraftLocation | null | undefined, pin: DraftLocation): boolean {
  if (!place) {
    return false;
  }
  return (
    haversineMeters(
      { lat: place.latitude, lng: place.longitude },
      { lat: pin.latitude, lng: pin.longitude },
    ) > ADDRESS_PLACE_RADIUS_M
  );
}

function hasContent(draft: Pick<PersistedDraft, 'photo' | 'description' | 'addressText'>): boolean {
  return Boolean(draft.photo || draft.description.trim() || draft.addressText.trim());
}

/** Drafts older than 24h are stale — the spot moment is long gone. */
function isFresh(savedAt: string): boolean {
  const saved = Date.parse(savedAt);
  return Number.isFinite(saved) && Date.now() - saved < 24 * 3_600_000;
}

function persist(state: ShareDraftState): void {
  const generation = state.generation;
  const snapshot: PersistedDraft = {
    step: state.step,
    photo: state.photo,
    photoRevision: state.photoRevision,
    mediaId: state.mediaId,
    photoAlreadyUsed: state.photoAlreadyUsed,
    location: state.location,
    gpsAccuracy: state.gpsAccuracy,
    manualLocationEdited: state.manualLocationEdited,
    pinSource: state.pinSource,
    leftAt: state.leftAt,
    addressText: state.addressText,
    addressPlace: state.addressPlace,
    description: state.description,
    vehicleTypes: state.vehicleTypes,
    parkingContext: state.parkingContext,
    legalStatus: state.legalStatus,
    violationReasons: state.violationReasons,
    publishKeys: state.publishKeys,
    savedAt: new Date().toISOString(),
  };
  void (async () => {
    if (hasContent(snapshot)) {
      await writeJson(STORE_KEY, snapshot);
    } else {
      await removeJson(STORE_KEY);
    }
    // If the flow was cancelled after this write started, undo persistence.
    if (useShareDraftStore.getState().generation !== generation) {
      await removeJson(STORE_KEY);
    }
  })();
}

function clearInMemory(set: (partial: Partial<ShareDraftState>) => void, generation: number): void {
  set({
    ...EMPTY,
    hydrated: true,
    resumableDraft: false,
    generation,
    uploadPhase: 'idle',
    uploadProgress: 0,
    uploadErrorCode: null,
    uploadRetryAt: null,
  });
}

export const useShareDraftStore = create<ShareDraftState>((set, get) => {
  const update = (partial: Partial<ShareDraftState>) => {
    set(partial);
    persist(get());
  };

  return {
    ...EMPTY,
    hydrated: false,
    resumableDraft: false,
    generation: 0,
    uploadPhase: 'idle',
    uploadProgress: 0,
    uploadErrorCode: null,
    uploadRetryAt: null,

    hydrate: async () => {
      const revisionAtStart = get().photoRevision;
      const stored = await readJson<PersistedDraft>(STORE_KEY);
      if (get().photoRevision !== revisionAtStart) {
        set({ hydrated: true });
        return;
      }
      if (stored && hasContent(stored) && isFresh(stored.savedAt)) {
        let photo = stored.photo;
        let step = stored.step;
        const photoRevision = stored.photoRevision ?? photo?.revision ?? 0;
        // Missing local image: drop the photo and fall back to the photo step.
        if (photo && !draftPhotoExists(photo.uri)) {
          console.warn('[share] draft photo missing on hydrate; clearing photo');
          photo = null;
          step = 'photo';
        }
        const recovered: PersistedDraft = {
          ...stored,
          photo,
          step,
          photoRevision,
        };
        if (!hasContent(recovered)) {
          void removeJson(STORE_KEY);
          deleteDraftPhoto();
          set({ hydrated: true });
          return;
        }
        set({
          ...recovered,
          photo: photo
            ? {
                ...photo,
                revision: photo.revision ?? photoRevision,
                // A draft from before `chosenAt`: its photo is at least as old as the last save.
                chosenAt: photo.chosenAt ?? recovered.savedAt,
              }
            : null,
          hydrated: true,
          resumableDraft: true,
          uploadPhase:
            recovered.photo && recovered.photoAlreadyUsed
              ? 'duplicate'
              : recovered.mediaId && recovered.photo
                ? 'ready'
                : 'idle',
          uploadProgress: recovered.mediaId && recovered.photo ? 1 : 0,
          mediaId: recovered.photo ? recovered.mediaId : null,
        });
      } else {
        if (stored) {
          void removeJson(STORE_KEY);
          deleteDraftPhoto();
        }
        set({ hydrated: true });
      }
    },

    setStep: (step) => update({ step }),

    setPhoto: (photo) => {
      const { photo: previous, pinSource, leftAt } = get();
      if (previous?.uri && previous.uri !== photo.uri) {
        deleteAppOwnedDraftPhoto(previous.uri);
      }
      const photoRevision = get().photoRevision + 1;
      update({
        // Always clear region on photo replace — never carry over the previous box.
        photo: {
          uri: photo.uri,
          width: photo.width,
          height: photo.height,
          revision: photoRevision,
          chosenAt: new Date().toISOString(),
          claimedRegion: null,
        },
        photoRevision,
        mediaId: null,
        photoAlreadyUsed: false,
        uploadPhase: 'idle',
        uploadProgress: 0,
        uploadErrorCode: null,
        // This pin was there before the photo: one taken much later shows another place.
        ...(pinSource === 'just-left' && Date.now() - (leftAt ?? 0) > PHOTO_MAX_AGE_MS
          ? { location: null, gpsAccuracy: null }
          : {}),
      });
    },

    setClaimedRegion: (claimedRegion) => {
      const current = get().photo;
      if (!current) {
        return;
      }
      const { uploadKey: _previousKey, ...unkeyed } = current;
      update({
        // Another region is another request: the old key would be refused as a mismatch.
        photo: { ...unkeyed, claimedRegion },
        mediaId: null,
        uploadPhase: 'idle',
        uploadProgress: 0,
        uploadErrorCode: null,
      });
    },

    clearPhoto: () =>
      update({
        photo: null,
        mediaId: null,
        photoAlreadyUsed: false,
        uploadPhase: 'idle',
        uploadProgress: 0,
        uploadErrorCode: null,
      }),

    setUpload: (uploadPhase, uploadProgress, errorCode, retryAt) => {
      const next = {
        uploadPhase,
        uploadProgress: uploadProgress ?? get().uploadProgress,
        uploadErrorCode: errorCode ?? null,
        uploadRetryAt: retryAt ?? null,
      };
      if (uploadPhase === 'duplicate') {
        // Saved with the draft: a resumed draft must not upload and offer this photo again.
        update({ ...next, photoAlreadyUsed: true });
      } else {
        set(next);
      }
    },

    dropOldPhoto: () => {
      const { photo, pinSource } = get();
      if (photo) {
        deleteAppOwnedDraftPhoto(photo.uri);
      }
      update({
        photo: null,
        mediaId: null,
        photoAlreadyUsed: false,
        uploadPhase: 'idle',
        uploadProgress: 0,
        uploadErrorCode: null,
        step: 'photo',
        // What the app placed is as old as the photo; a pin placed by hand is the driver's own word.
        ...(placedByApp(pinSource) ? { location: null, gpsAccuracy: null } : {}),
      });
    },

    markPhotoAlreadyUsed: () =>
      update({
        mediaId: null,
        photoAlreadyUsed: true,
        uploadPhase: 'duplicate',
        uploadProgress: 0,
        uploadErrorCode: null,
        step: 'photo',
      }),

    uploadPhotoAgain: () => {
      const current = get().photo;
      const upload = { mediaId: null, uploadPhase: 'idle' as const, uploadProgress: 0, uploadErrorCode: null };
      if (!current || !draftPhotoExists(current.uri)) {
        update({ ...upload, photo: null, step: 'photo' });
        return false;
      }
      // Under its old key the server would replay the first upload's answer: the lost picture.
      const { uploadKey: _spentKey, ...unkeyed } = current;
      update({ ...upload, photo: unkeyed });
      return true;
    },

    setUploadKey: (uploadKey) => {
      const current = get().photo;
      if (current) {
        update({ photo: { ...current, uploadKey } });
      }
    },

    setMediaId: (mediaId) => update({ mediaId }),

    setLocation: (location, options) =>
      update({
        // The address of a picked place no longer describes a pin moved away from it; there is
        // no reverse lookup here, so it is cleared as for a share that starts on GPS.
        ...(leavesAddressPlace(get().addressPlace, location) ? { addressText: '', addressPlace: null } : {}),
        location,
        // A pin put back on the phone's fix is no longer corrected by hand.
        manualLocationEdited: options?.manual ? true : placedByApp(options?.source) ? false : get().manualLocationEdited,
        pinSource: options?.source ?? (options?.manual ? 'manual' : 'gps'),
        gpsAccuracy: options?.accuracy ?? null,
        leftAt: options?.leftAt ?? null,
      }),

    setAddressText: (addressText) => update({ addressText, addressPlace: null }),

    pickAddress: (addressText, place) =>
      update({
        addressText,
        addressPlace: place,
        location: place,
        manualLocationEdited: true,
        pinSource: 'address',
        gpsAccuracy: null,
      }),

    setDescription: (description) => update({ description }),

    toggleVehicleType: (vehicleType) => {
      const current = get().vehicleTypes;
      // "ANY" is exclusive: picking it clears the rest; picking a concrete
      // type clears "ANY".
      let next: SpotVehicleType[];
      if (vehicleType === 'ANY') {
        next = current.includes('ANY') ? [] : ['ANY'];
      } else {
        const without = current.filter((v) => v !== 'ANY');
        next = without.includes(vehicleType)
          ? without.filter((v) => v !== vehicleType)
          : [...without, vehicleType];
      }
      update({ vehicleTypes: next });
    },

    setParkingContext: (parkingContext) => update({ parkingContext }),

    setLegalStatus: (legalStatus) => update({ legalStatus }),

    toggleViolationReason: (reason) => {
      const current = get().violationReasons;
      update({
        violationReasons: current.includes(reason)
          ? current.filter((r) => r !== reason)
          : [...current, reason],
      });
    },

    publishKeyFor: (request) => {
      const keys = get().publishKeys ?? {};
      const body = JSON.stringify(request);
      const known = keys[body];
      if (known !== undefined) return known;
      const key = createIdempotencyKey();
      update({ publishKeys: { ...keys, [body]: key } });
      return key;
    },

    dismissResume: () => set({ resumableDraft: false }),

    isGenerationCurrent: (generation) => get().generation === generation,

    reset: () => {
      const generation = get().generation + 1;
      clearInMemory(set, generation);
      void removeJson(STORE_KEY);
      deleteDraftPhoto();
    },

    cancelAndClear: async () => {
      const generation = get().generation + 1;
      clearInMemory(set, generation);
      deleteDraftPhoto();
      await removeJson(STORE_KEY);
      // Belt-and-suspenders against a racing autosave write.
      await removeJson(STORE_KEY);
    },
  };
});
