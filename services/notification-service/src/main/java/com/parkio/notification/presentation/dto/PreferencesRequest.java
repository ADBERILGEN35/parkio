package com.parkio.notification.presentation.dto;

import io.swagger.v3.oas.annotations.media.Schema;

/** Partial preferences update; {@code null} fields are left unchanged. */
public record PreferencesRequest(
        @Schema(deprecated = true, accessMode = Schema.AccessMode.READ_ONLY,
                description = "Not settable here: push follows the notifications switch, notificationsEnabled in"
                        + " PATCH /api/v1/users/me/preferences (#666). A request that sets it is refused with"
                        + " 400 PUSH_FOLLOWS_NOTIFICATIONS_SWITCH.")
        Boolean pushEnabled,
        Boolean emailEnabled,
        Boolean inAppEnabled) {
}
