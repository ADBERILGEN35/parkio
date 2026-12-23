package com.parkio.auth.application.admin;

import com.fasterxml.jackson.annotation.JsonInclude;
import com.fasterxml.jackson.core.JsonProcessingException;
import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import java.util.UUID;
import java.util.regex.Pattern;

/**
 * What an audit row records about its action beside actor, target and reason, kept in {@code metadata_json}: the
 * role that was changed, the session that was ended, how many sessions ended, why the action was refused, and for
 * a moderation decision its case. Null where the action has no such value.
 *
 * <p>Only these fields are ever read back ({@link #parse}): whatever else a stored row holds, such as the address
 * a bootstrap row names, stays in the database.
 */
@JsonInclude(JsonInclude.Include.NON_NULL)
public record AdminAuditDetails(
        String role,
        Integer revokedCount,
        UUID sessionId,
        String errorCode,
        String origin,
        UUID caseId,
        String caseReason) {

    /** The action was decided on a moderation case, not in the admin panel. */
    public static final String ORIGIN_MODERATION = "MODERATION";

    private static final AdminAuditDetails NONE = new AdminAuditDetails(null, null, null, null, null, null, null);
    private static final ObjectMapper JSON = new ObjectMapper();
    private static final Pattern CODE = Pattern.compile("[A-Z][A-Z0-9_]{0,63}");

    public static AdminAuditDetails none() {
        return NONE;
    }

    public static AdminAuditDetails ofRole(String role) {
        return new AdminAuditDetails(role, null, null, null, null, null, null);
    }

    public static AdminAuditDetails ofRevokedSessions(int revokedCount) {
        return new AdminAuditDetails(null, revokedCount, null, null, null, null, null);
    }

    public static AdminAuditDetails ofSession(UUID sessionId) {
        return new AdminAuditDetails(null, null, sessionId, null, null, null, null);
    }

    /** A decision on a moderation case; {@code caseReason} is the case's reason code, dropped when it is not one. */
    public static AdminAuditDetails ofModerationCase(UUID caseId, String caseReason) {
        return new AdminAuditDetails(null, null, null, null, ORIGIN_MODERATION, caseId, code(caseReason));
    }

    public AdminAuditDetails withRevokedCount(int count) {
        return new AdminAuditDetails(role, count, sessionId, errorCode, origin, caseId, caseReason);
    }

    public AdminAuditDetails withErrorCode(String code) {
        return new AdminAuditDetails(role, revokedCount, sessionId, code, origin, caseId, caseReason);
    }

    /** What stays of a moderation decision once the account it was about, or the one that made it, is erased. */
    public AdminAuditDetails withoutCase() {
        return new AdminAuditDetails(role, revokedCount, sessionId, errorCode, origin, null, null);
    }

    /**
     * What stays of a row about an account that was erased longer than the retention period ago: codes and counts
     * that say what was done, no id and no reason. A new field belongs to one of the two on purpose
     * ({@code ErasedAccountAuditRetentionJob} clears every stored detail this does not keep).
     */
    public AdminAuditDetails withoutPersonalParts() {
        return new AdminAuditDetails(role, revokedCount, null, errorCode, origin, null, null);
    }

    /** The stored form, null when there is nothing to store. */
    public String toJson() {
        if (equals(NONE)) {
            return null;
        }
        try {
            return JSON.writeValueAsString(this);
        } catch (JsonProcessingException ex) {
            throw new IllegalStateException("audit details are not writable", ex);
        }
    }

    /** The known fields of a stored row; null when it holds none of them, or no readable JSON. */
    public static AdminAuditDetails parse(String metadataJson) {
        if (metadataJson == null || metadataJson.isBlank()) {
            return null;
        }
        JsonNode node;
        try {
            node = JSON.readTree(metadataJson);
        } catch (JsonProcessingException ex) {
            return null;
        }
        if (node == null || !node.isObject()) {
            return null;
        }
        JsonNode count = node.path("revokedCount");
        AdminAuditDetails details = new AdminAuditDetails(
                code(node.path("role").textValue()),
                count.isInt() ? Integer.valueOf(count.intValue()) : null,
                uuid(node.path("sessionId").textValue()),
                code(node.path("errorCode").textValue()),
                code(node.path("origin").textValue()),
                uuid(node.path("caseId").textValue()),
                code(node.path("caseReason").textValue()));
        return details.equals(NONE) ? null : details;
    }

    private static String code(String value) {
        return value != null && CODE.matcher(value).matches() ? value : null;
    }

    private static UUID uuid(String value) {
        if (value == null) {
            return null;
        }
        try {
            return UUID.fromString(value);
        } catch (IllegalArgumentException ex) {
            return null;
        }
    }
}
