package com.parkio.parking.infrastructure.config;

import java.time.Duration;
import org.springframework.boot.context.properties.ConfigurationProperties;

/** Binds {@code parkio.parking.*}: tunable nearby-search and moderation-lifecycle settings. */
@ConfigurationProperties(prefix = "parkio.parking")
public class ParkingProperties {

    private Search search = new Search();
    private Moderation moderation = new Moderation();
    private Session session = new Session();
    private Decision decision = new Decision();
    private ExposureShadow exposureShadow = new ExposureShadow();
    private Verification verification = new Verification();
    private Claim claim = new Claim();
    private Suspension suspension = new Suspension();

    public Verification getVerification() {
        return verification;
    }

    public void setVerification(Verification verification) {
        this.verification = verification;
    }

    public Claim getClaim() {
        return claim;
    }

    public void setClaim(Claim claim) {
        this.claim = claim;
    }

    public Suspension getSuspension() {
        return suspension;
    }

    public void setSuspension(Suspension suspension) {
        this.suspension = suspension;
    }

    /** Community reports on published spots. */
    public static class Verification {

        /**
         * Restores the visibility rule that one negative report hides a published spot. It does not
         * restore the old verify answers: a hidden spot answers {@code SPOT_NOT_FOUND} to every report.
         * Off: a spot with one negative report stays listed until a second driver reports it.
         */
        private boolean singleReportHides = false;

        public boolean isSingleReportHides() {
            return singleReportHides;
        }

        public void setSingleReportHides(boolean singleReportHides) {
            this.singleReportHides = singleReportHides;
        }
    }

    /** Claims of community spots ("Buraya park ettim"): how many an account may make, and taking one back. */
    public static class Claim {

        /** How long after a claim ending its parking record re-opens the spot; zero switches it off. */
        private Duration undoWindow = Duration.ofMinutes(5);
        /** How many spots one account may claim in any 60 minutes, given back or not. */
        private int maxPerHour = 6;
        /** How many spots one account may claim in any 24 hours, given back or not. */
        private int maxPerDay = 20;

        public Duration getUndoWindow() {
            return undoWindow;
        }

        public void setUndoWindow(Duration undoWindow) {
            this.undoWindow = undoWindow;
        }

        public int getMaxPerHour() {
            return maxPerHour;
        }

        public void setMaxPerHour(int maxPerHour) {
            this.maxPerHour = maxPerHour;
        }

        public int getMaxPerDay() {
            return maxPerDay;
        }

        public void setMaxPerDay(int maxPerDay) {
            this.maxPerDay = maxPerDay;
        }
    }

    /** What a suspension of a spot's owner does to the owner's open spots. */
    public static class Suspension {

        private boolean endOpenSpots = true;

        public boolean isEndOpenSpots() {
            return endOpenSpots;
        }

        public void setEndOpenSpots(boolean endOpenSpots) {
            this.endOpenSpots = endOpenSpots;
        }
    }

    public Search getSearch() {
        return search;
    }

    public void setSearch(Search search) {
        this.search = search;
    }

    public Moderation getModeration() {
        return moderation;
    }

    public void setModeration(Moderation moderation) {
        this.moderation = moderation;
    }

    public Session getSession() {
        return session;
    }

    public void setSession(Session session) {
        this.session = session;
    }

    public Decision getDecision() {
        return decision;
    }

    public void setDecision(Decision decision) {
        this.decision = decision;
    }

    public ExposureShadow getExposureShadow() {
        return exposureShadow;
    }

    public void setExposureShadow(ExposureShadow exposureShadow) {
        this.exposureShadow = exposureShadow;
    }

    /**
     * WP-05.13 request-path exposure shadow. Defaults disabled with conservative sampling.
     */
    public static class ExposureShadow {

        private boolean enabled = false;
        private int samplePercent = 10;
        private long timeBudgetMillis = 25;

        public boolean isEnabled() {
            return enabled;
        }

        public void setEnabled(boolean enabled) {
            this.enabled = enabled;
        }

        public int getSamplePercent() {
            return samplePercent;
        }

        public void setSamplePercent(int samplePercent) {
            this.samplePercent = samplePercent;
        }

        public long getTimeBudgetMillis() {
            return timeBudgetMillis;
        }

        public void setTimeBudgetMillis(long timeBudgetMillis) {
            this.timeBudgetMillis = timeBudgetMillis;
        }
    }

    /**
     * Non-authoritative Decision Engine shadow settings.
     * {@code shadow-enabled} defaults false in every environment.
     */
    public static class Decision {

        private boolean shadowEnabled = false;
        private Authority authority = new Authority();

        public boolean isShadowEnabled() {
            return shadowEnabled;
        }

        public void setShadowEnabled(boolean shadowEnabled) {
            this.shadowEnabled = shadowEnabled;
        }

        public Authority getAuthority() {
            return authority;
        }

        public void setAuthority(Authority authority) {
            this.authority = authority;
        }
    }

    /**
     * Controlled Decision Engine authority (WP-05.8). Defaults disabled / 0% canary.
     * Never enable in production profiles without explicit human-controlled config.
     */
    public static class Authority {

        private boolean enabled = false;
        private int canaryPercentage = 0;
        private String policyVersion = "decision-shadow-v1";

        public boolean isEnabled() {
            return enabled;
        }

        public void setEnabled(boolean enabled) {
            this.enabled = enabled;
        }

        public int getCanaryPercentage() {
            return canaryPercentage;
        }

        public void setCanaryPercentage(int canaryPercentage) {
            this.canaryPercentage = canaryPercentage;
        }

        public String getPolicyVersion() {
            return policyVersion;
        }

        public void setPolicyVersion(String policyVersion) {
            this.policyVersion = policyVersion;
        }
    }

    /**
     * Parking-session stale lifecycle: confirmation, reminders, auto-complete, retention.
     * Durations use ISO-8601 ({@code PT24H}) and may be overridden by env vars.
     */
    public static class Session {

        private Duration confirmAfter = Duration.ofHours(24);
        private Duration reminder2After = Duration.ofHours(48);
        private Duration autoCompleteAfter = Duration.ofHours(72);
        private Duration schedulerRate = Duration.ofHours(1);
        private int schedulerBatchSize = 100;
        private boolean remindersEnabled = true;
        private boolean autoCompleteEnabled = true;
        private boolean notificationEnabled = true;
        private boolean retentionEnabled = false;
        private Duration retentionAfter = Duration.ofDays(365);

        public Duration getConfirmAfter() {
            return confirmAfter;
        }

        public void setConfirmAfter(Duration confirmAfter) {
            this.confirmAfter = confirmAfter;
        }

        public Duration getReminder2After() {
            return reminder2After;
        }

        public void setReminder2After(Duration reminder2After) {
            this.reminder2After = reminder2After;
        }

        public Duration getAutoCompleteAfter() {
            return autoCompleteAfter;
        }

        public void setAutoCompleteAfter(Duration autoCompleteAfter) {
            this.autoCompleteAfter = autoCompleteAfter;
        }

        public Duration getSchedulerRate() {
            return schedulerRate;
        }

        public void setSchedulerRate(Duration schedulerRate) {
            this.schedulerRate = schedulerRate;
        }

        public int getSchedulerBatchSize() {
            return schedulerBatchSize;
        }

        public void setSchedulerBatchSize(int schedulerBatchSize) {
            this.schedulerBatchSize = schedulerBatchSize;
        }

        public boolean isRemindersEnabled() {
            return remindersEnabled;
        }

        public void setRemindersEnabled(boolean remindersEnabled) {
            this.remindersEnabled = remindersEnabled;
        }

        public boolean isAutoCompleteEnabled() {
            return autoCompleteEnabled;
        }

        public void setAutoCompleteEnabled(boolean autoCompleteEnabled) {
            this.autoCompleteEnabled = autoCompleteEnabled;
        }

        public boolean isNotificationEnabled() {
            return notificationEnabled;
        }

        public void setNotificationEnabled(boolean notificationEnabled) {
            this.notificationEnabled = notificationEnabled;
        }

        public boolean isRetentionEnabled() {
            return retentionEnabled;
        }

        public void setRetentionEnabled(boolean retentionEnabled) {
            this.retentionEnabled = retentionEnabled;
        }

        public Duration getRetentionAfter() {
            return retentionAfter;
        }

        public void setRetentionAfter(Duration retentionAfter) {
            this.retentionAfter = retentionAfter;
        }
    }

    /**
     * Moderation-lifecycle windows. {@code activeDuration} is the advertised user-visible
     * lifetime and is only ever spent once a spot is published, never while it waits on
     * moderation. See {@code ModerationPolicy} for how the windows compose.
     */
    public static class Moderation {

        private Duration activeDuration = Duration.ofMinutes(10);
        private Duration validationTimeout = Duration.ofMinutes(2);
        private Duration validationRetryBackoff = Duration.ofMinutes(1);
        private int maxValidationAttempts = 3;
        /**
         * Human review SLA after AI lands the spot in PENDING_REVIEW. A breach is recorded
         * (metric and log); it does not end the review.
         */
        private Duration reviewTimeout = Duration.ofMinutes(15);
        /**
         * Hard ceiling from submission time. Approvals at or past this age fail as
         * REVIEW_FAILED (stale) instead of publishing a fresh TTL for an old report, and a
         * spot still pending at this age fails the same way on the next timeout-job run.
         */
        private Duration maxPublishableAge = Duration.ofMinutes(30);
        /**
         * Whether a moderator's case rejection that reaches a published spot after it ended (expired or
         * taken) is confirmed, so the owner is charged and told as for a live spot.
         */
        private boolean confirmRejectionAfterEnd = true;

        public boolean isConfirmRejectionAfterEnd() {
            return confirmRejectionAfterEnd;
        }

        public void setConfirmRejectionAfterEnd(boolean confirmRejectionAfterEnd) {
            this.confirmRejectionAfterEnd = confirmRejectionAfterEnd;
        }

        public Duration getActiveDuration() {
            return activeDuration;
        }

        public void setActiveDuration(Duration activeDuration) {
            this.activeDuration = activeDuration;
        }

        public Duration getValidationTimeout() {
            return validationTimeout;
        }

        public void setValidationTimeout(Duration validationTimeout) {
            this.validationTimeout = validationTimeout;
        }

        public Duration getValidationRetryBackoff() {
            return validationRetryBackoff;
        }

        public void setValidationRetryBackoff(Duration validationRetryBackoff) {
            this.validationRetryBackoff = validationRetryBackoff;
        }

        public int getMaxValidationAttempts() {
            return maxValidationAttempts;
        }

        public void setMaxValidationAttempts(int maxValidationAttempts) {
            this.maxValidationAttempts = maxValidationAttempts;
        }

        public Duration getReviewTimeout() {
            return reviewTimeout;
        }

        public void setReviewTimeout(Duration reviewTimeout) {
            this.reviewTimeout = reviewTimeout;
        }

        public Duration getMaxPublishableAge() {
            return maxPublishableAge;
        }

        public void setMaxPublishableAge(Duration maxPublishableAge) {
            this.maxPublishableAge = maxPublishableAge;
        }
    }

    public static class Search {

        private double defaultRadiusMeters = 1000;
        private int defaultResultLimit = 10;
        private double maxRadiusMeters = 50000;
        private int maxResultLimit = 50;

        public double getDefaultRadiusMeters() {
            return defaultRadiusMeters;
        }

        public void setDefaultRadiusMeters(double defaultRadiusMeters) {
            this.defaultRadiusMeters = defaultRadiusMeters;
        }

        public int getDefaultResultLimit() {
            return defaultResultLimit;
        }

        public void setDefaultResultLimit(int defaultResultLimit) {
            this.defaultResultLimit = defaultResultLimit;
        }

        public double getMaxRadiusMeters() {
            return maxRadiusMeters;
        }

        public void setMaxRadiusMeters(double maxRadiusMeters) {
            this.maxRadiusMeters = maxRadiusMeters;
        }

        public int getMaxResultLimit() {
            return maxResultLimit;
        }

        public void setMaxResultLimit(int maxResultLimit) {
            this.maxResultLimit = maxResultLimit;
        }
    }
}
