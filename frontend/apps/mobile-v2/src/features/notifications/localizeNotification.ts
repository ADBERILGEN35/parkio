import type { AppNotification } from '@parkio/types';
import type { Translator } from '@/i18n/LocaleProvider';
import type { TranslationKey } from '@/i18n/translations';
import { isKnownRejectionCode } from '@/lib/getRejectionPresentation';

export interface NotificationCopy {
  title: string;
  body: string;
}

/** Codes whose own sentence adds nothing to "rejected by a moderator" or "did not pass the check". */
const GENERIC_REJECTION_CODES = new Set(['OTHER', 'MANUAL_MODERATOR_REJECTION']);

const SCORE = /^\d{1,3}$/;

const POINTS = /^\d{1,9}$/;

/**
 * Title and body in the app's language. notification-service stores the text in the language the
 * user had when it was created, plus `messageKey` and its variables in the metadata; the keys below
 * are rendered again from those, so a later language change reaches them. Anything else, and any
 * notice whose variables this build does not understand, keeps the server's text.
 */
export function localizeNotification(notification: AppNotification, t: Translator): NotificationCopy {
  const stored = { title: notification.title, body: notification.body };
  const meta = notification.metadata ?? {};
  switch (meta.messageKey) {
    case 'trustIncreased': {
      const { previousScore, newScore } = meta;
      if (!SCORE.test(previousScore ?? '') || !SCORE.test(newScore ?? '')) return stored;
      return {
        title: t('notifications.message.trustIncreased.title'),
        body: t('notifications.message.trustIncreased.body', { previousScore, newScore }),
      };
    }
    case 'spotReviewFailed':
      return {
        title: t('notifications.message.spotReviewFailed.title'),
        body: t('notifications.message.spotReviewFailed.body'),
      };
    case 'spotPublished': {
      // The share's reward joins the notice a moment after the publication, so the points can be absent.
      const { points } = meta;
      if (points !== undefined && !POINTS.test(points)) return stored;
      return {
        title: t('notifications.message.spotPublished.title'),
        body: points
          ? t('notifications.message.spotPublished.bodyWithPoints', { points })
          : t('notifications.message.spotPublished.body'),
      };
    }
    case 'spotRejected': {
      const decidedBy =
        meta.source === 'AI'
          ? t('notifications.message.spotRejected.byAi')
          : meta.source === 'MODERATOR'
            ? t('notifications.message.spotRejected.byModerator')
            : null;
      const code = meta.reasonCode?.trim();
      if (!decidedBy || !code || !isKnownRejectionCode(code)) return stored;
      const reason = GENERIC_REJECTION_CODES.has(code)
        ? t('notifications.message.spotRejected.seeWhy')
        : t(`rejection.codes.${code}` as TranslationKey);
      return {
        title: t('notifications.message.spotRejected.title'),
        body: `${decidedBy} ${reason}`,
      };
    }
    case 'appealAcceptedNotRestored': {
      // An accepted suspension appeal that lifted nothing (C3 "Appeal outcome", D-A5): the
      // decision is reversed, a later suspension stands. Points and trust join once given back.
      const { points, previousScore, newScore } = meta;
      if (points !== undefined && !POINTS.test(points)) return stored;
      if (newScore !== undefined && (!SCORE.test(previousScore ?? '') || !SCORE.test(newScore))) {
        return stored;
      }
      const sentences = [t('notifications.message.appealAcceptedNotRestored.body')];
      if (points) sentences.push(t('notifications.message.appealAcceptedNotRestored.pointsBack', { points }));
      if (newScore) {
        sentences.push(
          t('notifications.message.appealAcceptedNotRestored.trustBack', { previousScore, newScore }),
        );
      }
      sentences.push(t('notifications.message.appealAcceptedNotRestored.laterSuspension'));
      return {
        title: t('notifications.message.appealAcceptedNotRestored.title'),
        body: sentences.join(' '),
      };
    }
    default:
      return stored;
  }
}
