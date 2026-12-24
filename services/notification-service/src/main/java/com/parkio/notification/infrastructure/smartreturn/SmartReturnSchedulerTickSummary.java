package com.parkio.notification.infrastructure.smartreturn;

/** What one run did. Every claimed return check ends as {@code noSpots}, {@code tooLate}, a notification or a failure. */
public record SmartReturnSchedulerTickSummary(
        boolean enabled,
        int eligibleUsers,
        int promptedUsers,
        int returnChecksClaimed,
        int claimRetries,
        int noSpots,
        int tooLate,
        int notificationsCreated,
        int failures) {

    public static SmartReturnSchedulerTickSummary disabled() {
        return new SmartReturnSchedulerTickSummary(false, 0, 0, 0, 0, 0, 0, 0, 0);
    }
}
