package com.parkio.user.presentation.dto;

import com.parkio.user.domain.UserPreference;

/**
 * Internal response carrying only the user's notifications switch ("Bildirimler").
 * notification-service reads it before every push, so this flag is the one on/off source
 * for push notifications (#666).
 */
public record NotificationSettingsResponse(boolean notificationsEnabled) {

    public static NotificationSettingsResponse from(UserPreference preference) {
        return new NotificationSettingsResponse(preference.notificationsEnabled());
    }

    /** A profile not yet provisioned has never turned the switch off: the default is on. */
    public static NotificationSettingsResponse defaults() {
        return new NotificationSettingsResponse(true);
    }
}
