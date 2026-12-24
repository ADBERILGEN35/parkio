import type { AppNotification } from '@parkio/types';
import i18n from 'i18next';
import { formatNumber } from './format';

export interface LocalizedNotificationCopy {
  title: string;
  body: string;
}

const SCORE = /^\d{1,3}$/;

const POINTS = /^\d{1,9}$/;

const CONTENT = 'parking:notifications.content';

export function localizeNotification(notification: AppNotification): LocalizedNotificationCopy {
  const meta = notification.metadata ?? {};
  const t = i18n.t.bind(i18n);

  switch (notification.type) {
    case 'LEVEL_UP': {
      if (meta.level) {
        return {
          title: t('parking:notifications.content.levelUp.title'),
          body: t('parking:notifications.content.levelUp.body', { level: meta.level }),
        };
      }
      break;
    }
    case 'POINT_EARNED': {
      // A trust increase is filed with the gains; it carries scores, not points.
      if (meta.messageKey === 'trustIncreased') {
        if (meta.previousScore == null || meta.newScore == null) break;
        return {
          title: t('parking:notifications.content.trustIncreased.title'),
          body: t('parking:notifications.content.trustIncreased.body', {
            previousScore: meta.previousScore,
            newScore: meta.newScore,
          }),
        };
      }
      if (meta.points) {
        return {
          title: t('parking:notifications.content.pointEarned.title'),
          body: t('parking:notifications.content.pointEarned.body', {
            points: pointsText(meta.points),
            totalPoints: pointsText(meta.totalPoints ?? meta.points),
          }),
        };
      }
      break;
    }
    case 'SMART_RETURN_PROMPT':
      return {
        title: t('parking:notifications.content.smartReturnPrompt.title'),
        body: t('parking:notifications.content.smartReturnPrompt.body'),
      };
    case 'SMART_RETURN_AVAILABLE':
      return {
        title: t('parking:notifications.content.smartReturnAvailable.title'),
        body: t('parking:notifications.content.smartReturnAvailable.body'),
      };
    case 'WARNING': {
      const warning = localizeWarning(meta, t);
      if (warning) return warning;
      break;
    }
    case 'SYSTEM': {
      const system = localizeSystem(meta, t);
      if (system) return system;
      break;
    }
    default:
      break;
  }

  return { title: notification.title, body: notification.body };
}

function localizeWarning(
  meta: Record<string, string>,
  t: typeof i18n.t,
): LocalizedNotificationCopy | null {
  switch (meta.messageKey) {
    case 'pointsDeducted':
      if (!meta.points) return null;
      return {
        title: t('parking:notifications.content.warnings.pointsDeducted.title'),
        body: t('parking:notifications.content.warnings.pointsDeducted.body', {
          points: pointsText(meta.points),
        }),
      };
    case 'trustChanged':
      if (
        meta.previousScore == null ||
        meta.newScore == null ||
        (meta.direction !== 'increased' && meta.direction !== 'decreased')
      ) {
        return null;
      }
      return {
        title: t(
          meta.direction === 'increased'
            ? 'parking:notifications.content.trustIncreased.title'
            : 'parking:notifications.content.warnings.trustChanged.title',
        ),
        body: t('parking:notifications.content.warnings.trustChanged.body', {
          previousScore: meta.previousScore,
          newScore: meta.newScore,
          directionLabel: t(
            'parking:notifications.content.warnings.trustChanged.direction.' + meta.direction,
          ),
        }),
      };
    case 'spotRejectedIllegal':
      return {
        title: t('parking:notifications.content.warnings.spotRejectedIllegal.title'),
        body: t('parking:notifications.content.warnings.spotRejectedIllegal.body'),
      };
    case 'accountSuspended':
      return {
        title: t('parking:notifications.content.warnings.accountSuspended.title'),
        body: t(`${CONTENT}.system.moderationCaseResolved.body`),
      };
    case 'spotRejectedByModerator':
      return {
        title: t('parking:notifications.content.warnings.spotRejectedByModerator.title'),
        body: t('parking:notifications.content.warnings.spotRejectedByModerator.body'),
      };
    case 'spotRejectedPenalty': {
      // Only a moderator's rejection of a published share costs points or trust.
      const reason = rejectionReason(meta, t);
      const points = pointsSentence(meta, `${CONTENT}.warnings.spotRejectedPenalty.points`, t);
      const trust = trustSentence(meta, 'decreased', t);
      if (reason === null || points === null || trust === null) return null;
      return {
        title: t(`${CONTENT}.system.spotRejected.title`),
        body: sentences(
          t(`${CONTENT}.system.spotRejected.bodyModerator`),
          afterEnd(meta, t),
          points,
          trust,
          reason,
          t(`${CONTENT}.system.spotRejected.appeal`),
        ),
      };
    }
    case 'moderationPenalty': {
      // Its case, when it names one, opens the appeal (see NotificationsPage).
      const points = pointsSentence(meta, `${CONTENT}.warnings.moderationPenalty.points`, t);
      const trust = trustSentence(meta, 'decreased', t);
      if (points === null || trust === null) return null;
      return {
        title: t(`${CONTENT}.warnings.moderationPenalty.title`),
        body: sentences(points, trust, t(`${CONTENT}.system.moderationCaseResolved.body`)),
      };
    }
    default:
      return null;
  }
}

/** Sentences of one notice, those that apply, in order. */
function sentences(...parts: string[]): string {
  return parts.filter(Boolean).join(' ');
}

/** Points with the digits grouped, as everywhere in the app; as the server wrote them when this build cannot read them. */
function pointsText(points: string): string {
  return POINTS.test(points) ? formatNumber(Number(points)) : points;
}

/** The points a decision took or gave: '' without points, null for points this build cannot read. */
function pointsSentence(meta: Record<string, string>, key: string, t: typeof i18n.t): string | null {
  if (meta.points === undefined) return '';
  return POINTS.test(meta.points)
    ? t(key, { count: Number(meta.points), points: pointsText(meta.points) })
    : null;
}

/** The trust score a decision moved: '' without scores, null for scores this build cannot read. */
function trustSentence(
  meta: Record<string, string>,
  direction: 'increased' | 'decreased',
  t: typeof i18n.t,
): string | null {
  if (meta.newScore === undefined) return '';
  if (!SCORE.test(meta.newScore) || !SCORE.test(meta.previousScore ?? '')) return null;
  return t(`${CONTENT}.warnings.trustChanged.body`, {
    previousScore: meta.previousScore,
    newScore: meta.newScore,
    directionLabel: t(`${CONTENT}.warnings.trustChanged.direction.${direction}`),
  });
}

/** A moderator's rejection that reached the share after it had ended did not take it down. */
function afterEnd(meta: Record<string, string>, t: typeof i18n.t): string {
  return meta.appliedAfterEnd === 'true' ? t(`${CONTENT}.system.spotRejected.afterEnd`) : '';
}

function localizeSystem(
  meta: Record<string, string>,
  t: typeof i18n.t,
): LocalizedNotificationCopy | null {
  switch (meta.messageKey) {
    case 'accountRestored':
      return {
        title: t('parking:notifications.content.system.accountRestored.title'),
        body: t('parking:notifications.content.system.accountRestored.body'),
      };
    case 'appealResolved': {
      if (meta.outcome !== 'accepted' && meta.outcome !== 'rejected') return null;
      return {
        title: t('parking:notifications.content.system.appealResolved.title'),
        body: t('parking:notifications.content.system.appealResolved.body', {
          outcomeLabel: t(
            'parking:notifications.content.system.appealResolved.outcome.' + meta.outcome,
          ),
        }),
      };
    }
    case 'moderationCaseResolved':
      return {
        title: t('parking:notifications.content.system.moderationCaseResolved.title'),
        body: t('parking:notifications.content.system.moderationCaseResolved.body'),
      };
    case 'spotRejected':
      return localizeSpotRejected(meta, t);
    case 'appealAccepted': {
      const points = pointsSentence(meta, `${CONTENT}.system.appealAccepted.points`, t);
      const trust = trustSentence(meta, 'increased', t);
      if (points === null || trust === null) return null;
      return {
        title: t(`${CONTENT}.system.appealResolved.title`),
        body: sentences(
          t(`${CONTENT}.system.appealResolved.body`, {
            outcomeLabel: t(`${CONTENT}.system.appealResolved.outcome.accepted`),
          }),
          meta.accountRestored === 'true' ? t(`${CONTENT}.system.accountRestored.body`) : '',
          points,
          trust,
        ),
      };
    }
    case 'appealAcceptedNotRestored': {
      // The suspension was reversed, but the account stays suspended by a later decision, if there is one.
      const points = pointsSentence(meta, `${CONTENT}.system.appealAccepted.points`, t);
      const trust = trustSentence(meta, 'increased', t);
      if (points === null || trust === null) return null;
      return {
        title: t(`${CONTENT}.system.appealResolved.title`),
        body: sentences(
          t(`${CONTENT}.system.appealAcceptedNotRestored.body`),
          points,
          trust,
          t(`${CONTENT}.system.appealAcceptedNotRestored.laterSuspension`),
        ),
      };
    }
    case 'spotClaimUndone': {
      const points = pointsSentence(meta, `${CONTENT}.system.spotClaimUndone.points`, t);
      const trust = trustSentence(meta, 'decreased', t);
      if (points === null || trust === null) return null;
      return {
        title: t(`${CONTENT}.system.spotClaimUndone.title`),
        body: sentences(t(`${CONTENT}.system.spotClaimUndone.body`), points, trust),
      };
    }
    case 'spotPublished':
      // The share's reward joins the notice a moment after the publication, so the points can be absent.
      // Points this build cannot read keep the server's text, as in the mobile app.
      if (meta.points !== undefined && !POINTS.test(meta.points)) return null;
      return {
        title: t('parking:notifications.content.system.spotPublished.title'),
        body: t(
          `parking:notifications.content.system.spotPublished.${meta.points ? 'bodyEarned' : 'body'}`,
          { points: pointsText(meta.points ?? '') },
        ),
      };
    case 'spotReviewFailed':
    case 'parkingSessionReminder1':
    case 'parkingSessionReminder2':
      return {
        title: t(`parking:notifications.content.system.${meta.messageKey}.title`),
        body: t(`parking:notifications.content.system.${meta.messageKey}.body`),
      };
    default:
      return null;
  }
}

const SPOT_REJECTION_BODY_KEYS: Readonly<Record<string, string>> = {
  AI: 'parking:notifications.content.system.spotRejected.bodyAi',
  MODERATOR: 'parking:notifications.content.system.spotRejected.bodyModerator',
};

/**
 * A rejection that ended the owner's share: who decided, whether it came after the share had ended,
 * why, where the app knows the code, and what the owner can do now. Only a decision about a spot that
 * had been published can be appealed. A decider or code this build does not know keeps the server's
 * own text.
 */
function localizeSpotRejected(
  meta: Record<string, string>,
  t: typeof i18n.t,
): LocalizedNotificationCopy | null {
  const bodyKey = meta.source ? SPOT_REJECTION_BODY_KEYS[meta.source] : undefined;
  const reason = rejectionReason(meta, t);
  if (!bodyKey || reason === null) return null;
  const nextStep =
    meta.source === 'AI'
      ? t('parking:mySpots.shareAgainNote')
      : meta.wasPublished === 'true'
        ? t(`${CONTENT}.system.spotRejected.appeal`)
        : '';
  return {
    title: t('parking:notifications.content.system.spotRejected.title'),
    body: sentences(t(bodyKey), afterEnd(meta, t), reason, nextStep),
  };
}

/**
 * Why a share was rejected: '' for a code that says no more than the lead sentence, and null for a
 * code this build does not know.
 */
function rejectionReason(meta: Record<string, string>, t: typeof i18n.t): string | null {
  const reasonKey = `parking:rejection.codes.${meta.reasonCode ?? ''}`;
  if (!meta.reasonCode || !i18n.exists(reasonKey)) return null;
  if (meta.reasonCode === 'MANUAL_MODERATOR_REJECTION' || meta.reasonCode === 'OTHER') return '';
  return t('parking:notifications.content.system.spotRejected.reason', { reason: t(reasonKey) });
}

/** System rows about a decision on the user's own share or account (their type stays SYSTEM). */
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

/** Rows the "Moderation" filter finds; each of them is labelled "Moderation" too. */
export function isModerationNotification(notification: AppNotification): boolean {
  return (
    notification.type === 'WARNING' ||
    (notification.type === 'SYSTEM' && MODERATION_SYSTEM_KEYS.has(notification.metadata?.messageKey ?? ''))
  );
}
