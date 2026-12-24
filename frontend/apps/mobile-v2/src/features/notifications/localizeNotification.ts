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

/** Sentences of one notice, those that apply, in order. */
function sentences(...parts: string[]): string {
  return parts.filter(Boolean).join(' ');
}

/** The points a decision took or gave: '' without points, null for points this build cannot read. */
function pointsSentence(
  meta: Record<string, string>,
  keys: { one: TranslationKey; other: TranslationKey },
  t: Translator,
): string | null {
  if (meta.points === undefined) return '';
  if (!POINTS.test(meta.points)) return null;
  return t(Number(meta.points) === 1 ? keys.one : keys.other, { points: meta.points });
}

/** The trust score a decision moved: '' without scores, null for scores this build cannot read. */
function trustSentence(meta: Record<string, string>, key: TranslationKey, t: Translator): string | null {
  if (meta.newScore === undefined) return '';
  if (!SCORE.test(meta.newScore) || !SCORE.test(meta.previousScore ?? '')) return null;
  return t(key, { previousScore: meta.previousScore, newScore: meta.newScore });
}

/** Why a share was rejected: '' for a code that only says so, null for one this build does not know. */
function rejectionReason(meta: Record<string, string>, t: Translator): string | null {
  const code = meta.reasonCode?.trim();
  if (!code || !isKnownRejectionCode(code)) return null;
  return GENERIC_REJECTION_CODES.has(code) ? '' : t(`rejection.codes.${code}` as TranslationKey);
}

/** A moderator's rejection that reached the share after it had ended did not take it down. */
function afterEnd(meta: Record<string, string>, t: Translator): string {
  return meta.appliedAfterEnd === 'true' ? t('notifications.message.spotRejected.afterEnd') : '';
}

/** System notices about a decision on the user's own share or account; the web has the same list. */
const MODERATION_SYSTEM_KEYS = new Set([
  'spotPublished',
  'spotRejected',
  'spotReviewFailed',
  'moderationCaseResolved',
  'appealResolved',
  'appealAccepted',
  'appealAcceptedNotRestored',
  'accountRestored',
]);

/** What the filter "Moderasyon" finds: not every notice of the system, such as a parking reminder. */
export function isModerationNotification({ type, metadata }: AppNotification): boolean {
  return type === 'WARNING' || (type === 'SYSTEM' && MODERATION_SYSTEM_KEYS.has(metadata?.messageKey ?? ''));
}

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
      const reason = rejectionReason(meta, t);
      if (reason === null) return stored;
      const title = t('notifications.message.spotRejected.title');
      const why = reason || t('notifications.message.spotRejected.seeWhy');
      if (meta.source === 'AI') {
        const byAi = t('notifications.message.spotRejected.byAi');
        return { title, body: sentences(byAi, why, t('rejection.shareAgain')) };
      }
      if (meta.source !== 'MODERATOR') return stored;
      const byModerator = t('notifications.message.spotRejected.byModerator');
      return {
        title,
        body:
          meta.wasPublished === 'true'
            ? sentences(byModerator, afterEnd(meta, t), reason, t('notifications.message.spotRejected.appeal'))
            : sentences(byModerator, afterEnd(meta, t), why),
      };
    }
    case 'spotRejectedPenalty': {
      // Only a moderator's rejection of a published share costs points or trust.
      const reason = rejectionReason(meta, t);
      const points = pointsSentence(
        meta,
        { one: 'notifications.message.spotRejectedPenalty.pointsOne', other: 'notifications.message.spotRejectedPenalty.points' },
        t,
      );
      const trust = trustSentence(meta, 'notifications.message.trustLowered', t);
      if (reason === null || points === null || trust === null) return stored;
      return {
        title: t('notifications.message.spotRejected.title'),
        body: sentences(
          t('notifications.message.spotRejected.byModerator'),
          afterEnd(meta, t),
          points,
          trust,
          reason,
          t('notifications.message.spotRejected.appeal'),
        ),
      };
    }
    case 'moderationPenalty': {
      const points = pointsSentence(
        meta,
        { one: 'notifications.message.moderationPenalty.pointsOne', other: 'notifications.message.moderationPenalty.points' },
        t,
      );
      const trust = trustSentence(meta, 'notifications.message.trustLowered', t);
      if (points === null || trust === null) return stored;
      return {
        title: t('notifications.message.moderationPenalty.title'),
        body: sentences(points, trust, t('notifications.message.seeDecision')),
      };
    }
    case 'moderationCaseResolved':
      return {
        title: t('notifications.message.caseResolved.title'),
        body: t('notifications.message.seeDecision'),
      };
    case 'accountSuspended':
      // Without its case the notice does not say that My reports has the decision.
      if (!meta.caseId) return stored;
      return {
        title: t('notifications.message.accountSuspended.title'),
        body: t('notifications.message.seeDecision'),
      };
    case 'accountRestored':
      return {
        title: t('notifications.message.accountRestored.title'),
        body: t('notifications.message.appealAccepted.restored'),
      };
    case 'pointsDeducted': {
      const points = pointsSentence(
        meta,
        { one: 'notifications.message.moderationPenalty.pointsOne', other: 'notifications.message.moderationPenalty.points' },
        t,
      );
      if (!points) return stored;
      return {
        title: t('notifications.message.pointsDeducted.title'),
        body: sentences(points, t('notifications.message.pointsDeducted.seeWhy')),
      };
    }
    case 'trustChanged': {
      if (meta.direction !== 'decreased' && meta.direction !== 'increased') return stored;
      const lowered = meta.direction === 'decreased';
      const trust = trustSentence(
        meta,
        lowered ? 'notifications.message.trustLowered' : 'notifications.message.trustIncreased.body',
        t,
      );
      if (!trust) return stored;
      return {
        title: t(lowered ? 'notifications.message.trustLowered.title' : 'notifications.message.trustIncreased.title'),
        body: trust,
      };
    }
    case 'smartReturnPrompt':
      return {
        title: t('notifications.message.smartReturnPrompt.title'),
        body: t('notifications.message.smartReturnPrompt.body'),
      };
    case 'appealAccepted': {
      const points = pointsSentence(
        meta,
        { one: 'notifications.message.appealAccepted.pointsOne', other: 'notifications.message.appealAccepted.points' },
        t,
      );
      const trust = trustSentence(meta, 'notifications.message.trustIncreased.body', t);
      if (points === null || trust === null) return stored;
      return {
        title: t('notifications.message.appealAccepted.title'),
        body: sentences(
          t('notifications.message.appealAccepted.body'),
          meta.accountRestored === 'true' ? t('notifications.message.appealAccepted.restored') : '',
          points,
          trust,
        ),
      };
    }
    case 'spotClaimUndone': {
      const points = pointsSentence(
        meta,
        { one: 'notifications.message.spotClaimUndone.pointsOne', other: 'notifications.message.spotClaimUndone.points' },
        t,
      );
      const trust = trustSentence(meta, 'notifications.message.trustLowered', t);
      if (points === null || trust === null) return stored;
      return {
        title: t('notifications.message.spotClaimUndone.title'),
        body: sentences(t('notifications.message.spotClaimUndone.body'), points, trust),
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
