import {
  SMART_RETURN_LEAD_MINUTES_MAX,
  SMART_RETURN_LEAD_MINUTES_MIN,
  buildSmartReturnSettingsSchema,
  buildSmartReturnTodaySchema,
  type SmartReturnFormMessages,
} from '@parkio/validation';
import type { SchemaTranslate } from './localized-schemas';

function smartReturnMessages(t: SchemaTranslate): SmartReturnFormMessages {
  return {
    latitudeRange: t('settings:smartReturn.validation.latitudeRange'),
    longitudeRange: t('settings:smartReturn.validation.longitudeRange'),
    homeLabelMax: t('settings:smartReturn.validation.homeLabelMax'),
    timeFormat: t('settings:smartReturn.validation.timeFormat'),
    leadMinutesInteger: t('settings:smartReturn.validation.leadMinutesInteger'),
    leadMinutesMin: t('settings:smartReturn.validation.leadMinutesMin', {
      min: SMART_RETURN_LEAD_MINUTES_MIN,
    }),
    leadMinutesMax: t('settings:smartReturn.validation.leadMinutesMax', {
      max: SMART_RETURN_LEAD_MINUTES_MAX,
    }),
    homeRequired: t('settings:smartReturn.validation.homeRequired'),
  };
}

/** Localized Smart Return settings form: the rules of `smartReturnSettingsSchema` in @parkio/validation (#675). */
export function createSmartReturnSettingsSchema(t: SchemaTranslate) {
  return buildSmartReturnSettingsSchema(smartReturnMessages(t));
}

/** Localized "today" return-time form: the rules of `smartReturnTodaySchema` in @parkio/validation (#675). */
export function createSmartReturnTodaySchema(t: SchemaTranslate) {
  return buildSmartReturnTodaySchema(smartReturnMessages(t));
}
