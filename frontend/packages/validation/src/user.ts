import { z } from 'zod';
import { VEHICLE_TYPES, type SmartReturnSettings } from '@parkio/types';

// Mirrors user-service UserPreference.MIN_RADIUS_METERS / MAX_RADIUS_METERS.
export const PREFERRED_RADIUS_MIN_METERS = 100;
export const PREFERRED_RADIUS_MAX_METERS = 50_000;
export const SMART_RETURN_LEAD_MINUTES_MIN = 5;
export const SMART_RETURN_LEAD_MINUTES_MAX = 120;

/** Mirrors the server's display name (C22): no control character, then 2 to 50 characters once stripped. */
export const DISPLAY_NAME_MIN_LENGTH = 2;
export const DISPLAY_NAME_MAX_LENGTH = 50;

/** Whether `value` holds a control character (Unicode category Cc: U+0000 to U+001F, U+007F to U+009F). */
export function hasControlCharacter(value: string): boolean {
  for (let index = 0; index < value.length; index += 1) {
    const code = value.charCodeAt(index);
    if (code <= 0x1f || (code >= 0x7f && code <= 0x9f)) {
      return true;
    }
  }
  return false;
}

/**
 * Java's `Character.isWhitespace`: what the server's `String.strip()` takes off both ends of a name. Unlike
 * JavaScript's `trim()`, it keeps the no-break spaces (U+00A0, U+2007, U+202F) and U+FEFF.
 */
function isJavaWhitespace(code: number): boolean {
  return (
    (code >= 0x09 && code <= 0x0d) ||
    (code >= 0x1c && code <= 0x20) ||
    code === 0x1680 ||
    (code >= 0x2000 && code <= 0x200a && code !== 0x2007) ||
    code === 0x2028 ||
    code === 0x2029 ||
    code === 0x205f ||
    code === 0x3000
  );
}

/** `value` as auth-service and user-service store a display name: stripped at both ends as Java does. */
export function stripDisplayName(value: string): string {
  let start = 0;
  let end = value.length;
  while (start < end && isJavaWhitespace(value.charCodeAt(start))) {
    start += 1;
  }
  while (end > start && isJavaWhitespace(value.charCodeAt(end - 1))) {
    end -= 1;
  }
  return value.slice(start, end);
}

/**
 * Whether auth-service and user-service accept `value` as a display name (C22). A control character anywhere
 * refuses it as sent, so a trailing newline is never trimmed into a valid name; otherwise the stripped name
 * must be 2 to 50 UTF-16 units, as Java counts them. (Names stored before the rule still load on the server.)
 */
export function isValidDisplayName(value: string): boolean {
  if (hasControlCharacter(value)) {
    return false;
  }
  const length = stripDisplayName(value).length;
  return length >= DISPLAY_NAME_MIN_LENGTH && length <= DISPLAY_NAME_MAX_LENGTH;
}

/**
 * Why a display name a profile form would send is refused: the issue the form shows (C22). A control
 * character has the registration form's message (`registerProfileSchema`).
 */
function displayNameIssue(value: string): z.IssueData {
  if (hasControlCharacter(value)) {
    return { code: z.ZodIssueCode.custom, message: 'Name must not contain control characters' };
  }
  return stripDisplayName(value).length < DISPLAY_NAME_MIN_LENGTH
    ? {
        code: z.ZodIssueCode.too_small,
        minimum: DISPLAY_NAME_MIN_LENGTH,
        type: 'string',
        inclusive: true,
        message: 'Display name must be at least 2 characters',
      }
    : {
        code: z.ZodIssueCode.too_big,
        maximum: DISPLAY_NAME_MAX_LENGTH,
        type: 'string',
        inclusive: true,
        message: 'Display name must be at most 50 characters',
      };
}

/**
 * Profile edit form of a profile whose stored display name is `storedDisplayName` (C22, profile edit).
 * Empty strings mean "not provided": the forms leave an empty name out (phone and city: empty clears).
 *
 * The display name passes when it is the stored name (compared as user-service compares it, stripped at both
 * ends, so a name stored before C22 still saves with the rest of the form), when it is empty, or when
 * user-service accepts it as a new name (`isValidDisplayName`). Its issue codes: `custom` for a control
 * character, `too_small` and `too_big` for the length. It comes out as the stored name when unchanged,
 * otherwise as user-service stores it (`stripDisplayName`).
 *
 * "Unchanged" is checked first: the stored name as it is passes even when JavaScript's `trim()` empties it
 * (U+00A0, U+2007, U+202F and U+FEFF stay under Java's `strip()`; the old `trim()` rule kept U+3000).
 */
export function createProfileUpdateSchema(storedDisplayName?: string | null) {
  const stored = storedDisplayName ?? '';
  const isEmpty = (value: string) => value.trim() === '';
  const isStored = (value: string) => stripDisplayName(value) === stripDisplayName(stored);
  const isUnchanged = (value: string) => value === stored || (!isEmpty(value) && isStored(value));
  return z.object({
    displayName: z
      .string()
      .superRefine((value, context) => {
        if (!isUnchanged(value) && !isEmpty(value) && !isValidDisplayName(value)) {
          context.addIssue(displayNameIssue(value));
        }
      })
      .transform((value) => {
        if (isUnchanged(value)) return stored;
        return isEmpty(value) ? '' : stripDisplayName(value);
      }),
    phoneNumber: z.string().trim().max(32, 'Phone number must be at most 32 characters'),
    city: z.string().trim().max(100, 'City must be at most 100 characters'),
  });
}

export const preferencesUpdateSchema = z.object({
  preferredLocale: z.enum(['tr', 'en']).optional(),
  preferredRadiusMeters: z.coerce
    .number()
    .int('Radius must be a whole number')
    .min(PREFERRED_RADIUS_MIN_METERS, `Radius must be at least ${PREFERRED_RADIUS_MIN_METERS} m`)
    .max(PREFERRED_RADIUS_MAX_METERS, `Radius must be at most ${PREFERRED_RADIUS_MAX_METERS} m`),
  notificationsEnabled: z.boolean(),
});

/** Mirrors user-service `UserVehicleProfile.PLATE_MAX_LENGTH`, counted on the stored form. */
export const PLATE_MAX_LENGTH = 16;

/**
 * The form user-service stores a plate in: trimmed, then upper-cased with the locale-independent
 * Unicode mapping (Java `toUpperCase(Locale.ROOT)`), so "ı" and "i" both become "I" whatever the
 * device language is, and "ß" becomes "SS". Use it to show the saved value after a save.
 */
export function normalizePlate(plate: string): string {
  // Java String#trim removes only U+0000 to U+0020, so a no-break space stays, as on the server.
  // String#toUpperCase is locale-independent by specification, unlike toLocaleUpperCase.
  let start = 0;
  let end = plate.length;
  while (start < end && plate.charCodeAt(start) <= 0x20) start += 1;
  while (end > start && plate.charCodeAt(end - 1) <= 0x20) end -= 1;
  return plate.slice(start, end).toUpperCase();
}

/*
 * One phone and plate rule for user-service, web and mobile. "Whitespace" is the Unicode
 * White_Space property (`\p{White_Space}` here, `\p{IsWhite_Space}` in Java), so a no-break or an
 * ideographic space is removed too, wherever it stands (there is no separate trim step). Nothing
 * else is removed: a control or format character stays and makes the value invalid. A phone
 * number takes ASCII digits only; a plate takes any Unicode letter or decimal digit, so foreign
 * plates pass and markup does not.
 */
const PHONE_SEPARATORS = /[\p{White_Space}\-.()]/gu;
const PLATE_SEPARATORS = /[\p{White_Space}\-.]/gu;

/** A normalised phone number: an optional leading `+` and 8 to 15 digits. */
export const PHONE_NUMBER_PATTERN = /^\+?[0-9]{8,15}$/;
export const PHONE_NUMBER_MIN_DIGITS = 8;
export const PHONE_NUMBER_MAX_DIGITS = 15;

/** A normalised plate: 2 to 10 letters or decimal digits. */
export const PLATE_PATTERN = /^[\p{L}\p{Nd}]{2,10}$/u;
export const PLATE_MIN_CHARACTERS = 2;
export const PLATE_MAX_CHARACTERS = 10;

/**
 * The form a phone number is sent and stored in: every whitespace character, `-`, `.`, `(` and
 * `)` removed. An empty result means "no phone" (send null).
 */
export function normalizePhoneNumber(phone: string): string {
  return phone.replace(PHONE_SEPARATORS, '');
}

/** Whether `phone` is empty ("no phone") or a phone number once normalised. */
export function isValidPhoneNumber(phone: string): boolean {
  const normalized = normalizePhoneNumber(phone);
  return normalized === '' || PHONE_NUMBER_PATTERN.test(normalized);
}

/**
 * The form a plate is sent and stored in under the phone and plate rule: upper-cased with the
 * locale-independent Unicode mapping (Java `toUpperCase(Locale.ROOT)`), so "ı" and "i" both become
 * "I" whatever the device language is and "ß" becomes "SS", then every whitespace character, `-`
 * and `.` removed. An empty result means "no plate" (send null). ({@link normalizePlate} keeps the
 * older trim and upper-case form for the screens that still use it.)
 */
export function canonicalPlate(plate: string): string {
  // String#toUpperCase is locale-independent by specification, unlike toLocaleUpperCase.
  return plate.toUpperCase().replace(PLATE_SEPARATORS, '');
}

/** Whether `plate` is empty ("no plate") or a plate once in its {@link canonicalPlate} form. */
export function isValidPlate(plate: string): boolean {
  const canonical = canonicalPlate(plate);
  return canonical === '' || PLATE_PATTERN.test(canonical);
}

const EDGE_WHITE_SPACE = /^\p{White_Space}+|\p{White_Space}+$/gu;

/**
 * Whether a phone or plate field may be saved: a value equal to the stored one (both compared with
 * leading and trailing whitespace removed) is accepted as it is, so a value stored before the rule
 * never blocks saving other fields; any other value must pass `isValid` (`isValidPhoneNumber`,
 * `isValidPlate`). Send an unchanged value as stored, not as typed.
 */
export function isAcceptableFieldValue(
  submitted: string,
  stored: string | null | undefined,
  isValid: (value: string) => boolean,
): boolean {
  return (
    submitted.replace(EDGE_WHITE_SPACE, '') === (stored ?? '').replace(EDGE_WHITE_SPACE, '') ||
    isValid(submitted)
  );
}

/** Vehicle upsert form. Empty vehicle type / plate clear the stored value (PUT replaces). */
export const vehicleUpsertSchema = z.object({
  vehicleType: z.enum(VEHICLE_TYPES).or(z.literal('')),
  plate: z
    .string()
    .trim()
    .superRefine((plate, ctx) => {
      // Upper-casing can lengthen a plate, and the server checks the length after it.
      if (normalizePlate(plate).length > PLATE_MAX_LENGTH) {
        ctx.addIssue({
          code: z.ZodIssueCode.too_big,
          maximum: PLATE_MAX_LENGTH,
          type: 'string',
          inclusive: true,
          message: `Plate must be at most ${PLATE_MAX_LENGTH} characters`,
        });
      }
    }),
});

/** Messages of the Smart Return forms. Web passes its localized copy (#675); the default is English. */
export interface SmartReturnFormMessages {
  latitudeRange: string;
  longitudeRange: string;
  homeLabelMax: string;
  timeFormat: string;
  leadMinutesInteger: string;
  leadMinutesMin: string;
  leadMinutesMax: string;
  homeRequired: string;
}

export const SMART_RETURN_FORM_MESSAGES_EN: SmartReturnFormMessages = {
  latitudeRange: 'Latitude must be between -90 and 90',
  longitudeRange: 'Longitude must be between -180 and 180',
  homeLabelMax: 'Home label must be at most 160 characters',
  timeFormat: 'Use HH:mm time',
  leadMinutesInteger: 'Lead time must be a whole number',
  leadMinutesMin: `Lead time must be at least ${SMART_RETURN_LEAD_MINUTES_MIN} minutes`,
  leadMinutesMax: `Lead time must be at most ${SMART_RETURN_LEAD_MINUTES_MAX} minutes`,
  homeRequired: 'Choose a saved home area before enabling Smart Return',
};

/** The forms' time format. user-service writes LocalTime as "HH:mm:ss"; the forms convert it first. */
const HH_MM_TIME = /^([01]\d|2[0-3]):[0-5]\d$/;

export function buildSmartReturnSettingsSchema(messages: SmartReturnFormMessages) {
  return z
    .object({
      enabled: z.boolean(),
      homeLatitude: z.coerce
        .number()
        .min(-90, messages.latitudeRange)
        .max(90, messages.latitudeRange)
        .nullable(),
      homeLongitude: z.coerce
        .number()
        .min(-180, messages.longitudeRange)
        .max(180, messages.longitudeRange)
        .nullable(),
      homeLabel: z.string().trim().max(160, messages.homeLabelMax),
      defaultReturnTime: z.string().regex(HH_MM_TIME, messages.timeFormat),
      reminderLeadMinutes: z.coerce
        .number()
        .int(messages.leadMinutesInteger)
        .min(SMART_RETURN_LEAD_MINUTES_MIN, messages.leadMinutesMin)
        .max(SMART_RETURN_LEAD_MINUTES_MAX, messages.leadMinutesMax),
    })
    .refine((v) => !v.enabled || (v.homeLatitude !== null && v.homeLongitude !== null), {
      message: messages.homeRequired,
      path: ['homeLatitude'],
    });
}

export function buildSmartReturnTodaySchema(messages: Pick<SmartReturnFormMessages, 'timeFormat'>) {
  return z.object({
    returnTime: z.string().regex(HH_MM_TIME, messages.timeFormat),
  });
}

export const smartReturnSettingsSchema = buildSmartReturnSettingsSchema(SMART_RETURN_FORM_MESSAGES_EN);

export const smartReturnTodaySchema = buildSmartReturnTodaySchema(SMART_RETURN_FORM_MESSAGES_EN);

/**
 * "HH:mm" for a time input, from user-service's ISO LocalTime ("18:30:00", or "18:30:00.5"),
 * or from "HH:mm" itself. Null for anything else (#675).
 */
export function toSmartReturnTimeInput(value: string | null | undefined): string | null {
  const match = value ? /^([01]\d|2[0-3]):([0-5]\d)(?::[0-5]\d(?:\.\d{1,9})?)?$/.exec(value) : null;
  return match ? `${match[1]}:${match[2]}` : null;
}

/** The device-local calendar day of `date`, as "YYYY-MM-DD". */
export function localDayKey(date: Date): string {
  const month = String(date.getMonth() + 1).padStart(2, '0');
  const day = String(date.getDate()).padStart(2, '0');
  return `${date.getFullYear()}-${month}-${day}`;
}

/**
 * Smart Return settings as of the local day `today` ("YYYY-MM-DD", see {@link localDayKey}).
 * An answer or plan from an earlier day counts as not answered, as in user-service, so a
 * response cached before midnight never shows yesterday's plan (#717). A response without
 * `todayDate`, from a user-service older than #717, is returned as it is.
 */
export function smartReturnSettingsOnDay(
  settings: SmartReturnSettings,
  today: string,
): SmartReturnSettings {
  if (!settings.todayDate || settings.todayDate >= today) {
    return settings;
  }
  return {
    ...settings,
    todayStatus: 'UNKNOWN',
    todayExpectedReturnAt: null,
    todayReturnCheckCompletedAt: null,
    todayNotificationSentAt: null,
    todayDate: null,
  };
}

export type ProfileUpdateFormValues = z.infer<ReturnType<typeof createProfileUpdateSchema>>;
export type PreferencesUpdateFormValues = z.infer<typeof preferencesUpdateSchema>;
export type VehicleUpsertFormValues = z.infer<typeof vehicleUpsertSchema>;
export type SmartReturnSettingsFormValues = z.infer<typeof smartReturnSettingsSchema>;
export type SmartReturnTodayFormValues = z.infer<typeof smartReturnTodaySchema>;
