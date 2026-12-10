package com.parkio.notification.infrastructure.delivery;

import com.parkio.notification.domain.NotificationType;
import java.util.Map;

/**
 * NOTIF-11: how urgently Expo delivers a push, chosen by the notification it carries. A push the user acts on now
 * goes out at high priority, so Android delivers it while the phone dozes, rings on iOS, and expires when it is no
 * longer true: Expo drops it instead of delivering it hours later when the phone comes back online. Those are the
 * Smart Return pushes ("spots near home" for 15 minutes, the morning prompt for the three hours of its window) and the
 * parking-session reminders (one hour: a reminder that arrives after the session ended would ask about a car that has
 * left, and the next reminder or the in-app list still asks). Every other push keeps what it had before: Expo's
 * default priority (normal on Android), no sound, the provider's own lifetime. None of those rings at night while
 * quiet hours are not decided. The in-app list keeps every notification either way.
 *
 * @param priority   Expo's {@code priority}: {@code default} or {@code high}
 * @param ttlSeconds Expo's {@code ttl}; {@code null} leaves the provider's lifetime
 * @param sound      Expo's {@code sound} (iOS); {@code null} is silent
 */
record ExpoPushOptions(String priority, Integer ttlSeconds, String sound) {

    static final ExpoPushOptions DEFAULT = new ExpoPushOptions("default", null, null);
    static final int SPOTS_NEAR_HOME_TTL_SECONDS = 15 * 60;
    static final int SMART_RETURN_PROMPT_TTL_SECONDS = 3 * 60 * 60;
    static final int SESSION_REMINDER_TTL_SECONDS = 60 * 60;
    private static final String SESSION_REMINDER_KEY_PREFIX = "parkingSessionReminder";

    /** Reads the type and message key that {@link NotificationPushPayloadBuilder} puts in every push's data. */
    static ExpoPushOptions forData(Map<String, String> data) {
        String type = data.get(NotificationPushPayloadBuilder.DATA_NOTIFICATION_TYPE);
        String messageKey = data.get(NotificationPushPayloadBuilder.DATA_MESSAGE_KEY);
        if (NotificationType.SMART_RETURN_AVAILABLE.name().equals(type)) {
            return urgent(SPOTS_NEAR_HOME_TTL_SECONDS);
        }
        if (NotificationType.SMART_RETURN_PROMPT.name().equals(type)) {
            return urgent(SMART_RETURN_PROMPT_TTL_SECONDS);
        }
        if (NotificationType.SYSTEM.name().equals(type) && messageKey != null
                && messageKey.startsWith(SESSION_REMINDER_KEY_PREFIX)) {
            return urgent(SESSION_REMINDER_TTL_SECONDS);
        }
        return DEFAULT;
    }

    private static ExpoPushOptions urgent(int ttlSeconds) {
        return new ExpoPushOptions("high", ttlSeconds, "default");
    }
}
