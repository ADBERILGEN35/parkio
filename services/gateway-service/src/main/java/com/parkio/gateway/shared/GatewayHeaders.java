package com.parkio.gateway.shared;

import com.parkio.platform.http.PlatformHeaders;

/**
 * Header names exchanged at the edge.
 *
 * <p>The {@code X-User-*} headers carry the verified identity the gateway injects
 * for downstream services. They are <strong>internal trust</strong> headers: the
 * gateway strips any client-supplied copies and re-injects them only after a
 * successful JWT validation. Downstream services may trust them precisely because
 * they are reachable only on the internal network, behind this gateway.
 */
public final class GatewayHeaders {

    /** Verified user id (JWT {@code sub}). */
    public static final String USER_ID = PlatformHeaders.USER_ID;
    /** Verified user email (JWT {@code email}). */
    public static final String USER_EMAIL = PlatformHeaders.USER_EMAIL;
    /** Verified roles, comma-separated (JWT {@code roles}). */
    public static final String USER_ROLES = PlatformHeaders.USER_ROLES;
    /**
     * The session the verified token belongs to (JWT {@code sid}: auth-service's refresh-token family), set only
     * when the token names one. Like the {@code X-User-*} headers, gateway-set: any client copy is removed. An
     * opaque id like the user id, not a credential, so it may be logged where the user id is.
     */
    public static final String SESSION_ID = "X-Parkio-Session-Id";

    /**
     * Shared-secret header proving a request originated from this gateway. The gateway
     * strips any client-supplied copy and injects the configured secret on every routed
     * request; downstream services reject requests that lack the correct value, so a
     * directly-reachable service cannot be called without going through the gateway.
     */
    public static final String GATEWAY_AUTH = PlatformHeaders.GATEWAY_AUTH;

    /**
     * Client IP as {@code ClientIpResolver} resolved it (CL-F15). Like the {@code X-User-*}
     * headers it is gateway-set: {@code ClientIpHeaderGlobalFilter} strips any inbound copy
     * and injects the resolved value, so auth-service can key login throttling per client.
     */
    public static final String CLIENT_IP = PlatformHeaders.CLIENT_IP;

    /** Request correlation id, forwarded or generated at the edge. */
    public static final String CORRELATION_ID = PlatformHeaders.CORRELATION_ID;

    /** Exchange attribute key under which the resolved correlation id is stored. */
    public static final String CORRELATION_ID_ATTRIBUTE = PlatformHeaders.CORRELATION_ID_ATTRIBUTE;

    /**
     * Exchange attribute key under which authentication stores the {@code session_epoch}
     * claim from the validated access token (a {@link Long}, or absent for legacy tokens).
     * The session-epoch filter reads it to compare against the user's current epoch. Kept
     * as an exchange attribute, not a downstream header — only the gateway needs it.
     */
    public static final String TOKEN_SESSION_EPOCH_ATTRIBUTE = PlatformHeaders.TOKEN_SESSION_EPOCH_ATTRIBUTE;

    /**
     * Exchange attribute set to {@link Boolean#TRUE} by authentication when the request carries
     * an appeal session (the restricted token of a suspended account). The account-status check
     * then requires SUSPENDED instead of ACTIVE. Gateway-only, never a header.
     */
    public static final String APPEAL_SESSION_ATTRIBUTE = "parkio.gateway.appealSession";

    /** Confirmed waitlist export: the row limit the export applied. */
    public static final String EXPORT_ROW_LIMIT = "X-Parkio-Export-Row-Limit";
    /** Confirmed waitlist export: how many rows matched the filter when the export started. */
    public static final String EXPORT_MATCHING_ROWS = "X-Parkio-Export-Matching-Rows";
    /** Confirmed waitlist export: {@code true} when more rows matched than were exported. */
    public static final String EXPORT_TRUNCATED = "X-Parkio-Export-Truncated";

    /**
     * Share-config answers of parking-service: {@code true} or {@code false}, whether the roadside endpoint of
     * the parking map is published. Exposed so that a cross-origin client can read it.
     */
    public static final String ROADSIDE_PUBLISHED = "X-Parkio-Roadside-Published";

    private GatewayHeaders() {
    }
}
