package com.parkio.user.domain;

import java.time.Duration;
import java.time.Instant;
import java.time.LocalDate;
import java.time.LocalTime;
import java.time.ZoneId;
import java.time.temporal.ChronoUnit;
import java.util.Objects;
import java.util.UUID;

/**
 * A user's preferences (1:1 with a {@link UserProfile}). Pure domain. The search
 * radius is clamped to a safe range so downstream geo queries stay bounded.
 */
public final class UserPreference {

    public static final int MIN_RADIUS_METERS = 100;
    public static final int MAX_RADIUS_METERS = 50_000;
    public static final int DEFAULT_RADIUS_METERS = 1_000;
    public static final int MIN_SMART_RETURN_LEAD_MINUTES = 5;
    public static final int MAX_SMART_RETURN_LEAD_MINUTES = 120;
    public static final int DEFAULT_SMART_RETURN_LEAD_MINUTES = 15;
    /** The latest "left by car" return accepted: at most this far ahead of the answer (#780). */
    public static final Duration MAX_RETURN_AHEAD = Duration.ofDays(7);

    private final UUID id;
    private final UUID userProfileId;
    private int preferredRadiusMeters;
    private boolean notificationsEnabled;
    private PreferredLocale preferredLocale;
    private boolean smartReturnEnabled;
    private Double homeLatitude;
    private Double homeLongitude;
    private String homeLabel;
    private LocalTime defaultReturnTime;
    private int reminderLeadMinutes;
    private LocalDate lastSmartReturnPromptDate;
    private SmartReturnTodayStatus smartReturnTodayStatus;
    private Instant todayExpectedReturnAt;
    private Instant todayReturnCheckClaimedAt;
    private Instant todayReturnCheckClaimExpiresAt;
    private Instant todayReturnCheckCompletedAt;
    private Instant todayNotificationSentAt;
    /** The local day (Smart Return zone) the today answer or plan belongs to; null when none (#717). */
    private LocalDate smartReturnTodayDate;
    /** The local day (Smart Return zone) the today answer was given on; null when none or saved before it (#770). */
    private LocalDate smartReturnAnsweredDate;
    private final Long version;

    public UserPreference(UUID id,
                          UUID userProfileId,
                          int preferredRadiusMeters,
                          boolean notificationsEnabled,
                          PreferredLocale preferredLocale,
                          boolean smartReturnEnabled,
                          Double homeLatitude,
                          Double homeLongitude,
                          String homeLabel,
                          LocalTime defaultReturnTime,
                          int reminderLeadMinutes,
                          LocalDate lastSmartReturnPromptDate,
                          SmartReturnTodayStatus smartReturnTodayStatus,
                          Instant todayExpectedReturnAt,
                          Instant todayReturnCheckClaimedAt,
                          Instant todayReturnCheckClaimExpiresAt,
                          Instant todayReturnCheckCompletedAt,
                          Instant todayNotificationSentAt,
                          LocalDate smartReturnTodayDate,
                          LocalDate smartReturnAnsweredDate,
                          Long version) {
        this.id = Objects.requireNonNull(id, "id");
        this.userProfileId = Objects.requireNonNull(userProfileId, "userProfileId");
        this.preferredRadiusMeters = requireValidRadius(preferredRadiusMeters);
        this.notificationsEnabled = notificationsEnabled;
        this.preferredLocale = preferredLocale == null ? PreferredLocale.DEFAULT : preferredLocale;
        this.smartReturnEnabled = smartReturnEnabled;
        this.homeLatitude = requireValidLatitude(homeLatitude);
        this.homeLongitude = requireValidLongitude(homeLongitude);
        this.homeLabel = normalizeHomeLabel(homeLabel);
        this.defaultReturnTime = defaultReturnTime;
        this.reminderLeadMinutes = requireValidLeadMinutes(reminderLeadMinutes);
        this.lastSmartReturnPromptDate = lastSmartReturnPromptDate;
        this.smartReturnTodayStatus =
                smartReturnTodayStatus == null ? SmartReturnTodayStatus.UNKNOWN : smartReturnTodayStatus;
        this.todayExpectedReturnAt = todayExpectedReturnAt;
        this.todayReturnCheckClaimedAt = todayReturnCheckClaimedAt;
        this.todayReturnCheckClaimExpiresAt = todayReturnCheckClaimExpiresAt;
        this.todayReturnCheckCompletedAt = todayReturnCheckCompletedAt;
        this.todayNotificationSentAt = todayNotificationSentAt;
        this.smartReturnTodayDate = smartReturnTodayDate;
        this.smartReturnAnsweredDate = smartReturnAnsweredDate;
        this.version = version;
    }

    /** Creates the default preferences for a newly-created profile. */
    public static UserPreference createDefault(UUID userProfileId) {
        return createDefault(userProfileId, PreferredLocale.DEFAULT);
    }

    /** Default preferences in the language chosen at registration ({@code null}: the product default). */
    public static UserPreference createDefault(UUID userProfileId, PreferredLocale preferredLocale) {
        return new UserPreference(UUID.randomUUID(), userProfileId, DEFAULT_RADIUS_METERS, true,
                preferredLocale, false, null, null, null, null, DEFAULT_SMART_RETURN_LEAD_MINUTES,
                null, SmartReturnTodayStatus.UNKNOWN, null, null, null, null, null, null, null, null);
    }

    /** Applies a partial update; {@code null} fields are left unchanged. */
    public void update(Integer preferredRadiusMeters, Boolean notificationsEnabled, PreferredLocale preferredLocale) {
        if (preferredRadiusMeters != null) {
            this.preferredRadiusMeters = requireValidRadius(preferredRadiusMeters);
        }
        if (notificationsEnabled != null) {
            this.notificationsEnabled = notificationsEnabled;
        }
        if (preferredLocale != null) {
            this.preferredLocale = preferredLocale;
        }
    }

    public void updateSmartReturnSettings(Boolean enabled,
                                          Double homeLatitude,
                                          Double homeLongitude,
                                          String homeLabel,
                                          LocalTime defaultReturnTime,
                                          Integer reminderLeadMinutes) {
        if (enabled != null) {
            this.smartReturnEnabled = enabled;
        }
        if (homeLatitude != null || homeLongitude != null) {
            if (homeLatitude == null || homeLongitude == null) {
                throw new IllegalArgumentException("homeLatitude and homeLongitude must be supplied together");
            }
            this.homeLatitude = requireValidLatitude(homeLatitude);
            this.homeLongitude = requireValidLongitude(homeLongitude);
        }
        if (homeLabel != null) {
            this.homeLabel = normalizeHomeLabel(homeLabel);
        }
        if (defaultReturnTime != null) {
            this.defaultReturnTime = defaultReturnTime;
        }
        if (reminderLeadMinutes != null) {
            this.reminderLeadMinutes = requireValidLeadMinutes(reminderLeadMinutes);
        }
        if (this.smartReturnEnabled && !hasHomeLocation()) {
            throw new IllegalArgumentException("Home location is required to enable Smart Return");
        }
    }

    /** A plan belongs to the local day of its return (#717). */
    public void answerLeftByCar(Instant expectedReturnAt, Instant now, ZoneId zone) {
        if (!smartReturnEnabled || !hasHomeLocation()) {
            throw new IllegalArgumentException("Smart Return must be enabled with a saved home location");
        }
        if (expectedReturnAt == null || !expectedReturnAt.isAfter(now)) {
            throw new IllegalArgumentException("expectedReturnAt must be in the future");
        }
        if (expectedReturnAt.isAfter(now.plus(MAX_RETURN_AHEAD))) {
            throw new IllegalArgumentException("expectedReturnAt must be at most 7 days ahead");
        }
        this.smartReturnTodayStatus = SmartReturnTodayStatus.LEFT_BY_CAR;
        this.todayExpectedReturnAt = expectedReturnAt;
        this.todayReturnCheckClaimedAt = null;
        this.todayReturnCheckClaimExpiresAt = null;
        this.todayReturnCheckCompletedAt = null;
        this.todayNotificationSentAt = null;
        this.smartReturnTodayDate = LocalDate.ofInstant(expectedReturnAt, zone);
        this.smartReturnAnsweredDate = LocalDate.ofInstant(now, zone);
    }

    /** "Not by car" belongs to the local day it was answered on (#717). */
    public void answerNotByCar(Instant now, ZoneId zone) {
        this.smartReturnTodayStatus = SmartReturnTodayStatus.NOT_BY_CAR;
        this.todayExpectedReturnAt = null;
        this.todayReturnCheckClaimedAt = null;
        this.todayReturnCheckClaimExpiresAt = null;
        this.todayReturnCheckCompletedAt = null;
        this.todayNotificationSentAt = null;
        this.smartReturnTodayDate = LocalDate.ofInstant(now, zone);
        this.smartReturnAnsweredDate = smartReturnTodayDate;
    }

    /** A cancel belongs to the local day it was made on (#717). */
    public void cancelToday(Instant now, ZoneId zone) {
        this.smartReturnTodayStatus = SmartReturnTodayStatus.CANCELLED;
        this.todayExpectedReturnAt = null;
        this.todayReturnCheckClaimedAt = null;
        this.todayReturnCheckClaimExpiresAt = null;
        this.todayReturnCheckCompletedAt = null;
        this.todayNotificationSentAt = null;
        this.smartReturnTodayDate = LocalDate.ofInstant(now, zone);
        this.smartReturnAnsweredDate = smartReturnTodayDate;
    }

    /**
     * Moving the return time of a plan on its way back is not a new answer: the plan keeps the day it was
     * given on, so its return day still opens once its check completes (#780). Without such a plan, a
     * return time is a new "left by car" answer.
     */
    public void editReturnTime(Instant expectedReturnAt, Instant now, ZoneId zone) {
        boolean planOnItsWay = planOnItsWayBack(LocalDate.ofInstant(now, zone));
        LocalDate answeredOn = smartReturnAnsweredDate;
        answerLeftByCar(expectedReturnAt, now, zone);
        if (planOnItsWay) {
            this.smartReturnAnsweredDate = answeredOn;
        }
    }

    /**
     * Whether the user has answered for the local day {@code day}, so neither the morning push nor the apps
     * ask that day (#770):
     * <ul>
     *   <li>an answer given that day, of any kind and whatever the return time; or</li>
     *   <li>a plan still on its way back, whose return check has not completed, that returns that day or
     *       later. A plan's return day opens once its check completes.</li>
     * </ul>
     * An answer saved without its day (before V24, or by an older instance) counts for the day it is dated by.
     */
    public boolean answersFor(LocalDate day) {
        Objects.requireNonNull(day, "day");
        LocalDate answeredOn = smartReturnAnsweredDate != null ? smartReturnAnsweredDate : smartReturnTodayDate;
        return day.equals(answeredOn) || planOnItsWayBack(day);
    }

    /** A plan whose return check has not completed, returning on {@code day} or later. */
    private boolean planOnItsWayBack(LocalDate day) {
        boolean plan = smartReturnTodayStatus == SmartReturnTodayStatus.LEFT_BY_CAR
                || smartReturnTodayStatus == SmartReturnTodayStatus.RETURN_CHECK_IN_PROGRESS;
        return plan && todayReturnCheckCompletedAt == null
                && smartReturnTodayDate != null && !smartReturnTodayDate.isBefore(day);
    }

    /**
     * What the user sees on the local day {@code today}: unless they have answered for it
     * ({@link #answersFor}), the status returns to UNKNOWN and the answer, the plan, its check and its
     * notification are cleared (#717, #770). Returns whether anything changed.
     */
    public boolean rollOverToday(LocalDate today) {
        Objects.requireNonNull(today, "today");
        boolean answered = smartReturnTodayStatus != SmartReturnTodayStatus.UNKNOWN || smartReturnTodayDate != null;
        if (!answered || answersFor(today)) {
            return false;
        }
        this.smartReturnTodayStatus = SmartReturnTodayStatus.UNKNOWN;
        this.todayExpectedReturnAt = null;
        this.todayReturnCheckClaimedAt = null;
        this.todayReturnCheckClaimExpiresAt = null;
        this.todayReturnCheckCompletedAt = null;
        this.todayNotificationSentAt = null;
        this.smartReturnTodayDate = null;
        this.smartReturnAnsweredDate = null;
        return true;
    }

    public void markPromptSent(LocalDate promptDate) {
        this.lastSmartReturnPromptDate = Objects.requireNonNull(promptDate, "promptDate");
    }

    public void claimReturnCheck(Instant claimedAt, Instant claimExpiresAt) {
        Objects.requireNonNull(claimedAt, "claimedAt");
        Objects.requireNonNull(claimExpiresAt, "claimExpiresAt");
        if (!claimExpiresAt.isAfter(claimedAt)) {
            throw new IllegalArgumentException("claimExpiresAt must be after claimedAt");
        }
        if (smartReturnTodayStatus != SmartReturnTodayStatus.LEFT_BY_CAR
                && smartReturnTodayStatus != SmartReturnTodayStatus.RETURN_CHECK_IN_PROGRESS) {
            throw new IllegalStateException("Smart Return check is not claimable");
        }
        this.smartReturnTodayStatus = SmartReturnTodayStatus.RETURN_CHECK_IN_PROGRESS;
        // PostgreSQL keeps microseconds. The claim's instant is handed out with the claim and matched exactly
        // when the check completes (#787), so it is kept as it will be stored.
        this.todayReturnCheckClaimedAt = claimedAt.truncatedTo(ChronoUnit.MICROS);
        this.todayReturnCheckClaimExpiresAt = claimExpiresAt;
    }

    /**
     * Completes the return check claimed at {@code claimedAt} (#787). The completion applies only while that
     * claim is still the plan's current claim. After an edit, a new answer or a newer claim it is ignored and
     * nothing changes, so a check still running when the plan changed does not complete the changed plan.
     * An expired claim stays the current claim until the plan is claimed again, so a slow check's completion
     * still applies. A completion without its claim's instant, from an older notification-service, applies
     * as before.
     *
     * @return {@code false} if the completion was ignored because its claim is no longer the current claim
     */
    public boolean completeReturnCheck(Instant claimedAt, boolean notificationSent, Instant now) {
        if (claimedAt != null && !claimedAt.equals(todayReturnCheckClaimedAt)) {
            return false;
        }
        if (smartReturnTodayStatus == SmartReturnTodayStatus.CANCELLED
                || smartReturnTodayStatus == SmartReturnTodayStatus.NOT_BY_CAR
                || !smartReturnEnabled) {
            return true;
        }
        if (smartReturnTodayStatus != SmartReturnTodayStatus.RETURN_CHECK_IN_PROGRESS
                && smartReturnTodayStatus != SmartReturnTodayStatus.LEFT_BY_CAR) {
            throw new IllegalStateException("Smart Return check is not in progress");
        }
        this.smartReturnTodayStatus = SmartReturnTodayStatus.LEFT_BY_CAR;
        this.todayReturnCheckClaimedAt = null;
        this.todayReturnCheckClaimExpiresAt = null;
        this.todayReturnCheckCompletedAt = Objects.requireNonNull(now, "now");
        if (notificationSent) {
            this.todayNotificationSentAt = now;
        }
        return true;
    }

    public void expireReturnCheckClaim() {
        if (smartReturnTodayStatus == SmartReturnTodayStatus.RETURN_CHECK_IN_PROGRESS) {
            this.smartReturnTodayStatus = SmartReturnTodayStatus.LEFT_BY_CAR;
            this.todayReturnCheckClaimedAt = null;
            this.todayReturnCheckClaimExpiresAt = null;
        }
    }

    public boolean hasHomeLocation() {
        return homeLatitude != null && homeLongitude != null;
    }

    /**
     * Clears legacy Smart Return home coordinates (WP-SPA-03 dual-write / HOME delete).
     * Unrelated preferences (lead minutes, default return time, today status) are preserved.
     * Disables Smart Return when home is removed so alerts cannot use stale coordinates.
     */
    public void clearHomeLocation() {
        this.homeLatitude = null;
        this.homeLongitude = null;
        this.homeLabel = null;
        if (this.smartReturnEnabled) {
            this.smartReturnEnabled = false;
        }
    }

    /**
     * Ends today's answer or plan, with its return check, when the user removes the home: a check that was
     * claimed with the old coordinates no longer matches the plan's claim, so its completion records nothing.
     */
    public void clearTodayPlan() {
        this.smartReturnTodayStatus = SmartReturnTodayStatus.UNKNOWN;
        this.todayExpectedReturnAt = null;
        this.todayReturnCheckClaimedAt = null;
        this.todayReturnCheckClaimExpiresAt = null;
        this.todayReturnCheckCompletedAt = null;
        this.todayNotificationSentAt = null;
        this.smartReturnTodayDate = null;
        this.smartReturnAnsweredDate = null;
    }

    /** Mirrors SavedPlace(HOME) into legacy columns without toggling enablement. */
    public void mirrorHomeLocation(double latitude, double longitude, String homeLabel) {
        this.homeLatitude = requireValidLatitude(latitude);
        this.homeLongitude = requireValidLongitude(longitude);
        this.homeLabel = normalizeHomeLabel(homeLabel);
    }

    private static int requireValidRadius(int radius) {
        if (radius < MIN_RADIUS_METERS || radius > MAX_RADIUS_METERS) {
            throw new IllegalArgumentException(
                    "preferredRadiusMeters must be between " + MIN_RADIUS_METERS + " and " + MAX_RADIUS_METERS);
        }
        return radius;
    }

    private static Double requireValidLatitude(Double latitude) {
        if (latitude == null) {
            return null;
        }
        if (latitude < -90.0 || latitude > 90.0 || latitude.isNaN() || latitude.isInfinite()) {
            throw new IllegalArgumentException("homeLatitude must be between -90 and 90");
        }
        return latitude;
    }

    private static Double requireValidLongitude(Double longitude) {
        if (longitude == null) {
            return null;
        }
        if (longitude < -180.0 || longitude > 180.0 || longitude.isNaN() || longitude.isInfinite()) {
            throw new IllegalArgumentException("homeLongitude must be between -180 and 180");
        }
        return longitude;
    }

    private static int requireValidLeadMinutes(int minutes) {
        if (minutes < MIN_SMART_RETURN_LEAD_MINUTES || minutes > MAX_SMART_RETURN_LEAD_MINUTES) {
            throw new IllegalArgumentException("reminderLeadMinutes must be between "
                    + MIN_SMART_RETURN_LEAD_MINUTES + " and " + MAX_SMART_RETURN_LEAD_MINUTES);
        }
        return minutes;
    }

    private static String normalizeHomeLabel(String label) {
        if (label == null) {
            return null;
        }
        String trimmed = TextRules.requireNoNul(label, "homeLabel").trim();
        if (trimmed.isEmpty()) {
            return null;
        }
        return trimmed.length() > 160 ? trimmed.substring(0, 160) : trimmed;
    }

    public UUID id() {
        return id;
    }

    public UUID userProfileId() {
        return userProfileId;
    }

    public int preferredRadiusMeters() {
        return preferredRadiusMeters;
    }

    public boolean notificationsEnabled() {
        return notificationsEnabled;
    }

    public PreferredLocale preferredLocale() {
        return preferredLocale;
    }

    public boolean smartReturnEnabled() {
        return smartReturnEnabled;
    }

    public Double homeLatitude() {
        return homeLatitude;
    }

    public Double homeLongitude() {
        return homeLongitude;
    }

    public String homeLabel() {
        return homeLabel;
    }

    public LocalTime defaultReturnTime() {
        return defaultReturnTime;
    }

    public int reminderLeadMinutes() {
        return reminderLeadMinutes;
    }

    public LocalDate lastSmartReturnPromptDate() {
        return lastSmartReturnPromptDate;
    }

    public SmartReturnTodayStatus smartReturnTodayStatus() {
        return smartReturnTodayStatus;
    }

    public Instant todayExpectedReturnAt() {
        return todayExpectedReturnAt;
    }

    public Instant todayReturnCheckClaimedAt() {
        return todayReturnCheckClaimedAt;
    }

    public Instant todayReturnCheckClaimExpiresAt() {
        return todayReturnCheckClaimExpiresAt;
    }

    public Instant todayReturnCheckCompletedAt() {
        return todayReturnCheckCompletedAt;
    }

    public LocalDate smartReturnTodayDate() {
        return smartReturnTodayDate;
    }

    public LocalDate smartReturnAnsweredDate() {
        return smartReturnAnsweredDate;
    }

    public Instant todayNotificationSentAt() {
        return todayNotificationSentAt;
    }

    public Long version() {
        return version;
    }
}
