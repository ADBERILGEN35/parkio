package com.parkio.auth.application.port;

import com.parkio.auth.application.result.IssuedAccessToken;
import com.parkio.auth.domain.AuthUser;
import java.util.UUID;

/**
 * Port for issuing signed JWT access tokens. The concrete implementation
 * (infrastructure) embeds the required claims: sub, email, roles, status,
 * iat and exp.
 */
public interface AccessTokenIssuer {

    /**
     * An access token of the session {@code sessionId} (the refresh-token family it was issued with), named in
     * the {@code sid} claim; null names none. Nothing may require the claim: tokens issued before it lack it.
     */
    IssuedAccessToken issue(AuthUser user, UUID sessionId);

    /**
     * The token of an appeal session (C1): the appeal audience, {@code scope=appeal}, no roles and a short
     * lifetime, for a suspended account to see its decisions and appeal them.
     */
    IssuedAccessToken issueAppeal(AuthUser user);
}
