import type { TFunction } from 'i18next';

/**
 * Elapsed display helpers for Parking Session UI.
 * Invalid/future startedAt never yields NaN, negatives, or raw ISO strings.
 */

/** Elapsed ms since startedAt, clamped to >= 0. Null when unparseable. */
export function elapsedMsFromStartedAt(startedAt: string, now: number): number | null {
  const started = Date.parse(startedAt);
  if (!Number.isFinite(started)) {
    return null;
  }
  return Math.max(0, now - started);
}

/**
 * How long a record has run, in whole minutes and in the words of the parking history: "23 min",
 * "1 hr 35 min". `t` is the `map` namespace's.
 */
export function elapsedText(startedAt: string, now: number, t: TFunction<'map'>): string {
  const total = Math.floor((elapsedMsFromStartedAt(startedAt, now) ?? 0) / 60_000);
  const hours = Math.floor(total / 60);
  const minutes = total % 60;
  if (total === 0) return t('parkingSession.duration.underMinute');
  if (hours === 0) return t('parkingSession.duration.minutes', { minutes });
  if (minutes === 0) return t('parkingSession.duration.hours', { hours });
  return t('parkingSession.duration.hoursMinutes', { hours, minutes });
}
