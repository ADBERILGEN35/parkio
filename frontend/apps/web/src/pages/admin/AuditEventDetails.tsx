import { isModerationCaseReason, type AdminAuditEvent } from '@parkio/types';
import { useTranslation } from 'react-i18next';
import { auditRoleLabel } from './adminPageHelpers';

/**
 * What an audited action changed, or why it was refused, one short line per part. Renders nothing for
 * an action without such details and for an older server, which sends none.
 */
export function AuditEventDetails({ event }: { event: AdminAuditEvent }) {
  const { t } = useTranslation(['admin', 'moderation']);
  const details = event.details;
  if (!details) return null;

  const lines: string[] = [];
  if (details.role) lines.push(t('audit.details.role', { role: auditRoleLabel(t, details.role) }));
  if (typeof details.revokedCount === 'number') {
    lines.push(t('audit.details.revokedCount', { count: details.revokedCount }));
  }
  if (details.sessionId) lines.push(t('audit.details.session', { id: details.sessionId }));
  if (details.origin === 'MODERATION') {
    // The reason is an open string: one this build does not know is left out, never looked up.
    lines.push(
      isModerationCaseReason(details.caseReason)
        ? t('audit.details.moderationReason', { reason: t(`moderation:reason.${details.caseReason}`) })
        : t('audit.details.moderation'),
    );
  }
  if (details.caseId) lines.push(t('audit.details.case', { id: details.caseId }));
  if (details.errorCode) lines.push(t('audit.details.errorCode', { code: details.errorCode }));
  if (lines.length === 0) return null;

  return <div className="text-on-surface-variant">{lines.join(' · ')}</div>;
}
