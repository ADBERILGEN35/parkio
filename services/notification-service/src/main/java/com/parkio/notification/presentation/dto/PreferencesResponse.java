package com.parkio.notification.presentation.dto;

import com.parkio.notification.domain.NotificationPreference;
import io.swagger.v3.oas.annotations.media.Schema;
import java.util.UUID;

/**
 * A user's notification channel preferences. Push follows the notifications switch (#666). The other two fields stay
 * for installed clients and say what is true (NOTIF-12, D-H6): Parkio sends no e-mail, and the in-app list is never
 * off. What an earlier image stored in those columns is not read.
 */
public record PreferencesResponse(
        UUID userId,
        boolean pushEnabled,
        @Schema(deprecated = true, description = "Always false: Parkio sends no e-mail notifications.")
        boolean emailEnabled,
        @Schema(deprecated = true, description = "Always true: the in-app notification list cannot be turned off.")
        boolean inAppEnabled) {

    public static PreferencesResponse from(NotificationPreference p) {
        return new PreferencesResponse(p.userId(), p.pushEnabled(), false, true);
    }
}
