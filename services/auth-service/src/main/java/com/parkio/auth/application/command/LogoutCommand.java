package com.parkio.auth.application.command;

import java.util.UUID;

/**
 * Sign-out of the session {@code rawRefreshToken} belongs to. {@code expectedUserId} (optional, C27) is the account
 * the client means to sign out; a live session of another account is then left alone.
 */
public record LogoutCommand(String rawRefreshToken, UUID expectedUserId) {

    public LogoutCommand(String rawRefreshToken) {
        this(rawRefreshToken, null);
    }
}
