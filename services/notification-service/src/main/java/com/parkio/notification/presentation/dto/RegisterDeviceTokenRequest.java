package com.parkio.notification.presentation.dto;

import com.parkio.notification.domain.DevicePlatform;
import jakarta.validation.constraints.NotBlank;
import jakarta.validation.constraints.NotNull;
import jakarta.validation.constraints.Pattern;
import jakarta.validation.constraints.Size;

/**
 * Request to register a push device token. The token is an Expo push token ({@code ExponentPushToken[...]},
 * {@code ExpoPushToken[...]} or Expo's UUID form) or a device push token (FCM or APNs): the released apps register
 * the device's own token when it is refreshed (N9), so that form is accepted too. Anything else is refused with the
 * validation error (NOTIF-09, D-P8).
 */
public record RegisterDeviceTokenRequest(
        @NotBlank @Size(max = 512)
        @Pattern(regexp = TOKEN_FORMAT, message = "must be an Expo push token or a device push token")
        String token,
        @NotNull DevicePlatform platform) {

    /**
     * An Expo token: the bracket form with visible ASCII inside and no brackets; or a device token (FCM, APNs hex,
     * Expo's UUID form): 32 or more letters, digits, '_', '-', ':' or '.'. Nothing else: no spaces, control or
     * non-ASCII characters.
     */
    static final String TOKEN_FORMAT =
            "(?:ExponentPushToken|ExpoPushToken)\\[[\\p{Graph}&&[^\\[\\]]]{1,480}\\]|[A-Za-z0-9_:.\\-]{32,512}";
}
