package com.parkio.notification.application.command;

import com.parkio.notification.domain.DevicePlatform;
import java.util.UUID;

/**
 * Request to register (or re-activate) a push device token for a user. {@code sessionId} is the sign-in session the
 * request came from (the gateway's {@code X-Parkio-Session-Id}, C23), or null when the request named none.
 */
public record RegisterDeviceTokenCommand(UUID userId, String token, DevicePlatform platform, UUID sessionId) {

    /** A registration that names no session. */
    public RegisterDeviceTokenCommand(UUID userId, String token, DevicePlatform platform) {
        this(userId, token, platform, null);
    }
}
