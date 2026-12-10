package com.parkio.gateway.infrastructure.security;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import io.jsonwebtoken.Claims;
import io.jsonwebtoken.Jws;
import io.jsonwebtoken.JwtException;
import io.jsonwebtoken.Jwts;
import java.io.IOException;
import java.util.Base64;
import java.util.List;
import java.util.Set;
import org.springframework.stereotype.Component;
import reactor.core.publisher.Mono;

/**
 * Verifies RS256 access tokens with auth-service public keys resolved from JWKS.
 * The untrusted JWT header is read only to select a key; signature, issuer,
 * audience and expiry are then validated by JJWT. Time-based checks
 * ({@code exp}/{@code nbf}) tolerate a small configurable clock skew
 * ({@code parkio.security.jwt.clock-skew-seconds}) to absorb drift between
 * auth-service and the gateway.
 *
 * <p>Two audiences are accepted. The API audience is the ordinary access token. The appeal
 * audience ({@code parkio.security.jwt.appeal-audience}; blank = not accepted) is the
 * restricted session of a suspended account: it must carry {@code scope=appeal}, and its roles
 * are dropped whatever the token says. A token that names the appeal audience is always an
 * appeal session, also when it names the API audience too, so it can never gain more.
 */
@Component
public class JwtTokenValidator {

    private static final String CLAIM_EMAIL = "email";
    private static final String CLAIM_ROLES = "roles";
    private static final String CLAIM_STATUS = "status";
    private static final String CLAIM_SESSION_EPOCH = "session_epoch";
    private static final String CLAIM_SESSION_ID = "sid";
    private static final String CLAIM_SCOPE = "scope";
    private static final String APPEAL_SCOPE = "appeal";

    private final String issuer;
    private final String audience;
    private final String appealAudience;
    private final long clockSkewSeconds;
    private final JwksKeyResolver keys;
    private final ObjectMapper objectMapper;

    public JwtTokenValidator(JwtProperties properties,
                             JwksKeyResolver keys,
                             ObjectMapper objectMapper) {
        this.issuer = properties.getIssuer();
        this.audience = properties.getAudience();
        this.appealAudience = properties.getAppealAudience() == null ? "" : properties.getAppealAudience();
        if (!appealAudience.isEmpty() && appealAudience.equals(audience)) {
            // The appeal session would then be indistinguishable from a full access token.
            throw new IllegalStateException(
                    "parkio.security.jwt.appeal-audience must differ from parkio.security.jwt.audience");
        }
        this.clockSkewSeconds = properties.getClockSkewSeconds();
        this.keys = keys;
        this.objectMapper = objectMapper;
    }

    /**
     * Verifies the token and returns the authenticated identity.
     *
     * @throws JwtException if the token is missing required structure, has a bad
     *                      signature, a wrong issuer, a missing/wrong audience, is
     *                      expired beyond the clock skew, or is otherwise invalid.
     */
    @SuppressWarnings("unchecked")
    public Mono<AuthenticatedUser> validate(String token) {
        try {
            String keyId = requiredKeyId(token);
            return keys.resolve(keyId).map(publicKey -> parse(token, publicKey));
        } catch (JwtException | IllegalArgumentException ex) {
            return Mono.error(ex);
        }
    }

    @SuppressWarnings("unchecked")
    private AuthenticatedUser parse(String token, java.security.interfaces.RSAPublicKey publicKey) {
        Jws<Claims> jws = Jwts.parser()
                .verifyWith(publicKey)
                .requireIssuer(issuer)
                .clockSkewSeconds(clockSkewSeconds)
                .build()
                .parseSignedClaims(token);

        Claims claims = jws.getPayload();
        boolean appealSession = appealSession(claims);
        String userId = claims.getSubject();
        if (userId == null || userId.isBlank()) {
            throw new JwtException("Token is missing the subject claim");
        }
        String email = claims.get(CLAIM_EMAIL, String.class);
        List<String> roles = claims.get(CLAIM_ROLES, List.class);
        String status = claims.get(CLAIM_STATUS, String.class);
        // Read as a Number (JJWT may deserialize an integral claim as Integer or Long) and
        // normalise to Long; absent → null (legacy token, treated as epoch 0 downstream).
        Object epochClaim = claims.get(CLAIM_SESSION_EPOCH);
        Long sessionEpoch = epochClaim instanceof Number number ? number.longValue() : null;
        List<String> grantedRoles = appealSession || roles == null ? List.of() : List.copyOf(roles);
        // Optional: tokens issued before the claim existed, and appeal sessions, name no session.
        Object sessionClaim = claims.get(CLAIM_SESSION_ID);
        String sessionId = sessionClaim instanceof String value && !value.isBlank() ? value : null;
        return new AuthenticatedUser(userId, email, grantedRoles, status, sessionEpoch, appealSession, sessionId);
    }

    /** Decides the token class from its audience; any other audience is refused. */
    private boolean appealSession(Claims claims) {
        Set<String> audiences = claims.getAudience();
        if (audiences == null || audiences.isEmpty()) {
            throw new JwtException("Token is missing the audience claim");
        }
        if (!appealAudience.isEmpty() && audiences.contains(appealAudience)) {
            if (!APPEAL_SCOPE.equals(claims.get(CLAIM_SCOPE, String.class))) {
                throw new JwtException("Appeal token is missing the appeal scope");
            }
            return true;
        }
        if (audiences.contains(audience)) {
            return false;
        }
        throw new JwtException("Token audience is not accepted");
    }

    private String requiredKeyId(String token) {
        String[] segments = token.split("\\.", -1);
        if (segments.length != 3) {
            throw new JwtException("JWT must contain three segments");
        }
        try {
            JsonNode header = objectMapper.readTree(Base64.getUrlDecoder().decode(segments[0]));
            if (!"RS256".equals(header.path("alg").asText())) {
                throw new JwtException("JWT algorithm must be RS256");
            }
            String keyId = header.path("kid").asText();
            if (keyId.isBlank()) {
                throw new JwtException("JWT is missing the key id");
            }
            return keyId;
        } catch (IOException | IllegalArgumentException ex) {
            throw new JwtException("JWT header is invalid", ex);
        }
    }
}
