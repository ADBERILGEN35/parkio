import { zodResolver } from '@hookform/resolvers/zod';
import {
  PARKING_CONTEXTS,
  LEGAL_STATUSES,
  SPOT_VEHICLE_TYPES,
  VIOLATION_REASONS,
  type CreateSpotRequest,
  type LegalStatus,
  type Spot,
  type SpotVehicleType,
  type UploadMediaResponse,
} from '@parkio/types';
import {
  CancellationError,
  createIdempotencyKey,
  isParkioApiError,
  isParkioSdkError,
  type ParkioApiError,
} from '@parkio/api-client';
import {
  Button,
  Icon,
  Input,
  LoadingState,
  SoftBadge,
  StatusBadge,
  Surface,
  cn,
  type BadgeTone,
} from '@parkio/ui';
import {
  ALLOWED_IMAGE_TYPES,
  isAllowedImageType,
  meetsMinimumPhotoSize,
  type CreateSpotFormValues,
} from '@parkio/validation';
import { useQueryClient } from '@tanstack/react-query';
import {
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
  type ChangeEvent,
  type ComponentProps,
  type DragEvent,
  type ReactNode,
  type RefObject,
} from 'react';
import { useForm, type DefaultValues, type UseFormRegisterReturn } from 'react-hook-form';
import i18n from 'i18next';
import { useTranslation } from 'react-i18next';
import { Link, useLocation, useNavigate } from 'react-router-dom';
import { useParkioSdk } from '@/app/AppRuntimeContext';
import { useAuthStoreApi } from '@/auth/store';
import { ConfirmDialog } from '@/components/ConfirmDialog';
import { ErrorMessage } from '@/components/ErrorMessage';
import { FriendlyApiErrorMessage } from '@/components/FriendlyApiErrorMessage';
import { LazyMapPicker as MapPicker } from '@/components/map/lazyMaps';
import { PlaceSearch } from '@/components/map/PlaceSearch';
import { isFocusLost, moveLostFocus } from '@/components/routeFocus';
import { useUnsavedChangesGuard } from '@/hooks/useUnsavedChangesGuard';
import { enumLabel, formatFileSize, vehicleFitCaption } from '@/lib/format';
import { spotStatusLabel } from '@/lib/localized-status';
import { type GeocodeResult } from '@/lib/geocoding';
import { dropShareDraft, keepShareDraft } from '@/lib/shareDraft';
import { hasFormChanges, isUploadWizardDirty } from '@/lib/uploadDirty';
import { showError, showSuccess } from '@/lib/toast';
import { createCreateSpotFormSchema, createMediaUploadSchema } from '@/lib/validation/localized-schemas';
import { useSignedInAccount } from '@/data/hooks/useAccountMutation';
import { useCreateSpotMutation } from '@/data/hooks/useParkingMutations';
import { createDraftIdempotencyKey } from '@/data/parking/draftIdempotencyKey';
import { forgetPlaceJustLeft, leftLongAgo, placeForShare } from '@/data/parking/placeJustLeft';
import '@/i18n/onDemandTexts';
import { readShareDraft, shareFrom, type ShareDraft } from './UploadPageDraft';
import { prepareSpotPhoto, type PreparedSpotPhoto } from './UploadPagePhoto';
import { PIN_MAX_ACCURACY_M, readBrowserPosition, type BrowserPosition } from './UploadPagePosition';

type SubmitPhase = 'idle' | 'uploading' | 'creating';

/** The picker offers exactly what media-service accepts (no WebP: it cannot be decoded). */
const ACCEPTED_TYPES = ALLOWED_IMAGE_TYPES.join(',');

/** Wizard steps. Success is a terminal state, not one of the four numbered steps. */
const STEP_PHOTO = 0;
const STEP_LOCATION = 1;
const STEP_DETAILS = 2;
const STEP_REVIEW = 3;
const TOTAL_STEPS = 4;

const FORM_DEFAULTS: DefaultValues<CreateSpotFormValues> = {
  addressText: '',
  description: '',
  manualLocationEdited: false,
  suitableVehicleTypes: [],
  violationReasons: [],
};

/** What the Location step says about "Use my location", by its state. */
const LOCATE_NOTE_KEYS = {
  locating: 'map:locating',
  placed: 'upload.locationPlaced',
  approximate: 'upload.locationApproximate',
  denied: 'map:geoDenied',
  failed: 'map:geoFailed',
  unavailable: 'map:geoUnavailable',
} as const;

const STEP_DESC_KEYS = [
  'upload.stepPhotoDesc',
  'upload.stepLocationDesc',
  'upload.stepDetailsDesc',
  'upload.stepReviewDesc',
] as const;

const STEP_PANEL_TITLE_KEYS = [
  'upload.panelPhoto',
  'upload.panelLocation',
  'upload.panelDetails',
  'upload.panelReview',
] as const;

const VEHICLE_ICONS: Record<SpotVehicleType, string> = {
  SEDAN: 'directions_car',
  HATCHBACK: 'directions_car',
  SUV: 'directions_car',
  VAN: 'airport_shuttle',
  MOTORCYCLE: 'two_wheeler',
  ANY: 'done_all',
};

const LEGAL_STATUS_META: Record<
  LegalStatus,
  { tone: BadgeTone; icon: string; descriptionKey: string }
> = {
  LEGAL: {
    tone: 'success',
    icon: 'check_circle',
    descriptionKey: 'upload.legalAllowed',
  },
  UNCERTAIN: {
    tone: 'warning',
    icon: 'help',
    descriptionKey: 'upload.legalUncertain',
  },
  ILLEGAL_OR_RISKY: {
    tone: 'danger',
    icon: 'gpp_bad',
    descriptionKey: 'upload.legalRisky',
  },
};

/**
 * Refusals of the photo itself, where only another photo goes on. Media-service refuses a photo
 * this account already used (older servers: any earlier upload; newer ones answer with the
 * existing media and refuse only a photo that was rejected), a multi-scan JPEG too large to check
 * and a photo under the least size. The wizard re-encodes photos and checks their size before the
 * upload, so the last two are rare.
 */
const PHOTO_REFUSAL_CODES: ReadonlySet<string> = new Set([
  'DUPLICATE_MEDIA',
  'PROGRESSIVE_IMAGE_TOO_LARGE',
  'IMAGE_TOO_SMALL',
  // Parking-service: the reused media is already the photo of one of this account's spots.
  'MEDIA_ALREADY_USED',
]);

function needsAnotherPhoto(error: unknown): boolean {
  return isParkioApiError(error) && PHOTO_REFUSAL_CODES.has(error.code);
}

/**
 * The uploaded photo is no longer on the server (D-E1): a photo that no spot uses is deleted there
 * after a while. The chosen photo is still here, so it is uploaded again.
 */
function isPhotoGone(error: unknown): boolean {
  return isParkioApiError(error) && error.code === 'MEDIA_UNAVAILABLE';
}

/**
 * Only a refusal of what was entered (or a failure nothing explains) sends the user to the
 * details; the page's own sentence already covers a refused photo, a wait or an outage.
 */
function detailsAtFault(error: unknown): boolean {
  if (!isParkioApiError(error)) return !isStalledUpload(error);
  return (
    (error.status === 400 || error.status === 422) &&
    !needsAnotherPhoto(error) &&
    !isPhotoGone(error) &&
    mapUploadError(error) === null
  );
}

/**
 * A 422 answer to the spot's creation that refuses what was entered (D-X2, WSHARE-30). The page's
 * box is its one message: the box sits by the details and names what was refused, so no toast
 * repeats it. The box is scrolled into view instead (its panel is an alert, so it is announced),
 * which a small screen would otherwise leave below the fold. Only the creation's answers count, so
 * with the photo kept: a 422 on the upload refuses the photo (media-service's INVALID_IMAGE,
 * MEDIA_INFECTED) and keeps its toast, as every other failure does. So does a photo still in the
 * security scan (MEDIA_NOT_READY), which is not about the details either.
 */
function refusedDetails(error: unknown, photoKept: boolean): boolean {
  return (
    photoKept &&
    isParkioApiError(error) &&
    error.status === 422 &&
    error.code !== 'MEDIA_NOT_READY' &&
    detailsAtFault(error)
  );
}

/** The photo upload ran out of time or lost the connection: nothing says the server refused it. */
function isStalledUpload(error: unknown): boolean {
  return isParkioSdkError(error) && (error.kind === 'timeout' || error.kind === 'network');
}

/** `Retry-After` seconds as "3 hours" / "20 minutes", rounded up so the user never comes back too early. */
function uploadWait(seconds: number): string {
  if (seconds >= 3600) return i18n.t('media:upload.waitHours', { count: Math.ceil(seconds / 3600) });
  return i18n.t('media:upload.waitMinutes', { count: Math.max(1, Math.ceil(seconds / 60)) });
}

function mapUploadError(error: ParkioApiError): string | null {
  switch (error.code) {
    case 'DUPLICATE_MEDIA':
      return i18n.t('media:upload.duplicatePhoto');
    case 'PROGRESSIVE_IMAGE_TOO_LARGE':
      return i18n.t('media:upload.progressiveTooLarge');
    case 'MEDIA_QUOTA_EXCEEDED': {
      const wait = error.retryAfterSeconds;
      return wait
        ? i18n.t('media:upload.quotaExceeded', { wait: uploadWait(wait) })
        : i18n.t('media:upload.quotaExceededNoWait');
    }
    default:
      return null;
  }
}

/** A Turkish keypad offers a decimal comma: `38,42` is read as `38.42`. */
function acceptDecimalComma(value: unknown): unknown {
  return typeof value === 'string' ? value.trim().replace(',', '.') : value;
}

/** The ids of the texts that describe a field, as `aria-describedby` takes them. */
function describedBy(...ids: (string | false | undefined)[]): string | undefined {
  return ids.filter(Boolean).join(' ') || undefined;
}

/** What the server stores of each text; `createCreateSpotFormSchema` refuses a longer one. */
const ADDRESS_MAX_LENGTH = 512;
const DESCRIPTION_MAX_LENGTH = 1000;

function isBlank(value: unknown): boolean {
  return value === null || value === undefined || String(value).trim() === '';
}

/** Something to keep over an ended session: an input that was only shown holds '', which is nothing. */
function hasEnteredDetails(values: object): boolean {
  const filled = (from: object) => Object.fromEntries(Object.entries(from).filter(([, value]) => value !== ''));
  return hasFormChanges(filled(values), filled(FORM_DEFAULTS));
}

/** A finite coordinate from a form value; an empty field is "not set", not 0. */
function parseCoordinate(value: unknown): number | null {
  if (value === null || value === undefined) return null;
  if (typeof value === 'string') {
    const text = value.trim().replace(',', '.');
    if (text === '') return null;
    const parsed = Number(text);
    return Number.isFinite(parsed) ? parsed : null;
  }
  return typeof value === 'number' && Number.isFinite(value) ? value : null;
}

/**
 * Upload & Create Spot wizard (`/upload`). A four-step Stitch-style flow —
 * Photo → Location → Details → Review → (Success) — over the unchanged create
 * pipeline: validate file → upload media (reused on retry, cleared when the file
 * changes) → create spot with separate idempotency keys → confirm → redirect.
 * The backend supports a single photo and a single create request; no
 * multi-photo, price, amenities or geocoding are introduced.
 */
export function UploadPage() {
  const { mediaApi } = useParkioSdk();
  const createSpotMutation = useCreateSpotMutation();
  const { t } = useTranslation('media');
  const photoSchema = useMemo(() => createMediaUploadSchema(t), [t]);
  const createSpotSchema = useMemo(() => createCreateSpotFormSchema(t), [t]);
  // One create key per draft: a retry of the same request reuses it, an edit replaces it (#676).
  const [createKey] = useState(createDraftIdempotencyKey);
  const navigate = useNavigate();
  const fromOffer = (useLocation().state as { justLeft?: boolean } | null)?.justLeft === true;
  const queryClient = useQueryClient();
  const authStore = useAuthStoreApi();
  const { isStillSignedIn, isAnotherSignedIn } = useSignedInAccount();
  // What this account had entered when its session ended here (D-P19). It lives in the page again:
  // the browser keeps no copy.
  const [restored] = useState(() => readShareDraft(authStore.getState().user?.id));
  // The map's offer starts the share at the place just left. The address and the history of the page only
  // say that it was the offer: opened from there again later, or reloaded, this is a share like any other.
  const [start] = useState(() => {
    const place = fromOffer ? placeForShare(queryClient) : null;
    return place ? shareFrom(place, t('onDemand:justLeft.pin'), restored) : restored;
  });
  const [showRestored, setShowRestored] = useState(false);
  useEffect(() => {
    dropShareDraft();
    // Set once the page is shown: a screen reader announces a live region's text when it changes.
    setShowRestored(restored !== null);
  }, [restored]);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const dropZoneRef = useRef<HTMLDivElement>(null);
  const removePhotoRef = useRef<HTMLButtonElement>(null);
  const uploadAbortRef = useRef<AbortController | null>(null);

  const [step, setStep] = useState(STEP_PHOTO);
  const [file, setFile] = useState<File | null>(null);
  // The reduced JPEG that is actually uploaded; null while it is prepared or when it failed.
  const [preparedPhoto, setPreparedPhoto] = useState<PreparedSpotPhoto | null>(null);
  const [preparingPhoto, setPreparingPhoto] = useState(false);
  const photoTokenRef = useRef(0);
  const [previewUrl, setPreviewUrl] = useState<string | null>(null);
  const [isDragging, setIsDragging] = useState(false);
  const [fileError, setFileError] = useState<string | null>(null);
  // Kept after a successful upload so a failed create-spot can be retried
  // without re-uploading; cleared when the user picks a different file.
  const [uploadedMedia, setUploadedMedia] = useState<UploadMediaResponse | null>(null);
  const [phase, setPhase] = useState<SubmitPhase>('idle');
  // Percent of the photo's bytes sent while it uploads (D-X3); null when no upload runs.
  const [uploadPercent, setUploadPercent] = useState<number | null>(null);
  // The user stopped the upload: said in a status line, never as an error.
  const [uploadCancelled, setUploadCancelled] = useState(false);
  const cancelRequestedRef = useRef(false);
  // One upload key per chosen photo (D-X3): a retry of the same bytes, after a cancel or a lost
  // answer, sends it again, so media-service answers with the photo it stored instead of a new one.
  // A new photo (new bytes) gets a new key.
  const uploadKeyRef = useRef<string | null>(null);
  const submitButtonRef = useRef<HTMLButtonElement>(null);
  const uploadStatusId = useId();
  const [submitError, setSubmitError] = useState<unknown>(null);
  // Counts the tries. Each refusal is a box of its own (keyed by the try), scrolled into view and
  // announced again, also when it repeats the last one: a quick second answer can reach the page in
  // the same render as the clearing of the first, so the error alone would not change.
  const [submitTry, setSubmitTry] = useState(0);
  const submitErrorRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (refusedDetails(submitError, uploadedMedia !== null)) {
      submitErrorRef.current?.scrollIntoView?.({ block: 'center' });
    }
  }, [submitError, submitTry, uploadedMedia]);
  const [createdSpot, setCreatedSpot] = useState<Spot | null>(null);
  // Human-readable label for the current pin source (place name or map point).
  const [locationLabel, setLocationLabel] = useState(start?.locationLabel ?? null);
  // Set while the pin stands where the offer put it: when the driver left that place.
  const [leftAt, setLeftAt] = useState(start?.leftAt);

  const leftRef = useRef(false);
  // Cancel an in-flight media upload if the wizard unmounts mid-transfer.
  useEffect(() => {
    leftRef.current = false;
    return () => {
      leftRef.current = true;
      uploadAbortRef.current?.abort();
      uploadAbortRef.current = null;
    };
  }, []);

  const {
    register,
    handleSubmit,
    watch,
    trigger,
    setValue,
    getValues,
    getFieldState,
    setFocus,
    formState: { errors },
  } = useForm<CreateSpotFormValues>({
    resolver: zodResolver(createSpotSchema),
    defaultValues: { ...FORM_DEFAULTS, ...start?.values } as typeof FORM_DEFAULTS,
  });

  const values = watch();
  // The driver has not entered the offer's pin: leaving the page asks nothing about it.
  const untouched = leftAt
    ? { ...FORM_DEFAULTS, latitude: values.latitude, longitude: values.longitude }
    : FORM_DEFAULTS;
  // Not formState.isDirty: it turns true on an untouched wizard in StrictMode (see hasFormChanges).
  const formIsDirty = hasFormChanges(values, untouched);
  const legalStatus = values.legalStatus;

  // Reasons belong to the "illegal or risky" answer only; hidden ticks must not travel with another one.
  useEffect(() => {
    if (legalStatus !== 'ILLEGAL_OR_RISKY' && getValues('violationReasons').length > 0) {
      setValue('violationReasons', []);
    }
  }, [legalStatus, getValues, setValue]);

  const wizardDirty = isUploadWizardDirty({
    hasSucceeded: createdSpot !== null,
    hasSelectedFile: file !== null,
    hasUploadedMedia: uploadedMedia !== null,
    formIsDirty,
    hasLocationLabel: locationLabel !== null && !leftAt,
  });
  const blocker = useUnsavedChangesGuard({ when: wizardDirty });

  // Until the first submit react-hook-form checks a field on "Continue" only: a message would stay
  // after its field was put right, and a screen reader would still hear "invalid entry".
  const recheck = (...names: (keyof CreateSpotFormValues)[]) => {
    const refused = names.filter((name) => getFieldState(name).invalid);
    if (refused.length > 0) void trigger(refused);
  };

  // "All vehicles" stands alone, as in the mobile app: it clears the sizes, and a size clears it.
  const handleVehicleType = ({ target }: ChangeEvent<HTMLInputElement>) => {
    const chosen = getValues('suitableVehicleTypes');
    if (target.checked && chosen.length > 1 && chosen.includes('ANY')) {
      const kept = chosen.filter((type) => (type === 'ANY') === (target.value === 'ANY'));
      setValue('suitableVehicleTypes', kept, { shouldDirty: true });
    }
    recheck('suitableVehicleTypes');
  };

  // Editing a coordinate field or clicking the map both count as a manual edit.
  const markManual = () => setValue('manualLocationEdited', true, { shouldDirty: true });

  const latValue = parseCoordinate(values.latitude);
  const lngValue = parseCoordinate(values.longitude);
  // The map throws during render on an out-of-range point, so a typo such as 91 must never reach it.
  const hasCoords =
    latValue !== null && lngValue !== null && Math.abs(latValue) <= 90 && Math.abs(lngValue) <= 180;
  const pickerLat = hasCoords ? latValue : null;
  const pickerLng = hasCoords ? lngValue : null;
  // A typed coordinate that is wrong has its own message, by its field.
  const locationMissing =
    isBlank(values.latitude) && isBlank(values.longitude) && Boolean(errors.latitude || errors.longitude);
  const locationErrorRef = useRef<HTMLParagraphElement>(null);
  const coordinatesRef = useRef<HTMLDetailsElement>(null);
  // A new object for each refusal of the location step, so a second one moves the focus again.
  const [refusedLocation, setRefusedLocation] = useState<{
    focus: 'message' | 'latitude' | 'longitude' | 'addressText';
  } | null>(null);
  // An effect, not a frame: a frame can come before React has drawn the message, and the focus
  // would stay on "Continue".
  useEffect(() => {
    if (!refusedLocation) return;
    if (refusedLocation.focus === 'message') locationErrorRef.current?.focus();
    else setFocus(refusedLocation.focus);
  }, [refusedLocation, setFocus]);
  const addressId = useId();
  const addressCountId = useId();
  const vehicleTypesId = useId();
  const fileErrorRef = useRef<HTMLParagraphElement>(null);

  // The address the wizard filled from a place search; replaced or cleared when the pin moves,
  // so a spot is never published with the street of a place it is not at.
  const autoAddressRef = useRef(start?.autoAddress ?? null);
  const addressIsAutoFilled = () => {
    const current = getValues('addressText') ?? '';
    return current.trim() === '' || current === autoAddressRef.current;
  };

  // The coordinates of the place picked from the search or given by the offer, until the pin leaves it.
  const placeRef = useRef(start?.place ?? null);
  const leavePlace = (label: string | null = t('upload.selectedMapPoint')) => {
    placeRef.current = null;
    setLeftAt(undefined);
    if (autoAddressRef.current !== null && addressIsAutoFilled()) {
      setValue('addressText', '', { shouldValidate: true, shouldDirty: true });
      autoAddressRef.current = null;
    }
    setLocationLabel(label);
  };

  const placePin = (lat: number, lng: number) => {
    setValue('latitude', Number(lat.toFixed(6)), { shouldValidate: true, shouldDirty: true });
    setValue('longitude', Number(lng.toFixed(6)), { shouldValidate: true, shouldDirty: true });
  };

  // The browser's position. Only the last question counts: a point the user sets in the
  // meantime, or another step, drops an answer that is still on its way.
  const [mapView, setMapView] = useState<ComponentProps<typeof MapPicker>['view']>(null);
  const [locateNote, setLocateNote] = useState<keyof typeof LOCATE_NOTE_KEYS | null>(null);
  const locateRequestRef = useRef(0);
  const dropLocate = () => {
    locateRequestRef.current += 1;
    setLocateNote(null);
  };

  const showPosition = ({ lat, lng, accuracy }: BrowserPosition, requestKey: number) => {
    const approximate = accuracy > PIN_MAX_ACCURACY_M;
    setMapView({ lat, lng, requestKey, approximate });
    return approximate;
  };

  /** "Use my location": the pin goes to the position, or the map alone when that is only approximate. */
  const locateMe = async () => {
    const request = ++locateRequestRef.current;
    setLocateNote('locating');
    const position = await readBrowserPosition({ enableHighAccuracy: true, timeout: 15_000 });
    if (request !== locateRequestRef.current) return;
    if (typeof position === 'string') {
      setLocateNote(position);
      return;
    }
    if (showPosition(position, request)) {
      setLocateNote('approximate');
      return;
    }
    placePin(position.lat, position.lng);
    // A pin put back on the position is no longer moved by hand, as in the mobile app.
    setValue('manualLocationEdited', false, { shouldDirty: true });
    leavePlace(null);
    setLocateNote('placed');
  };

  // The step asks for the position by itself once, to open the map there instead of over the whole
  // city. It sets no pin: a spot shared from somewhere else must not be published at the user's own
  // position by "Continue" alone. A refusal stays quiet, as nobody pressed anything.
  const askedPositionRef = useRef(false);
  useEffect(() => {
    if (step !== STEP_LOCATION) return;
    if (!askedPositionRef.current && isBlank(getValues('latitude')) && isBlank(getValues('longitude'))) {
      askedPositionRef.current = true;
      const request = ++locateRequestRef.current;
      void readBrowserPosition({ enableHighAccuracy: false, timeout: 10_000, maximumAge: 60_000 }).then((position) => {
        if (request !== locateRequestRef.current || typeof position === 'string') return;
        showPosition(position, request);
      });
    }
    return () => {
      locateRequestRef.current += 1;
      setLocateNote(null);
    };
  }, [step, getValues]);

  const handlePick = (lat: number, lng: number) => {
    dropLocate();
    setMapView(null);
    placePin(lat, lng);
    markManual();
    leavePlace();
  };

  // A typed coordinate leaves the searched place like a map click, once its value really differs
  // (every key fires this; "38.460" for 38.46 is no move).
  const handleTypedCoordinate = () => {
    dropLocate();
    setMapView(null);
    markManual();
    recheck('latitude', 'longitude');
    const place = placeRef.current;
    if (
      place &&
      (parseCoordinate(getValues('latitude')) !== place[0] ||
        parseCoordinate(getValues('longitude')) !== place[1])
    ) {
      leavePlace();
    }
  };

  /**
   * Geocoded place chosen from the typeahead. Sets coordinates + marks a manual
   * edit, and fills the optional address when it is empty or still the one an earlier
   * search filled (no reverse geocoding — we never overwrite what the user typed).
   * Does NOT submit/create anything.
   */
  const handleSelectPlace = (result: GeocodeResult) => {
    dropLocate();
    setMapView({ lat: result.lat, lng: result.lng, requestKey: locateRequestRef.current });
    placePin(result.lat, result.lng);
    markManual();
    if (addressIsAutoFilled()) {
      // addressText is capped at 512 chars by the schema.
      const address = result.displayName.slice(0, 512);
      setValue('addressText', address, { shouldValidate: true, shouldDirty: true });
      autoAddressRef.current = address;
    }
    setLocationLabel(result.secondary || result.primary);
    setLeftAt(undefined);
    placeRef.current = [Number(result.lat.toFixed(6)), Number(result.lng.toFixed(6))];
  };

  // The server ended the session under the wizard: the details stay for the user's return, the
  // photo does not (D-P19). lib/shareDraft says who may find them, and when they go.
  useEffect(
    () =>
      authStore.subscribe((state, previous) => {
        if (!previous.user || state.user || createdSpot) return;
        if (!state.sessionEndedElsewhere && !state.sessionRenewalRefused) return;
        const entered = getValues();
        if (!hasEnteredDetails(entered)) return;
        keepShareDraft(previous.user.id, {
          values: entered,
          locationLabel,
          autoAddress: autoAddressRef.current,
          place: placeRef.current,
          leftAt,
        } satisfies ShareDraft);
      }),
    [authStore, createdSpot, getValues, leftAt, locationLabel],
  );

  // Object-URL preview for the chosen file (guarded — jsdom lacks createObjectURL).
  useEffect(() => {
    if (!file) {
      setPreviewUrl(null);
      return;
    }
    let url: string | null = null;
    try {
      url = URL.createObjectURL(file);
    } catch {
      url = null;
    }
    setPreviewUrl(url);
    return () => {
      if (url) {
        try {
          URL.revokeObjectURL(url);
        } catch {
          /* ignore */
        }
      }
    };
  }, [file]);

  // Show the success confirmation briefly, then redirect to the created spot.
  useEffect(() => {
    if (!createdSpot) return;
    const timer = setTimeout(() => navigate(`/spots/${createdSpot.id}`), 1500);
    return () => clearTimeout(timer);
  }, [createdSpot, navigate]);

  /** The share has its photo: the offer has done its work, and a pin much older than the photo goes. */
  const photoReady = () => {
    if (!leftAt) return;
    forgetPlaceJustLeft(queryClient);
    if (!leftLongAgo(leftAt)) return;
    // Emptied as by hand: without a value the fields would take the one they started with.
    for (const name of ['latitude', 'longitude'] as const) setValue(name, '' as never);
    leavePlace(null);
  };

  const acceptFile = (selected: File | null) => {
    const token = ++photoTokenRef.current;
    setFile(selected);
    setPreparedPhoto(null);
    // A new file invalidates any previously uploaded media (forces a re-upload).
    setUploadedMedia(null);
    uploadKeyRef.current = null;
    setUploadCancelled(false);
    setSubmitError(null);
    setFileError(null);
    setPreparingPhoto(false);
    // The drop zone gives way to the photo and comes back without it: the keyboard goes along.
    requestAnimationFrame(() => {
      if (isFocusLost()) (removePhotoRef.current ?? dropZoneRef.current)?.focus();
    });
    if (!selected) return;
    if (!isAllowedImageType(selected.type)) {
      setFileError(t('upload.unsupportedType'));
      return;
    }
    setPreparingPhoto(true);
    // The size rule applies to what is uploaded: the reduced photo, not the camera original.
    prepareSpotPhoto(selected)
      .then((prepared) => {
        if (token !== photoTokenRef.current) return;
        const check = photoSchema.safeParse({ file: prepared.file });
        if (!check.success) setFileError(check.error.issues[0]?.message ?? t('upload.invalidFile'));
        // The server's own rule and its sentence, before the photo is sent (D-H7).
        else if (!meetsMinimumPhotoSize(prepared.width, prepared.height))
          setFileError(t('errors:code.IMAGE_TOO_SMALL'));
        else {
          setPreparedPhoto(prepared);
          photoReady();
        }
      })
      .catch(() => {
        if (token === photoTokenRef.current) setFileError(t('upload.photoUnreadable'));
      })
      .finally(() => {
        if (token === photoTokenRef.current) setPreparingPhoto(false);
      });
  };

  const onFileChange = (event: ChangeEvent<HTMLInputElement>) => {
    acceptFile(event.target.files?.[0] ?? null);
  };

  const onDrop = (event: DragEvent<HTMLDivElement>) => {
    event.preventDefault();
    setIsDragging(false);
    if (phase !== 'idle') return;
    acceptFile(event.dataTransfer.files?.[0] ?? null);
  };

  const clearFile = () => {
    acceptFile(null);
    if (fileInputRef.current) fileInputRef.current.value = '';
  };

  /** Validates the current step; returns true when it is safe to advance. */
  const validateStep = async (current: number): Promise<boolean> => {
    if (current === STEP_PHOTO) {
      // The step stays, and its message says why: the message takes the focus, as the location
      // step's does, so a screen reader says it, whether it has just appeared (no photo) or was on
      // the page already (a refused photo).
      if (!file && !uploadedMedia) {
        setFileError(t('upload.choosePhoto'));
        requestAnimationFrame(() => fileErrorRef.current?.focus());
        return false;
      }
      const ready = uploadedMedia !== null || (preparedPhoto !== null && !preparingPhoto);
      if (!ready) requestAnimationFrame(() => fileErrorRef.current?.focus());
      return ready;
    }
    if (current === STEP_LOCATION) {
      if (await trigger(['latitude', 'longitude', 'addressText'])) return true;
      const wrong = (['latitude', 'longitude'] as const).find((name) => getFieldState(name).invalid);
      const typed = !isBlank(getValues('latitude')) || !isBlank(getValues('longitude'));
      // The coordinate inputs sit in a collapsed panel. A wrong one is shown there; with no location
      // at all the step's visible message takes the focus instead.
      if (wrong && typed && coordinatesRef.current) coordinatesRef.current.open = true;
      setRefusedLocation({ focus: wrong && !typed ? 'message' : (wrong ?? 'addressText') });
      return false;
    }
    if (current === STEP_DETAILS) {
      // Full validation here also covers the illegal/risky → violation-reasons
      // refinement (a schema-level superRefine) before reaching Review.
      return trigger(undefined, { shouldFocus: true });
    }
    return true;
  };

  const goNext = async () => {
    if (await validateStep(step)) {
      setStep((s) => Math.min(s + 1, STEP_REVIEW));
    }
  };

  const goBack = () => setStep((s) => Math.max(s - 1, STEP_PHOTO));

  // A new step moves focus to its heading: keyboard and screen-reader users start at its top,
  // and a repeated Enter on "Continue" cannot land on "Upload & create spot".
  const headingRef = useRef<HTMLHeadingElement>(null);
  const shownStepRef = useRef(step);
  useEffect(() => {
    if (shownStepRef.current === step) return;
    shownStepRef.current = step;
    headingRef.current?.focus();
  }, [step]);

  const submitCreate = handleSubmit(async (formValues) => {
    setSubmitError(null);
    setUploadCancelled(false);
    cancelRequestedRef.current = false;
    setSubmitTry((count) => count + 1);

    if (!uploadedMedia && !preparedPhoto) {
      if (!file) setFileError(t('upload.choosePhoto'));
      setStep(STEP_PHOTO);
      return;
    }

    let media = uploadedMedia;
    const uploadPhoto = async () => {
      setPhase('uploading');
      setUploadPercent(0);
      const controller = new AbortController();
      uploadAbortRef.current = controller;
      uploadKeyRef.current ??= createIdempotencyKey();
      media = await mediaApi.uploadMedia((preparedPhoto as PreparedSpotPhoto).file, uploadKeyRef.current, {
        signal: controller.signal,
        onUploadProgress: ({ loaded, total }) => {
          if (total) setUploadPercent(Math.min(100, Math.floor((loaded / total) * 100)));
        },
      });
      uploadAbortRef.current = null;
      setUploadPercent(null);
      setUploadedMedia(media);
      return media;
    };
    const createSpot = async ({ mediaId }: UploadMediaResponse) => {
      setPhase('creating');
      const body: CreateSpotRequest = {
        mediaId,
        latitude: formValues.latitude,
        longitude: formValues.longitude,
        addressText: formValues.addressText || undefined,
        description: formValues.description || undefined,
        manualLocationEdited: formValues.manualLocationEdited,
        suitableVehicleTypes: formValues.suitableVehicleTypes,
        parkingContext: formValues.parkingContext,
        legalStatus: formValues.legalStatus,
        violationReasons:
          formValues.legalStatus === 'ILLEGAL_OR_RISKY' && formValues.violationReasons.length > 0
            ? formValues.violationReasons
            : undefined,
      };
      return createSpotMutation.mutateAsync({ body, idempotencyKey: createKey.keyFor(body) });
    };
    // The next upload needs a new key: under the old one media-service replays its first answer,
    // the photo that is gone.
    const forgetUpload = () => {
      media = null;
      setUploadedMedia(null);
      uploadKeyRef.current = null;
    };
    try {
      const spot = await createSpot(media ?? (await uploadPhoto())).catch(async (error: unknown) => {
        // Another account may have signed in: it must not get this photo and spot.
        if (!isPhotoGone(error) || !isStillSignedIn()) throw error;
        // Once per press (D-E1): a second "gone" is told, and the next press uploads again.
        forgetUpload();
        return createSpot(await uploadPhoto());
      });
      createKey.reset();
      setCreatedSpot(spot);
      // The page says it itself: the toast is for a user who has left it by now.
      if (leftRef.current && isStillSignedIn()) showSuccess(t('upload.spotCreated'));
    } catch (error) {
      uploadAbortRef.current = null;
      // Unmount / navigation abort is not a user-facing failure; the user's own cancel is said in a
      // status line. Either way the photo and every detail stay as they were.
      if (error instanceof CancellationError || (error instanceof DOMException && error.name === 'AbortError')) {
        if (cancelRequestedRef.current) setUploadCancelled(true);
        return;
      }
      if (isPhotoGone(error)) forgetUpload();
      setSubmitError(error);
      // One message per failure: the page names it, the toast only adds "check the details". A
      // refused-details answer has the box alone (refusedDetails).
      if (detailsAtFault(error) && !refusedDetails(error, media !== null) && !isAnotherSignedIn()) {
        showError(t('upload.createErrorRetry'));
      }
    } finally {
      cancelRequestedRef.current = false;
      setUploadPercent(null);
      setPhase('idle');
    }
  });

  // The Cancel button goes away with the upload, and the focus it may have had goes to the button that
  // starts it again. After a failure the page scrolls to the reason, and stays there.
  useEffect(() => {
    if (phase !== 'idle') return;
    if (uploadCancelled) submitButtonRef.current?.focus();
    else if (isFocusLost()) submitButtonRef.current?.focus({ preventScroll: true });
  }, [uploadCancelled, phase]);

  /**
   * Stops the photo upload while its bytes are still being sent (D-X3). Once they are all sent the
   * server may already have stored the photo, so there is nothing left to cancel: the button says
   * so and does nothing.
   */
  const cancelUpload = () => {
    if (uploadAbortRef.current === null || (uploadPercent ?? 0) >= 100) return;
    cancelRequestedRef.current = true;
    uploadAbortRef.current.abort();
  };

  const pending = phase !== 'idle';

  const leaveConfirmDialog = (
    <ConfirmDialog
      open={blocker.state === 'blocked'}
      title={t('upload.unsavedChanges.title')}
      description={t('upload.unsavedChanges.description')}
      cancelLabel={t('upload.unsavedChanges.stay')}
      confirmLabel={t('upload.unsavedChanges.leave')}
      onCancel={() => {
        if (blocker.state === 'blocked') blocker.reset();
      }}
      onConfirm={() => {
        if (blocker.state === 'blocked') blocker.proceed();
      }}
    />
  );

  if (createdSpot) {
    return (
      <>
        {leaveConfirmDialog}
        <WizardContainer>
          <SuccessPanel spot={createdSpot} />
        </WizardContainer>
      </>
    );
  }

  return (
    <>
      {leaveConfirmDialog}
    <WizardContainer>
      <WizardHeader step={step} headingRef={headingRef} />
      <p
        role="status"
        className="m-0 mb-lg rounded-2xl bg-surface-container-low p-md text-body-md text-on-surface empty:sr-only"
      >
        {showRestored && step === STEP_PHOTO && !file ? t('upload.detailsRestored') : ''}
      </p>

      {/* Not a <form>: steps submit via explicit buttons, and the Location step
          embeds PlaceSearch's own <form> (nested forms are invalid HTML). */}
      <div>
        <fieldset className="m-0 min-w-0 border-0 p-0">
          {/* Step 1 — Photo */}
          <StepPanel active={step === STEP_PHOTO} title={t(STEP_PANEL_TITLE_KEYS[0])} description={t(STEP_DESC_KEYS[0])}>
            <div className="flex flex-col gap-sm">
              <input
                ref={fileInputRef}
                type="file"
                accept={ACCEPTED_TYPES}
                aria-label={t("upload.spotPhotoAria")}
                // The visible drop zone and buttons open it; a 1 px tab stop would be invisible.
                tabIndex={-1}
                className="sr-only"
                onChange={onFileChange}
              />
              <p className="m-0 text-body-md text-on-surface">{t('upload.photoContent')}</p>
              {/* With keys, or React makes one box out of the other: it then has the focus a moment longer, and loses it. */}
              {file ? (
                <div
                  key="photo"
                  className="flex flex-col gap-sm rounded-2xl bg-surface-container-low p-md sm:flex-row sm:items-center"
                >
                  <div className="h-28 w-full shrink-0 overflow-hidden rounded-xl bg-surface-container-high sm:w-40">
                    {previewUrl ? (
                      <img
                        src={previewUrl}
                        alt={t("upload.previewAlt")}
                        className="h-full w-full object-cover"
                      />
                    ) : (
                      <div className="flex h-full w-full items-center justify-center text-on-surface-variant">
                        <Icon name="image" className="text-[2rem] leading-none" />
                      </div>
                    )}
                  </div>
                  <div className="min-w-0 flex-1">
                    <p className="m-0 truncate text-body-md font-semibold text-on-surface">
                      {file.name}
                    </p>
                    <p className="m-0 mt-xs text-label-sm text-on-surface-variant">
                      {formatFileSize(preparedPhoto?.file.size ?? file.size)}
                    </p>
                    <div role="status" className="mt-sm empty:sr-only">
                      {uploadedMedia ? (
                        <SoftBadge tone="success" icon="cloud_done">
                          {t('upload.uploadedReuse')}
                        </SoftBadge>
                      ) : preparingPhoto ? (
                        <SoftBadge tone="neutral" icon="hourglass_top">
                          {t('upload.preparingPhoto')}
                        </SoftBadge>
                      ) : preparedPhoto && !fileError ? (
                        <SoftBadge tone="primary" icon="check">
                          {t('upload.readyToUpload')}
                        </SoftBadge>
                      ) : null}
                    </div>
                    <div className="mt-sm flex flex-wrap gap-sm">
                      <Button
                        type="button"
                        variant="ghost"
                        className="px-sm"
                        onClick={() => fileInputRef.current?.click()}
                      >
                        <Icon name="autorenew" className="text-[1rem] leading-none" />
                        {t('upload.replace')}
                      </Button>
                      <Button ref={removePhotoRef} type="button" variant="ghost" className="px-sm" onClick={clearFile}>
                        <Icon name="delete" className="text-[1rem] leading-none" />
                        {t('upload.remove')}
                      </Button>
                    </div>
                  </div>
                </div>
              ) : (
                <div
                  key="drop-zone"
                  ref={dropZoneRef}
                  role="button"
                  tabIndex={0}
                  onClick={() => fileInputRef.current?.click()}
                  onKeyDown={(event) => {
                    if (event.key === 'Enter' || event.key === ' ') {
                      event.preventDefault();
                      fileInputRef.current?.click();
                    }
                  }}
                  onDragOver={(event) => {
                    event.preventDefault();
                    setIsDragging(true);
                  }}
                  onDragLeave={() => setIsDragging(false)}
                  onDrop={onDrop}
                  className={cn(
                    'flex min-h-[13.75rem] cursor-pointer flex-col items-center justify-center gap-sm rounded-2xl border-2 border-dashed p-xl text-center transition-colors duration-std',
                    isDragging
                      ? 'border-primary bg-primary/5'
                      : 'border-outline-variant bg-surface hover:bg-surface-container-low',
                  )}
                >
                  <span className="flex h-16 w-16 items-center justify-center rounded-full bg-surface-container-high">
                    <Icon name="add_a_photo" className="text-[2rem] leading-none text-primary" />
                  </span>
                  <p className="m-0 text-body-md font-semibold text-on-surface">
                    {t('upload.dropzoneTitle')}
                  </p>
                  <p className="m-0 text-label-sm text-on-surface-variant">
                    {t('upload.dropzoneHint')}
                  </p>
                </div>
              )}

              <p className="m-0 flex items-center gap-xs text-label-sm text-on-surface-variant">
                <Icon name="visibility" className="text-[0.875rem] leading-none" />
                {t('upload.privacyNote')}
              </p>
              {fileError ? (
                <p
                  ref={fileErrorRef}
                  tabIndex={-1}
                  role="alert"
                  className="m-0 flex items-center gap-xs text-label-sm text-error"
                >
                  <Icon name="error" className="text-[0.875rem] leading-none" />
                  {fileError}
                </p>
              ) : null}
            </div>
          </StepPanel>

          {/* Step 2 — Location */}
          <StepPanel
            active={step === STEP_LOCATION}
            title={t(STEP_PANEL_TITLE_KEYS[1])}
            description={t(STEP_DESC_KEYS[1])}
          >
            <div className="flex flex-col gap-md">
              <p className="m-0 text-label-sm text-on-surface-variant">
                {t('upload.locationHint')}
              </p>

              {/* Primary: address / place typeahead search */}
              <PlaceSearch onSelect={handleSelectPlace} />

              <div className="flex flex-col items-start gap-xs">
                <Button type="button" variant="secondary" onClick={() => void locateMe()}>
                  <Icon name="my_location" className="text-[1rem] leading-none" />
                  {t('upload.useLocation')}
                </Button>
                {/* A live region: it stays in the page while empty, so its text is announced. */}
                <p role="status" className="m-0 text-label-sm text-on-surface-variant empty:sr-only">
                  {locateNote ? t(LOCATE_NOTE_KEYS[locateNote]) : ''}
                </p>
              </div>

              {locationLabel ? (
                <p className="m-0 flex items-center gap-xs text-label-sm font-medium text-on-surface">
                  <Icon name="location_on" className="text-[1rem] leading-none text-primary" />
                  {t('upload.selectedLocation', { label: locationLabel })}
                </p>
              ) : null}

              <div className="overflow-hidden rounded-2xl shadow-soft ring-1 ring-outline-variant/20">
                <MapPicker latitude={pickerLat} longitude={pickerLng} onPick={handlePick} height={320} view={mapView} />
              </div>

              {/* A live region: tells that the pin is set, also when the map set it. */}
              <div role="status" className="flex flex-wrap items-center gap-sm">
                <span className="text-label-sm font-medium text-on-surface-variant">
                  {t('upload.selectedCoordinates')}
                </span>
                {hasCoords && latValue !== null && lngValue !== null ? (
                  <SoftBadge tone="primary" icon="my_location">
                    {latValue.toFixed(6)}, {lngValue.toFixed(6)}
                  </SoftBadge>
                ) : (
                  <SoftBadge tone="neutral" icon="location_searching">
                    {t('upload.notSetYet')}
                  </SoftBadge>
                )}
              </div>
              {locationMissing ? (
                <p
                  ref={locationErrorRef}
                  tabIndex={-1}
                  role="alert"
                  className="m-0 flex items-center gap-xs text-label-sm text-error"
                >
                  <Icon name="error" className="text-[0.875rem] leading-none" />
                  {t('upload.locationRequired')}
                </p>
              ) : null}

              <div className="flex flex-col gap-xs">
                <Input
                  id={addressId}
                  label={t("upload.addressOptional")}
                  error={errors.addressText?.message}
                  aria-describedby={describedBy(errors.addressText && `${addressId}-error`, addressCountId)}
                  {...register('addressText', { onChange: () => recheck('addressText') })}
                />
                <CharacterCount id={addressCountId} text={values.addressText} max={ADDRESS_MAX_LENGTH} />
              </div>

              {/* Advanced: manual coordinate fallback for testers/developers */}
              <details ref={coordinatesRef} className="border-t border-outline-variant/30 pt-sm">
                <summary className="cursor-pointer list-none text-label-sm font-semibold text-on-surface-variant marker:content-none">
                  <span className="inline-flex items-center gap-xs">
                    <Icon name="tune" className="text-[1rem] leading-none" />
                    {t('upload.advancedCoordinates')}
                  </span>
                </summary>
                <div className="mt-sm flex flex-col gap-md">
                  <div className="grid grid-cols-1 gap-md sm:grid-cols-2">
                    <Input
                      label={t("upload.latitude")}
                      inputMode="decimal"
                      error={errors.latitude?.message}
                      {...register('latitude', { onChange: handleTypedCoordinate, setValueAs: acceptDecimalComma })}
                    />
                    <Input
                      label={t("upload.longitude")}
                      inputMode="decimal"
                      error={errors.longitude?.message}
                      {...register('longitude', { onChange: handleTypedCoordinate, setValueAs: acceptDecimalComma })}
                    />
                  </div>
                  <label className="flex items-center gap-sm text-body-md text-on-surface">
                    <input
                      type="checkbox"
                      className="h-4 w-4 rounded border-outline-variant text-primary focus:ring-primary"
                      {...register('manualLocationEdited')}
                    />
                    {t('upload.adjustedManually')}
                  </label>
                </div>
              </details>
            </div>
          </StepPanel>

          {/* Step 3 — Details */}
          <StepPanel
            active={step === STEP_DETAILS}
            title={t(STEP_PANEL_TITLE_KEYS[2])}
            description={t(STEP_DESC_KEYS[2])}
          >
            <div className="flex flex-col gap-lg">
              <TextAreaField
                label={t("upload.descriptionOptional")}
                placeholder={t("upload.descriptionPlaceholder")}
                error={errors.description?.message}
                registration={register('description', { onChange: () => recheck('description') })}
                text={values.description}
                max={DESCRIPTION_MAX_LENGTH}
              />

              <FieldGroup
                id={vehicleTypesId}
                label={t("upload.vehicleTypes")}
                hint={t("upload.vehicleTypesHint")}
                error={errors.suitableVehicleTypes?.message}
              >
                <div className="grid grid-cols-2 gap-sm tight:grid-cols-1 sm:grid-cols-3">
                  {SPOT_VEHICLE_TYPES.map((type) => (
                    <SelectionCard
                      key={type}
                      type="checkbox"
                      errorId={errors.suitableVehicleTypes && `${vehicleTypesId}-error`}
                      value={type}
                      icon={VEHICLE_ICONS[type]}
                      label={enumLabel(type, t)}
                      // #811: the profile's name for the same size ("Small car" under "Hatchback").
                      description={vehicleFitCaption(type, t)}
                      registration={register('suitableVehicleTypes', { onChange: handleVehicleType })}
                    />
                  ))}
                </div>
              </FieldGroup>

              <SelectField
                label={t("upload.parkingContext")}
                error={errors.parkingContext?.message}
                registration={register('parkingContext', { onChange: () => recheck('parkingContext') })}
                options={PARKING_CONTEXTS}
              />

              <FieldGroup
                role="radiogroup"
                label={t("upload.legalStatus")}
                hint={t("upload.legalStatusHint")}
                error={errors.legalStatus?.message}
              >
                <div className="grid grid-cols-1 gap-sm sm:grid-cols-3">
                  {LEGAL_STATUSES.map((status) => (
                    <SelectionCard
                      key={status}
                      type="radio"
                      value={status}
                      icon={LEGAL_STATUS_META[status].icon}
                      label={enumLabel(status, t, ['legalStatus'])}
                      description={t(LEGAL_STATUS_META[status].descriptionKey)}
                      tone={LEGAL_STATUS_META[status].tone}
                      registration={register('legalStatus', { onChange: () => recheck('legalStatus') })}
                    />
                  ))}
                </div>
              </FieldGroup>

              {legalStatus === 'ILLEGAL_OR_RISKY' ? (
                <>
                  <FieldGroup label={t("upload.violationReasons")} error={errors.violationReasons?.message}>
                    <div className="flex flex-wrap gap-sm">
                      {VIOLATION_REASONS.map((reason) => (
                        <SelectionChip
                          key={reason}
                          value={reason}
                          label={enumLabel(reason, t, ['violationReason'])}
                          registration={register('violationReasons')}
                        />
                      ))}
                    </div>
                  </FieldGroup>
                  <div className="flex items-start gap-sm rounded-2xl bg-error/10 p-md text-error">
                    <Icon name="gpp_bad" className="text-[1.125rem] leading-none" />
                    <p className="m-0 text-body-md">
                      {t('upload.illegalRejected')}
                    </p>
                  </div>
                </>
              ) : null}
            </div>
          </StepPanel>

          {/* Step 4 — Review */}
          <StepPanel
            active={step === STEP_REVIEW}
            title={t(STEP_PANEL_TITLE_KEYS[3])}
            description={t(STEP_DESC_KEYS[3])}
          >
            <ReviewSummary
              previewUrl={previewUrl}
              fileName={file?.name ?? null}
              fileSize={preparedPhoto?.file.size ?? file?.size ?? null}
              uploaded={uploadedMedia !== null}
              values={values}
              hasCoords={hasCoords}
              latValue={latValue}
              lngValue={lngValue}
            />

            {submitError !== null ? (
              <div
                key={submitTry}
                ref={submitErrorRef}
                data-testid="upload-submit-error"
                className="mt-md flex flex-col gap-sm"
              >
                {uploadedMedia === null && isStalledUpload(submitError) ? (
                  <ErrorMessage message={t('upload.uploadTimedOut')} />
                ) : (
                  <FriendlyApiErrorMessage error={submitError} mapper={mapUploadError} />
                )}
                {needsAnotherPhoto(submitError) ? (
                  <Button
                    type="button"
                    variant="secondary"
                    // The refused photo (and media it may have become) is dropped: the step needs a new one.
                    onClick={() => {
                      clearFile();
                      setStep(STEP_PHOTO);
                    }}
                  >
                    <Icon name="add_a_photo" className="text-[1rem] leading-none" />
                    {t('upload.chooseAnotherPhoto')}
                  </Button>
                ) : null}
                {uploadedMedia && !needsAnotherPhoto(submitError) ? (
                  <p className="m-0 flex items-start gap-sm rounded-2xl bg-surface-container-low p-md text-body-md text-on-surface-variant [overflow-wrap:anywhere]">
                    <Icon name="cloud_done" className="text-[1.125rem] leading-none text-secondary" />
                    {/* "Fix the details" only when they are at fault; else only that the photo is kept. */}
                    {t(detailsAtFault(submitError) ? 'upload.retryHint' : 'upload.retryHintKept')}
                  </p>
                ) : null}
              </div>
            ) : null}

            {phase === 'creating' ? (
              <div className="mt-md">
                <LoadingState label={t('upload.creatingSpot')} />
              </div>
            ) : null}
          </StepPanel>

          {/* Footer — Back / Next / Submit */}
          <div className="mt-lg flex items-center justify-between gap-sm tight:flex-wrap">
            <Button
              type="button"
              variant="ghost"
              onClick={goBack}
              disabled={step === STEP_PHOTO || pending}
            >
              <Icon name="arrow_back" className="text-[1rem] leading-none" />
              {t('upload.back')}
            </Button>

            {step < STEP_REVIEW ? (
              <Button key="next" type="button" onClick={() => void goNext()} disabled={preparingPhoto}>
                {t('upload.next')}
                <Icon name="arrow_forward" className="text-[1rem] leading-none" />
              </Button>
            ) : (
              <Button
                key="submit"
                ref={submitButtonRef}
                // After a cancel the focus comes here a moment after the status line has changed,
                // which can cut that announcement short: the button carries it as its description.
                aria-describedby={uploadCancelled ? uploadStatusId : undefined}
                type="button"
                // The second click of a double click on "Continue" must not share unseen.
                onClick={(event) => {
                  if (event.detail > 1) return;
                  void submitCreate();
                }}
                busy={pending}
              >
                {pending ? (
                  <Icon
                    name="progress_activity"
                    className="text-[1rem] leading-none motion-safe:animate-spin"
                  />
                ) : null}
                {phase === 'uploading'
                  ? t('upload.uploading')
                  : phase === 'creating'
                    ? t('upload.submitting')
                    : t('upload.submit')}
              </Button>
            )}
          </div>
        </fieldset>

        {phase === 'uploading' && uploadPercent !== null ? (
          <UploadProgress percent={uploadPercent} onCancel={cancelUpload} />
        ) : null}
        {/* The upload's live region. It stays in the page while empty (`empty:sr-only`, not hidden),
            so a screen reader announces its text when it changes: the start of the upload, which
            the bar does not announce, and the user's cancel. */}
        <p
          id={uploadStatusId}
          role="status"
          className={phase === 'uploading' ? 'sr-only' : 'm-0 mt-sm text-body-md text-on-surface-variant empty:sr-only'}
        >
          {phase === 'uploading' ? t('upload.uploadingPhoto') : uploadCancelled ? t('upload.uploadCancelled') : ''}
        </p>
      </div>
    </WizardContainer>
    </>
  );
}

/* ------------------------------------------------------------------------- */
/* Wizard chrome                                                              */
/* ------------------------------------------------------------------------- */

function WizardContainer({ children }: { children: ReactNode }) {
  return (
    <div className="mx-auto w-full max-w-3xl min-w-0 px-md py-lg text-on-background md:px-xl">
      {children}
    </div>
  );
}

function WizardHeader({
  step,
  headingRef,
}: {
  step: number;
  headingRef: RefObject<HTMLHeadingElement | null>;
}) {
  const { t } = useTranslation('media');
  const progress = ((step + 1) / TOTAL_STEPS) * 100;
  const stepCountId = useId();
  const stepTitles = [
    t('upload.stepPhoto'),
    t('upload.stepLocation'),
    t('upload.stepDetails'),
    t('upload.stepReview'),
  ];
  return (
    <div className="mb-lg">
      <p className="m-0 flex items-center gap-xs text-label-md font-semibold uppercase tracking-wider text-primary">
        <Icon name="add_location_alt" className="text-[1rem] leading-none" />
        {t('upload.title')}
      </p>
      <div className="mt-sm flex flex-wrap items-end justify-between gap-sm">
        <h1
          ref={headingRef}
          tabIndex={-1}
          // Each new step moves the focus here: the title is read with its place in the four steps.
          aria-describedby={stepCountId}
          className="m-0 text-headline-lg-mobile text-on-surface focus:outline-none md:text-headline-lg"
        >
          {stepTitles[step]}
        </h1>
        <span id={stepCountId} className="text-label-md font-semibold text-on-surface-variant">
          {t('upload.stepOf', { current: step + 1, total: TOTAL_STEPS })}
        </span>
      </div>
      <p className="m-0 mt-xs text-body-md text-on-surface-variant">{t('upload.subtitle')}</p>
      <div
        className="mt-md h-1.5 w-full overflow-hidden rounded-full bg-surface-container-high"
        role="progressbar"
        aria-valuenow={step + 1}
        aria-valuemin={1}
        aria-valuemax={TOTAL_STEPS}
        aria-label={t('upload.stepProgressAria', { current: step + 1, total: TOTAL_STEPS })}
      >
        <div
          className="h-full rounded-full bg-primary motion-safe:transition-[width] motion-safe:duration-fluid motion-safe:ease-out"
          style={{ width: `${progress}%` }}
        />
      </div>
    </div>
  );
}

/**
 * The photo upload's progress (D-X3): a determinate bar with the percent sent, and Cancel while
 * bytes are still being sent. At 100 % the server is working on the photo: the button says so and
 * cannot cancel any more. It sits below the wizard's buttons, so on a phone it scrolls itself into
 * view, clear of the tab bar fixed over the bottom of the screen.
 */
function UploadProgress({ percent, onCancel }: { percent: number; onCancel: () => void }) {
  const { t } = useTranslation('media');
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    ref.current?.scrollIntoView?.({ block: 'center' });
  }, []);
  const sent = percent >= 100;
  const percentText = t('upload.uploadPercent', { percent });
  return (
    <div
      ref={ref}
      data-testid="upload-progress"
      className="mt-md flex flex-col gap-sm rounded-2xl bg-surface-container-low p-md"
    >
      <div className="flex items-center justify-between gap-sm text-body-md text-on-surface">
        <span id="upload-progress-label">{t('upload.uploadingPhoto')}</span>
        <span aria-hidden="true" className="text-label-md font-semibold text-on-surface-variant">
          {percentText}
        </span>
      </div>
      <div
        role="progressbar"
        aria-labelledby="upload-progress-label"
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={percent}
        aria-valuetext={percentText}
        className="h-1.5 w-full overflow-hidden rounded-full bg-surface-container-high"
      >
        <div className="h-full rounded-full bg-primary" style={{ width: `${percent}%` }} />
      </div>
      {/* At 100 % it says so and does nothing, but keeps the focus it may have: `aria-disabled`, not
          `disabled`. The block scrolls in under the finger that tapped "Upload & create spot", so
          the second tap of a double tap is not a cancel. */}
      <Button
        type="button"
        variant="secondary"
        className="aria-disabled:opacity-60"
        aria-disabled={sent}
        onClick={(event) => {
          if (event.detail > 1) return;
          onCancel();
        }}
      >
        {sent ? t('upload.processingPhoto') : t('upload.cancelUpload')}
      </Button>
    </div>
  );
}

function StepPanel({
  active,
  title,
  description,
  children,
}: {
  active: boolean;
  title: string;
  description: string;
  children: ReactNode;
}) {
  if (!active) return null;
  return (
    <Surface level="card" className="rounded-3xl p-lg motion-safe:animate-fade-in-up">
      <div className="mb-md">
        <h2 className="m-0 text-title-lg text-on-surface">{title}</h2>
        <p className="m-0 mt-xs text-body-md text-on-surface-variant">{description}</p>
      </div>
      {children}
    </Surface>
  );
}

/* ------------------------------------------------------------------------- */
/* Review summary                                                             */
/* ------------------------------------------------------------------------- */

function ReviewSummary({
  previewUrl,
  fileName,
  fileSize,
  uploaded,
  values,
  hasCoords,
  latValue,
  lngValue,
}: {
  previewUrl: string | null;
  fileName: string | null;
  fileSize: number | null;
  uploaded: boolean;
  values: CreateSpotFormValues;
  hasCoords: boolean;
  latValue: number | null;
  lngValue: number | null;
}) {
  const { t } = useTranslation('media');
  const description = (values.description ?? '').trim();
  const descriptionSnippet =
    description.length > 140 ? `${description.slice(0, 140)}…` : description;

  return (
    <div className="flex flex-col gap-md">
      {/* Photo preview */}
      <div className="flex flex-col gap-sm rounded-2xl bg-surface-container-low p-md sm:flex-row sm:items-center">
        <div className="h-28 w-full shrink-0 overflow-hidden rounded-xl bg-surface-container-high sm:w-40">
          {previewUrl ? (
            <img src={previewUrl} alt={t("upload.reviewPreviewAlt")} className="h-full w-full object-cover" />
          ) : (
            <div className="flex h-full w-full items-center justify-center text-on-surface-variant">
              <Icon name="image" className="text-[2rem] leading-none" />
            </div>
          )}
        </div>
        <div className="min-w-0 flex-1">
          <p className="m-0 truncate text-body-md font-semibold text-on-surface">
            {fileName ?? t('upload.photoFallback')}
          </p>
          {fileSize !== null ? (
            <p className="m-0 mt-xs text-label-sm text-on-surface-variant">
              {formatFileSize(fileSize)}
            </p>
          ) : null}
          {uploaded ? (
            <div className="mt-sm">
              <SoftBadge tone="success" icon="cloud_done">
                {t('upload.reviewUploadedReuse')}
              </SoftBadge>
            </div>
          ) : null}
        </div>
      </div>

      <ReviewRow icon="my_location" label={t("upload.reviewCoordinates")}>
        {hasCoords && latValue !== null && lngValue !== null
          ? `${latValue.toFixed(6)}, ${lngValue.toFixed(6)}`
          : t('upload.notSet')}
      </ReviewRow>

      {values.addressText && values.addressText.trim() !== '' ? (
        <ReviewRow icon="home_pin" label={t("upload.reviewAddress")}>
          {values.addressText}
        </ReviewRow>
      ) : null}

      {descriptionSnippet !== '' ? (
        <ReviewRow icon="description" label={t("upload.reviewDescription")}>
          {descriptionSnippet}
        </ReviewRow>
      ) : null}

      <ReviewRow icon="directions_car" label={t("upload.reviewVehicles")}>
        {values.suitableVehicleTypes.length > 0 ? (
          <span className="flex flex-wrap gap-xs">
            {values.suitableVehicleTypes.map((type) => (
              <SoftBadge key={type} tone="neutral">
                {enumLabel(type, t)}
              </SoftBadge>
            ))}
          </span>
        ) : (
          '—'
        )}
      </ReviewRow>

      <ReviewRow icon="local_parking" label={t("upload.parkingContext")}>
        {values.parkingContext ? enumLabel(values.parkingContext, t, ['parkingContext']) : '—'}
      </ReviewRow>

      <ReviewRow icon="gavel" label={t("upload.legalStatus")}>
        {values.legalStatus ? (
          <SoftBadge tone={LEGAL_STATUS_META[values.legalStatus].tone}>
            {enumLabel(values.legalStatus, t, ['legalStatus'])}
          </SoftBadge>
        ) : (
          '—'
        )}
      </ReviewRow>

      {values.legalStatus === 'ILLEGAL_OR_RISKY' && values.violationReasons.length > 0 ? (
        <ReviewRow icon="warning" label={t("upload.reviewViolations")}>
          <span className="flex flex-wrap gap-xs">
            {values.violationReasons.map((reason) => (
              <SoftBadge key={reason} tone="danger" icon="warning">
                {enumLabel(reason, t, ['violationReason'])}
              </SoftBadge>
            ))}
          </span>
        </ReviewRow>
      ) : null}
    </div>
  );
}

function ReviewRow({
  icon,
  label,
  children,
}: {
  icon: string;
  label: string;
  children: ReactNode;
}) {
  return (
    <div className="flex items-start gap-md tight:flex-col tight:items-stretch rounded-2xl bg-surface-container-low px-md py-sm">
      <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-surface-container-high">
        <Icon name={icon} className="text-[1.125rem] leading-none text-primary" />
      </span>
      <div className="min-w-0 flex-1">
        <p className="m-0 text-label-sm uppercase tracking-wider text-on-surface-variant">{label}</p>
        {/* A pasted link has no break opportunity: it wraps here instead of pushing the step off screen. */}
        <div className="mt-xs text-body-md text-on-surface [overflow-wrap:anywhere]">{children}</div>
      </div>
    </div>
  );
}

/* ------------------------------------------------------------------------- */
/* Success                                                                    */
/* ------------------------------------------------------------------------- */

function SuccessPanel({ spot }: { spot: Spot }) {
  const { t } = useTranslation('media');
  const headingRef = useRef<HTMLHeadingElement>(null);
  // The button that shared the spot, which had the focus, is gone. Safari does not focus a pressed
  // button but the page around it.
  useEffect(() => {
    const heading = headingRef.current;
    if (!heading) return;
    const focused = document.activeElement;
    if (focused instanceof HTMLElement && focused.contains(heading)) focused.blur();
    moveLostFocus(heading);
  }, []);
  return (
    <Surface level="raised" className="rounded-3xl p-lg">
      <div className="flex flex-col items-center gap-md py-lg text-center">
        <span className="flex h-20 w-20 items-center justify-center rounded-full bg-secondary-container text-on-secondary-container">
          <Icon name="check" className="text-[2.5rem] leading-none" />
        </span>
        <h2 ref={headingRef} className="m-0 text-headline-md text-on-surface">
          {t('upload.successTitle')}
        </h2>
        <StatusBadge status={spot.status} label={spotStatusLabel(spot.status, t)} />
        {spot.status === 'PENDING_VALIDATION' ? (
          <p className="m-0 max-w-sm text-body-md text-on-surface">{t('parking:mySpots.pendingValidationNote')}</p>
        ) : null}
        <p className="m-0 max-w-sm text-body-md text-on-surface-variant">
          {t('upload.successRedirect')}
        </p>
        <Link
          to={`/spots/${spot.id}`}
          className="inline-flex items-center gap-sm rounded-full bg-primary px-lg py-sm text-label-md text-on-primary no-underline shadow-sm transition-all duration-std hover:bg-primary/90"
        >
          {t('upload.viewSpotNow')}
          <Icon name="arrow_forward" className="text-[1rem] leading-none" />
        </Link>
      </div>
    </Surface>
  );
}

/* ------------------------------------------------------------------------- */
/* Field building blocks                                                      */
/* ------------------------------------------------------------------------- */

/** A field's message: announced when it appears, and read with the field through its `id`. */
function FieldError({ id, error }: { id: string; error?: string }) {
  if (!error) return null;
  return (
    <span id={id} role="alert" className="text-label-sm text-error">
      {error}
    </span>
  );
}

/** How much of its limit a text uses. Nothing is cut off: a longer text is refused on "Continue". */
function CharacterCount({ id, text = '', max }: { id: string; text?: string; max: number }) {
  const { t } = useTranslation('media');
  const count = text.trim().length;
  return (
    <span
      id={id}
      className={cn('self-end text-label-sm', count > max ? 'text-error' : 'text-on-surface-variant')}
    >
      {t('upload.characterCount', { count, max })}
    </span>
  );
}

/**
 * A set of options under one name. A message belongs to a `radiogroup` as a whole; a plain
 * `group` cannot be invalid, so there each checkbox carries it (`<id>-error`).
 */
function FieldGroup({
  id: givenId,
  role = 'group',
  label,
  hint,
  error,
  children,
}: {
  id?: string;
  role?: 'group' | 'radiogroup';
  label: string;
  hint?: string;
  error?: string;
  children: ReactNode;
}) {
  const ownId = useId();
  const id = givenId ?? ownId;
  const errorId = `${id}-error`;
  const radios = role === 'radiogroup';
  return (
    <div
      role={role}
      aria-labelledby={`${id}-label`}
      aria-describedby={describedBy(hint && `${id}-hint`, radios && error && errorId)}
      aria-invalid={radios && error ? true : undefined}
      className="flex flex-col gap-xs"
    >
      <span id={`${id}-label`} className="text-label-md font-semibold text-on-surface">{label}</span>
      {hint ? (
        <span id={`${id}-hint`} className="text-label-sm text-on-surface-variant">{hint}</span>
      ) : null}
      <div className="mt-xs">{children}</div>
      <FieldError id={errorId} error={error} />
    </div>
  );
}

const TONE_SELECTED: Record<BadgeTone, string> = {
  primary: 'peer-checked:border-primary peer-checked:bg-primary-fixed peer-checked:text-on-primary-fixed',
  success:
    'peer-checked:border-secondary peer-checked:bg-secondary-container peer-checked:text-on-secondary-container',
  warning:
    'peer-checked:border-tertiary peer-checked:bg-tertiary-container/30 peer-checked:text-tertiary',
  danger: 'peer-checked:border-error peer-checked:bg-error/10 peer-checked:text-error',
  neutral: 'peer-checked:border-on-surface-variant peer-checked:bg-surface-container-high',
};

function SelectionCard({
  type,
  value,
  icon,
  label,
  description,
  tone = 'primary',
  errorId,
  registration,
}: {
  type: 'checkbox' | 'radio';
  value: string;
  icon: string;
  label: string;
  description?: string;
  tone?: BadgeTone;
  /** The message of a refused checkbox group. */
  errorId?: string;
  registration: UseFormRegisterReturn;
}) {
  return (
    <label className="cursor-pointer">
      <input
        type={type}
        value={value}
        className="peer sr-only"
        aria-invalid={errorId ? true : undefined}
        aria-describedby={errorId}
        {...registration}
      />
      <span
        className={cn(
          'flex h-full flex-col gap-xs rounded-xl border border-outline-variant bg-surface p-md text-on-surface-variant transition-colors duration-std',
          'hover:border-primary/40 peer-focus-visible:ring-2 peer-focus-visible:ring-primary',
          TONE_SELECTED[tone],
        )}
      >
        <span className="flex items-center gap-sm">
          <Icon name={icon} className="text-[1.125rem] leading-none" />
          <span className="text-body-md font-semibold">{label}</span>
        </span>
        {description ? <span className="text-label-sm">{description}</span> : null}
      </span>
    </label>
  );
}

function SelectionChip({
  value,
  label,
  registration,
}: {
  value: string;
  label: string;
  registration: UseFormRegisterReturn;
}) {
  return (
    <label className="cursor-pointer">
      <input type="checkbox" value={value} className="peer sr-only" {...registration} />
      <span
        className={cn(
          'inline-flex items-center gap-xs rounded-full border border-outline-variant bg-surface px-md py-sm text-label-md text-on-surface-variant transition-colors duration-std',
          'hover:border-primary/40 peer-focus-visible:ring-2 peer-focus-visible:ring-primary',
          'peer-checked:border-error peer-checked:bg-error/10 peer-checked:text-error',
        )}
      >
        {label}
      </span>
    </label>
  );
}

function SelectField({
  label,
  error,
  registration,
  options,
}: {
  label: string;
  error?: string;
  registration: UseFormRegisterReturn;
  options: readonly string[];
}) {
  const { t } = useTranslation('media');
  const id = useId();
  const errorId = `${id}-error`;
  return (
    <div className="flex flex-col gap-xs">
      <label htmlFor={id} className="text-label-md font-semibold text-on-surface">{label}</label>
      <select
        id={id}
        aria-invalid={error ? true : undefined}
        aria-describedby={error ? errorId : undefined}
        className={cn(
          'w-full rounded-lg border bg-surface px-md py-sm text-body-md text-on-surface shadow-sm',
          'focus:outline-none focus:ring-1',
          error ? 'border-error focus:ring-error' : 'border-control-border focus:border-primary focus:ring-primary',
        )}
        {...registration}
      >
        <option value="">{t("upload.selectOption")}</option>
        {options.map((option) => (
          <option key={option} value={option}>
            {enumLabel(option, t, ['parkingContext'])}
          </option>
        ))}
      </select>
      <FieldError id={errorId} error={error} />
    </div>
  );
}

function TextAreaField({
  label,
  placeholder,
  error,
  registration,
  text,
  max,
}: {
  label: string;
  placeholder?: string;
  error?: string;
  registration: UseFormRegisterReturn;
  text?: string;
  max: number;
}) {
  const id = useId();
  const errorId = `${id}-error`;
  const countId = `${id}-count`;
  return (
    <div className="flex flex-col gap-xs">
      <label htmlFor={id} className="text-label-md font-semibold text-on-surface">{label}</label>
      <textarea
        id={id}
        rows={3}
        aria-invalid={error ? true : undefined}
        aria-describedby={describedBy(error && errorId, countId)}
        placeholder={placeholder}
        className={cn(
          'w-full rounded-lg border bg-surface px-md py-sm text-body-md text-on-surface shadow-sm',
          'placeholder:text-outline focus:outline-none focus:ring-1',
          error ? 'border-error focus:ring-error' : 'border-control-border focus:border-primary focus:ring-primary',
        )}
        {...registration}
      />
      <CharacterCount id={countId} text={text} max={max} />
      <FieldError id={errorId} error={error} />
    </div>
  );
}
