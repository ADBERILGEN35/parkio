package com.parkio.user.application.command;

import java.time.LocalTime;

/**
 * Partial update for Smart Return settings. Null values are left unchanged. {@code clearHome} removes the
 * stored home (coordinates and label, and a saved HOME place) and so also switches Smart Return off; it
 * cannot be combined with {@code enabled=true} or with new home values.
 */
public record UpdateSmartReturnSettingsCommand(
        Boolean enabled,
        Double homeLatitude,
        Double homeLongitude,
        String homeLabel,
        LocalTime defaultReturnTime,
        Integer reminderLeadMinutes,
        boolean clearHome) {

    public UpdateSmartReturnSettingsCommand(Boolean enabled,
                                            Double homeLatitude,
                                            Double homeLongitude,
                                            String homeLabel,
                                            LocalTime defaultReturnTime,
                                            Integer reminderLeadMinutes) {
        this(enabled, homeLatitude, homeLongitude, homeLabel, defaultReturnTime, reminderLeadMinutes, false);
    }
}
