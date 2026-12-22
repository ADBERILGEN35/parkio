package com.parkio.auth.application.result;

import com.parkio.auth.application.admin.AdminAuditDetails;
import com.parkio.auth.domain.admin.AdminAuditAction;
import com.parkio.auth.domain.admin.AdminAuditResult;
import java.time.Instant;
import java.util.UUID;

/** One audit row. An address is null for an account that is erased, being erased or unknown. */
public record AdminAuditSummary(
        UUID id,
        Instant occurredAt,
        UUID actorUserId,
        String actorRoles,
        AdminAuditAction actionType,
        String targetResourceType,
        UUID targetResourceId,
        AdminAuditResult result,
        String reason,
        String correlationId,
        String actorEmail,
        String targetEmail,
        AdminAuditDetails details) {
}
