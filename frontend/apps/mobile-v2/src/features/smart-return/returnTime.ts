import { isParkioApiError } from '@parkio/api-client';
import type { Translator } from '@/i18n/LocaleProvider';
import { describeApiError } from '@/lib/apiErrors';
import { parseTimeOfDay } from '@/lib/time';

/**
 * Today's expected return time, in minutes after local midnight (#682).
 * user-service accepts only an `expectedReturnAt` later than now, so every picker
 * here offers only later-today times and checks again when the user answers.
 */

/** Stepper step. */
export const RETURN_STEP_MINUTES = 15;
/** 23:59, the last return time today. */
export const LATEST_RETURN_MINUTES = 23 * 60 + 59;

/** The first minute at least one minute after `now`; null when none is left today. */
export function earliestReturnMinutes(now: Date): number | null {
  const exact =
    now.getHours() * 60 + now.getMinutes() + now.getSeconds() / 60 + now.getMilliseconds() / 60_000;
  const earliest = Math.ceil(exact + 1);
  return earliest <= LATEST_RETURN_MINUTES ? earliest : null;
}

/**
 * Where a picker starts: the given time (the saved default, or today's plan) while it is
 * still ahead, otherwise the next quarter hour ahead. Null when no time is left today.
 */
export function initialReturnMinutes(time: string | null | undefined, now: Date): number | null {
  const earliest = earliestReturnMinutes(now);
  if (earliest === null) {
    return null;
  }
  const parsed = time ? parseTimeOfDay(time) : null;
  const minutes = parsed ? parsed.hours * 60 + parsed.minutes : null;
  if (minutes !== null && minutes >= earliest) {
    return minutes;
  }
  const nextQuarter = Math.ceil(earliest / RETURN_STEP_MINUTES) * RETURN_STEP_MINUTES;
  return Math.min(nextQuarter, LATEST_RETURN_MINUTES);
}

/** One stepper press, kept between the first minute ahead and 23:59. */
export function stepReturnMinutes(value: number, delta: number, now: Date): number {
  const earliest = earliestReturnMinutes(now) ?? LATEST_RETURN_MINUTES;
  return Math.min(LATEST_RETURN_MINUTES, Math.max(earliest, value + delta));
}

/** Whether `value` is still a later-today time at `now`. */
export function isSelectableReturnMinutes(value: number, now: Date): boolean {
  const earliest = earliestReturnMinutes(now);
  return earliest !== null && value >= earliest && value <= LATEST_RETURN_MINUTES;
}

export function formatReturnMinutes(value: number): string {
  return `${String(Math.floor(value / 60)).padStart(2, '0')}:${String(value % 60).padStart(2, '0')}`;
}

/** Why an answer was not saved: user-service answers 400 when the time is no longer in the future. */
export function answerErrorMessage(error: unknown, t: Translator): string {
  return isParkioApiError(error) && error.status === 400
    ? t('smartReturn.answer.pastTime')
    : describeApiError(error, t).message;
}
