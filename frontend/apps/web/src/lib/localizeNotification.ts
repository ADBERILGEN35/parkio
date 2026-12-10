import type { AppNotification } from '@parkio/types';
import i18n from 'i18next';

export interface LocalizedNotificationCopy {
  title: string;
  body: string;
}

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
            points: meta.points,
            totalPoints: meta.totalPoints ?? meta.points,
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
        body: t('parking:notifications.content.warnings.pointsDeducted.body', { points: meta.points }),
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
        title: t('parking:notifications.content.warnings.trustChanged.title'),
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
        body: t('parking:notifications.content.warnings.accountSuspended.body'),
      };
    case 'spotRejectedByModerator':
      return {
        title: t('parking:notifications.content.warnings.spotRejectedByModerator.title'),
        body: t('parking:notifications.content.warnings.spotRejectedByModerator.body'),
      };
    default:
      return null;
  }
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
    case 'spotPublished':
      // The share's reward joins the notice a moment after the publication, so the points can be absent.
      // Points this build cannot read keep the server's text, as in the mobile app.
      if (meta.points !== undefined && !/^\d{1,9}$/.test(meta.points)) return null;
      return {
        title: t('parking:notifications.content.system.spotPublished.title'),
        body: t(
          `parking:notifications.content.system.spotPublished.${meta.points ? 'bodyEarned' : 'body'}`,
          { points: meta.points },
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
 * A rejection that ended the owner's share: who decided and, where the app knows the code, why.
 * A decider or code this build does not know keeps the server's own text.
 */
function localizeSpotRejected(
  meta: Record<string, string>,
  t: typeof i18n.t,
): LocalizedNotificationCopy | null {
  const bodyKey = meta.source ? SPOT_REJECTION_BODY_KEYS[meta.source] : undefined;
  const reasonKey = `parking:rejection.codes.${meta.reasonCode ?? ''}`;
  if (!bodyKey || !meta.reasonCode || !i18n.exists(reasonKey)) return null;
  const lead = t(bodyKey);
  // The moderator code only repeats the lead sentence.
  const body =
    meta.reasonCode === 'MANUAL_MODERATOR_REJECTION'
      ? lead
      : `${lead} ${t('parking:notifications.content.system.spotRejected.reason', { reason: t(reasonKey) })}`;
  return { title: t('parking:notifications.content.system.spotRejected.title'), body };
}

/** System rows about a decision on the user's own share or account (their type stays SYSTEM). */
const MODERATION_SYSTEM_KEYS = new Set([
  'spotPublished',
  'spotRejected',
  'spotReviewFailed',
  'moderationCaseResolved',
  'appealResolved',
  'accountRestored',
]);

/** Rows the "Moderation" filter finds; each of them is labelled "Moderation" too. */
export function isModerationNotification(notification: AppNotification): boolean {
  return (
    notification.type === 'WARNING' ||
    (notification.type === 'SYSTEM' && MODERATION_SYSTEM_KEYS.has(notification.metadata?.messageKey ?? ''))
  );
}
