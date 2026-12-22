package com.parkio.auth.presentation.dto.admin;

import com.fasterxml.jackson.annotation.JsonInclude;
import java.util.UUID;

/**
 * What an audited action changed, or why it was refused. A field is absent where the action has no such value:
 * {@code role} on a role change, {@code revokedCount} on a suspension or "end all sessions", {@code sessionId} on
 * one ended session, {@code errorCode} on a refused action, and {@code origin} ({@code MODERATION}), {@code caseId}
 * and {@code caseReason} on a decision made on a moderation case.
 */
@JsonInclude(JsonInclude.Include.NON_NULL)
public record AdminAuditDetailsResponse(
        String role,
        Integer revokedCount,
        UUID sessionId,
        String errorCode,
        String origin,
        UUID caseId,
        String caseReason) {
}
