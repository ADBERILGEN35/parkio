import {
  MEDIA_MAX_FILE_SIZE_BYTES,
  buildCreateSpotFormSchema,
  isAllowedImageType,
  isStrongPassword,
  isWithinPasswordByteLimit,
  passwordRequirementState,
  type ForgotPasswordFormValues,
  type LoginFormValues,
  type RegisterProfileFormValues,
  type ResetPasswordFormValues,
  type ChangePasswordFormValues,
} from '@parkio/validation';
import { z } from 'zod';

/** Minimal t signature used by schema factories (i18next TFunction compatible). */
export type SchemaTranslate = (key: string, options?: Record<string, unknown>) => string;

function createPasswordSchema(t: SchemaTranslate) {
  return z
    .string()
    .min(12, t('validation:password.minLength'))
    .max(100)
    .refine(isWithinPasswordByteLimit, {
      message: t('validation:password.maxBytes'),
    })
    .refine(isStrongPassword, {
      message: t('validation:password.strong'),
    });
}

export function createLoginSchema(t: SchemaTranslate) {
  return z.object({
    email: z.string().email(t('validation:email.invalid')),
    password: z.string().min(1, t('validation:password.required')),
  });
}

export function createForgotPasswordSchema(t: SchemaTranslate) {
  return z.object({
    email: z.string().email(t('validation:email.invalid')).max(255),
  });
}

export function createResetPasswordSchema(t: SchemaTranslate) {
  const passwordSchema = createPasswordSchema(t);
  return z
    .object({
      password: passwordSchema,
      confirmPassword: z.string().min(1, t('validation:password.confirm')),
    })
    .refine((data) => data.password === data.confirmPassword, {
      message: t('validation:password.mismatch'),
      path: ['confirmPassword'],
    });
}

export function createChangePasswordSchema(t: SchemaTranslate) {
  const passwordSchema = createPasswordSchema(t);
  return z
    .object({
      currentPassword: z.string().min(1, t('validation:password.currentRequired')),
      password: passwordSchema,
      confirmPassword: z.string().min(1, t('validation:password.confirm')),
    })
    .refine((data) => data.password === data.confirmPassword, {
      message: t('validation:password.mismatch'),
      path: ['confirmPassword'],
    });
}

export function createRegisterProfileSchema(t: SchemaTranslate) {
  const passwordSchema = createPasswordSchema(t);
  return z
    .object({
      displayName: z
        .string()
        .trim()
        .min(2, t('validation:displayName.min'))
        .max(50, t('validation:displayName.max')),
      email: z.string().email(t('validation:email.invalid')).max(255),
      phoneNumber: z
        .string()
        .trim()
        .max(32, t('validation:phoneNumber.max'))
        .optional(),
      password: passwordSchema,
      confirmPassword: z.string().min(1, t('validation:password.confirm')),
      termsAccepted: z.boolean().refine((value) => value === true, {
        message: t('validation:terms.required'),
      }),
    })
    .refine((data) => data.password === data.confirmPassword, {
      message: t('validation:password.mismatch'),
      path: ['confirmPassword'],
    });
}

/** Localized photo checks of the upload wizard: the rules of `mediaUploadSchema` in @parkio/validation. */
export function createMediaUploadSchema(t: SchemaTranslate) {
  return z.object({
    file: z
      .instanceof(File)
      .refine((f) => f.size > 0, t('media:upload.choosePhoto'))
      .refine((f) => isAllowedImageType(f.type), { message: t('media:upload.unsupportedType') })
      .refine((f) => f.size <= MEDIA_MAX_FILE_SIZE_BYTES, t('media:upload.fileTooLarge')),
  });
}

/** Localized create-spot form of the upload wizard: the rules of `createSpotFormSchema` in @parkio/validation. */
export function createCreateSpotFormSchema(t: SchemaTranslate) {
  return buildCreateSpotFormSchema({
    latitudeRequired: t('media:upload.validation.latitudeRequired'),
    latitudeRange: t('media:upload.validation.latitudeRange'),
    longitudeRequired: t('media:upload.validation.longitudeRequired'),
    longitudeRange: t('media:upload.validation.longitudeRange'),
    addressMax: t('media:upload.validation.addressMax'),
    descriptionMax: t('media:upload.validation.descriptionMax'),
    vehicleTypesMin: t('media:upload.validation.vehicleTypesMin'),
    parkingContextRequired: t('media:upload.validation.parkingContextRequired'),
    legalStatusRequired: t('media:upload.validation.legalStatusRequired'),
    illegalNotAllowed: t('media:upload.validation.illegalNotAllowed'),
  });
}

export type PasswordRequirementId = keyof ReturnType<typeof passwordRequirementState>;

/** Localized password requirement checklist for register/reset UIs. */
export function getPasswordRequirements(t: SchemaTranslate) {
  return [
    { id: 'length' as const, label: t('validation:password.requirements.length') },
    { id: 'lowercase' as const, label: t('validation:password.requirements.lowercase') },
    { id: 'uppercase' as const, label: t('validation:password.requirements.uppercase') },
    { id: 'digit' as const, label: t('validation:password.requirements.digit') },
    { id: 'notCommon' as const, label: t('validation:password.requirements.notCommon') },
  ];
}

export type {
  LoginFormValues,
  RegisterProfileFormValues,
  ForgotPasswordFormValues,
  ResetPasswordFormValues,
  ChangePasswordFormValues,
};
