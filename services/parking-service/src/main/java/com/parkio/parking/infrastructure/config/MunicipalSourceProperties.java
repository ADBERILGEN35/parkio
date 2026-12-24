package com.parkio.parking.infrastructure.config;

import com.parkio.parking.externalsource.MunicipalSourceOperatingMode;
import java.time.Duration;
import java.util.List;
import org.springframework.util.unit.DataSize;
import org.springframework.boot.context.properties.ConfigurationProperties;
import org.springframework.validation.Errors;
import org.springframework.validation.Validator;

/**
 * Municipal source settings. The class is also its own {@link Validator}: Spring Boot runs
 * {@link #validate} when it binds the properties, so a value that breaks a rule there refuses startup.
 */
@ConfigurationProperties(prefix = "parkio.municipal")
public class MunicipalSourceProperties implements Validator {
    /** The shortest timeout that {@code SimpleClientHttpRequestFactory} does not turn into none. */
    private static final Duration SHORTEST_TIMEOUT = Duration.ofMillis(1);
    /**
     * The shortest timeout that {@code SimpleClientHttpRequestFactory} cannot hold (#661). It narrows
     * {@code toMillis()} to an int, so 2^31 ms (about 24.9 days) and more wrap around.
     */
    private static final Duration INT_MILLIS_LIMIT = Duration.ofMillis(1L << 31);

    /**
     * CL-F22: 0 is the only way to disable the unchanged-feed alert. A negative value fails the binding,
     * so the service refuses to start, and the error names the full property. An empty value keeps the
     * 4h default: Spring binds it as null and does not call the setter.
     */
    static Duration requireUnchangedFeedAlertAfter(String property, Duration value) {
        if (value == null || value.isNegative()) {
            throw new IllegalArgumentException(
                    property + " must be 0 (alert disabled) or a positive duration, was " + value);
        }
        return value;
    }

    /**
     * Spring Boot validates every object that it binds under {@code parkio.municipal} with this root
     * object. The rules below apply to every source that is fetched over HTTP: İZUM, İSPARK, ANPARK,
     * Konya and Kayseri (#637). The other sources have no HTTP client and so no timeout to check: the
     * OSM import reads a local file, İZELMAN imports CSV files from an operator directory
     * ({@link IzelmanProperties} set that directory and a size cap, and no HTTP settings), and the fake
     * test provider fetches nothing.
     */
    @Override
    public boolean supports(Class<?> type) {
        return HttpFeed.class.isAssignableFrom(type);
    }

    /**
     * #615, #637, #661: the rules for the timeouts of every HTTP feed. Each error is reported on the
     * timeout it concerns, so the startup failure names that property, its value and its origin, such as
     * the environment variable.
     * <ul>
     *   <li>The connect and read timeouts must be at least 1 ms. {@code SimpleClientHttpRequestFactory}
     *       hands whole milliseconds to {@code HttpURLConnection}, which treats 0 as no timeout, and it
     *       skips a negative value, which leaves none. {@code max-response-time} is checked only between
     *       reads, so it does not end a read that waits forever.</li>
     *   <li>They must also be less than 2^31 ms, about 24.9 days. The factory narrows the milliseconds to
     *       an int, so a longer timeout wraps around, to a negative value that sets no timeout or to a much
     *       shorter one.</li>
     *   <li>The body is read only until {@code max-response-time} after the request starts, so a connect
     *       plus a full read timeout must end before that bound. Otherwise a first byte that arrives
     *       within the read timeout still fails, on the time bound and without a retry, and the run is
     *       classified {@code unknown} instead of {@code read_timeout}.</li>
     * </ul>
     * The rules apply whether or not the source is enabled, so a bad value fails the deploy that sets it,
     * not a later one that enables the source. Every feed's defaults pass, so only overridden values can
     * fail.
     */
    @Override
    public void validate(Object target, Errors errors) {
        HttpFeed feed = (HttpFeed) target;
        String source = feed.sourceName();
        Duration connect = feed.getConnectTimeout();
        Duration read = feed.getReadTimeout();
        Duration max = feed.getMaxResponseTime();
        if (connect != null && connect.compareTo(SHORTEST_TIMEOUT) < 0) {
            errors.rejectValue("connectTimeout", "noTimeout", String.format(
                    "%s connect-timeout (%s) must be at least 1ms. The HTTP client counts whole "
                            + "milliseconds and treats 0 or less as no timeout, which leaves the wait for a "
                            + "connection to the operating system.",
                    source, print(connect)));
        }
        if (read != null && read.compareTo(SHORTEST_TIMEOUT) < 0) {
            errors.rejectValue("readTimeout", "noTimeout", String.format(
                    "%s read-timeout (%s) must be at least 1ms. The HTTP client counts whole "
                            + "milliseconds and treats 0 or less as no timeout, and max-response-time is "
                            + "checked only between reads, so a feed that stops sending could hold the %s "
                            + "sync until the connection drops or the service restarts.",
                    source, print(read), source));
        }
        boolean connectHeld = rejectBeyondIntMillis(errors, "connectTimeout", "connect-timeout", source, connect);
        boolean readHeld = rejectBeyondIntMillis(errors, "readTimeout", "read-timeout", source, read);
        // A timeout beyond the int limit is refused already, and the sum could overflow a Duration.
        if (connect == null || read == null || max == null || !connectHeld || !readHeld) {
            return;
        }
        if (connect.plus(read).compareTo(max) >= 0) {
            errors.rejectValue("readTimeout", "notInsideMaxResponseTime", String.format(
                    "%s connect-timeout (%s) + read-timeout (%s) must be less than max-response-time (%s), "
                            + "because the body is read only until max-response-time after the request "
                            + "starts. Raise PARKIO_MUNICIPAL_%s_MAX_RESPONSE_TIME together with "
                            + "PARKIO_MUNICIPAL_%s_READ_TIMEOUT.",
                    source, print(connect), print(read), print(max), source, source));
        }
    }

    /** Rejects a timeout of 2^31 ms or more, and returns whether the timeout passes that rule. */
    private static boolean rejectBeyondIntMillis(
            Errors errors, String field, String name, String source, Duration timeout) {
        if (timeout == null || timeout.compareTo(INT_MILLIS_LIMIT) < 0) {
            return true;
        }
        errors.rejectValue(field, "beyondIntMillis", String.format(
                "%s %s (%s) must be less than 2147483648ms (2^31 ms, about 24.9 days). The HTTP client "
                        + "holds the timeout as an int of milliseconds, so a longer one wraps around, to a "
                        + "negative value that sets no timeout or to a much shorter one.",
                source, name, print(timeout)));
        return false;
    }

    /**
     * A municipal source that is fetched over HTTP. Its client reads the feed through
     * {@code BoundedFeedResponses} with these settings, which {@link #validate} checks at startup.
     */
    public interface HttpFeed {
        /**
         * The source as its environment variables name it: {@code KONYA} in
         * {@code PARKIO_MUNICIPAL_KONYA_READ_TIMEOUT}. Not a getter, so it is not bound as a property.
         */
        String sourceName();

        Duration getConnectTimeout();

        Duration getReadTimeout();

        Duration getMaxResponseTime();
    }

    private static String print(Duration duration) {
        if (duration.getNano() == 0) {
            return duration.getSeconds() + "s";
        }
        return duration.getNano() % 1_000_000 == 0 ? duration.toMillis() + "ms" : duration.toString();
    }

    private boolean enabled;
    private boolean manualSyncEnabled;
    private Izum izum = new Izum();
    private Ispark ispark = new Ispark();
    private Anpark anpark = new Anpark();
    private Konya konya = new Konya();
    private Kayseri kayseri = new Kayseri();
    private Osm osm = new Osm();
    private FakeTest fakeTest = new FakeTest();
    private Sla sla = new Sla();
    private Sync sync = new Sync();
    private Discovery discovery = new Discovery();
    private Ops ops = new Ops();

    public boolean isEnabled() { return enabled; }
    public void setEnabled(boolean enabled) { this.enabled = enabled; }
    public boolean isManualSyncEnabled() { return manualSyncEnabled; }
    public void setManualSyncEnabled(boolean manualSyncEnabled) { this.manualSyncEnabled = manualSyncEnabled; }
    public Izum getIzum() { return izum; }
    public void setIzum(Izum izum) { this.izum = izum; }
    public Ispark getIspark() { return ispark; }
    public void setIspark(Ispark ispark) { this.ispark = ispark == null ? new Ispark() : ispark; }
    public Anpark getAnpark() { return anpark; }
    public void setAnpark(Anpark anpark) { this.anpark = anpark == null ? new Anpark() : anpark; }
    public Konya getKonya() { return konya; }
    public void setKonya(Konya konya) { this.konya = konya == null ? new Konya() : konya; }
    public Kayseri getKayseri() { return kayseri; }
    public void setKayseri(Kayseri kayseri) { this.kayseri = kayseri == null ? new Kayseri() : kayseri; }
    public Osm getOsm() { return osm; }
    public void setOsm(Osm osm) { this.osm = osm; }
    public FakeTest getFakeTest() { return fakeTest; }
    public void setFakeTest(FakeTest fakeTest) {
        this.fakeTest = fakeTest == null ? new FakeTest() : fakeTest;
    }
    public Sla getSla() { return sla; }
    public void setSla(Sla sla) { this.sla = sla; }
    public Sync getSync() { return sync; }
    public void setSync(Sync sync) { this.sync = sync == null ? new Sync() : sync; }
    public Discovery getDiscovery() { return discovery; }
    public void setDiscovery(Discovery discovery) { this.discovery = discovery; }
    public Ops getOps() { return ops; }
    public void setOps(Ops ops) { this.ops = ops; }

    /**
     * MUNI-SYNC-RESILIENCE-01: provider-neutral stale RUNNING recovery.
     * Distinct from {@link Sla#staleRunningAfterSeconds} (observability-only alert threshold).
     */
    public static class Sync {
        /** When true, tryStart/startup/watchdog may terminalize orphan RUNNING rows. */
        private boolean staleRunRecoveryEnabled = true;
        /**
         * RUNNING rows with {@code started_at} strictly older than {@code now - threshold}
         * are eligible for recovery. Default 20m ≫ HTTP budgets (~25s) and SLA alert (10m).
         */
        private Duration staleRunningThreshold = Duration.ofMinutes(20);
        private boolean staleRunWatchdogEnabled = true;
        private long staleRunWatchdogFixedDelayMs = 120_000L;
        /**
         * A run whose rejected records are the same set for this many runs in a row, and at most
         * {@link #stableRejectedMaxShare} of the records received, removes car parks that left the feed: the
         * provider's standing bad records are its data, not a cut feed.
         */
        private int stableRejectedRuns = 3;
        private double stableRejectedMaxShare = 0.02d;

        public boolean isStaleRunRecoveryEnabled() { return staleRunRecoveryEnabled; }
        public void setStaleRunRecoveryEnabled(boolean staleRunRecoveryEnabled) {
            this.staleRunRecoveryEnabled = staleRunRecoveryEnabled;
        }
        public Duration getStaleRunningThreshold() {
            return staleRunningThreshold == null || staleRunningThreshold.isNegative()
                    || staleRunningThreshold.isZero()
                    ? Duration.ofMinutes(20)
                    : staleRunningThreshold;
        }
        public void setStaleRunningThreshold(Duration staleRunningThreshold) {
            this.staleRunningThreshold = staleRunningThreshold;
        }
        public boolean isStaleRunWatchdogEnabled() { return staleRunWatchdogEnabled; }
        public void setStaleRunWatchdogEnabled(boolean staleRunWatchdogEnabled) {
            this.staleRunWatchdogEnabled = staleRunWatchdogEnabled;
        }
        public long getStaleRunWatchdogFixedDelayMs() {
            return Math.max(1_000L, staleRunWatchdogFixedDelayMs);
        }
        public void setStaleRunWatchdogFixedDelayMs(long staleRunWatchdogFixedDelayMs) {
            this.staleRunWatchdogFixedDelayMs = staleRunWatchdogFixedDelayMs;
        }
        public int getStableRejectedRuns() { return Math.max(1, stableRejectedRuns); }
        public void setStableRejectedRuns(int stableRejectedRuns) { this.stableRejectedRuns = stableRejectedRuns; }
        public double getStableRejectedMaxShare() {
            return Double.isNaN(stableRejectedMaxShare) ? 0.02d : Math.min(1d, Math.max(0d, stableRejectedMaxShare));
        }
        public void setStableRejectedMaxShare(double stableRejectedMaxShare) {
            this.stableRejectedMaxShare = stableRejectedMaxShare;
        }
    }

    /**
     * WP-SPA-13 test-only provider. Defaults off; never enable in production.
     */
    public static class FakeTest {
        private boolean enabled = false;
        private boolean publicationEnabled = false;

        public boolean isEnabled() { return enabled; }
        public void setEnabled(boolean enabled) { this.enabled = enabled; }
        public boolean isPublicationEnabled() { return publicationEnabled; }
        public void setPublicationEnabled(boolean publicationEnabled) {
            this.publicationEnabled = publicationEnabled;
        }
    }

    /**
     * Operator-facing municipal ops controls (DATA-WP-15 / DATA-WP-16 / DATA-WP-18).
     * Quality report is read-only aggregates; never triggers sync, import or linking.
     * Source-mode SLA and district coverage are independent of each other and of the
     * main quality-report flag (district requires the controller to be registered).
     * Canonical defaults off everywhere; leave-on gates are DATA-WP-15A / 16A / 18A.
     */
    public static class Ops {
        private boolean qualityReportEnabled = false;
        private boolean sourceModeSlaEnabled = false;
        private boolean districtCoverageEnabled = false;
        private int recentRunLimitDefault = 20;
        private int recentRunLimitMax = 100;
        private DistrictCoverage districtCoverage = new DistrictCoverage();

        public boolean isQualityReportEnabled() { return qualityReportEnabled; }
        public void setQualityReportEnabled(boolean qualityReportEnabled) {
            this.qualityReportEnabled = qualityReportEnabled;
        }
        public boolean isSourceModeSlaEnabled() { return sourceModeSlaEnabled; }
        public void setSourceModeSlaEnabled(boolean sourceModeSlaEnabled) {
            this.sourceModeSlaEnabled = sourceModeSlaEnabled;
        }
        public boolean isDistrictCoverageEnabled() { return districtCoverageEnabled; }
        public void setDistrictCoverageEnabled(boolean districtCoverageEnabled) {
            this.districtCoverageEnabled = districtCoverageEnabled;
        }
        /** Clamped into [1, max] because binding order of the two limits is not guaranteed. */
        public int getRecentRunLimitDefault() {
            return Math.min(Math.max(1, recentRunLimitDefault), getRecentRunLimitMax());
        }
        public void setRecentRunLimitDefault(int recentRunLimitDefault) {
            this.recentRunLimitDefault = recentRunLimitDefault;
        }
        public int getRecentRunLimitMax() { return Math.max(1, recentRunLimitMax); }
        public void setRecentRunLimitMax(int recentRunLimitMax) {
            this.recentRunLimitMax = recentRunLimitMax;
        }
        public DistrictCoverage getDistrictCoverage() { return districtCoverage; }
        public void setDistrictCoverage(DistrictCoverage districtCoverage) {
            this.districtCoverage = districtCoverage == null ? new DistrictCoverage() : districtCoverage;
        }
    }

    /** DATA-WP-18 district coverage asset and bound configuration. */
    public static class DistrictCoverage {
        private String assetPath = "";
        private String expectedSha256 =
                "6f4f43e4ce8139ddca4606582d903f047cb7c73810f8b876541a1ec3994ffd89";
        private String nameProperty = "adi";
        private int expectedCount = 30;
        private int maxFacilities = 10_000;
        private int cacheTtlSeconds = 45;
        /** DATA-WP-19: when true, load normalized asset and use JTS topology assignment. */
        private boolean topologyPolicyEnabled = false;
        private String topologyPolicyVersion =
                com.parkio.parking.externalsource.district.MunicipalDistrictTopologyPolicy
                        .TOPOLOGY_POLICY_VERSION;
        private String normalizedAssetPath = "";
        private String normalizedAssetSha256 =
                com.parkio.parking.externalsource.district.MunicipalDistrictTopologyPolicy
                        .NORMALIZED_ASSET_SHA256;

        public String getAssetPath() { return assetPath; }
        public void setAssetPath(String assetPath) {
            this.assetPath = assetPath == null ? "" : assetPath;
        }
        public String getExpectedSha256() { return expectedSha256; }
        public void setExpectedSha256(String expectedSha256) {
            this.expectedSha256 = expectedSha256 == null ? "" : expectedSha256;
        }
        public String getNameProperty() { return nameProperty; }
        public void setNameProperty(String nameProperty) {
            this.nameProperty = nameProperty == null || nameProperty.isBlank() ? "adi" : nameProperty;
        }
        public int getExpectedCount() { return Math.max(1, expectedCount); }
        public void setExpectedCount(int expectedCount) { this.expectedCount = expectedCount; }
        public int getMaxFacilities() { return Math.max(1, maxFacilities); }
        public void setMaxFacilities(int maxFacilities) { this.maxFacilities = maxFacilities; }
        public int getCacheTtlSeconds() { return Math.max(1, cacheTtlSeconds); }
        public void setCacheTtlSeconds(int cacheTtlSeconds) { this.cacheTtlSeconds = cacheTtlSeconds; }

        public boolean isTopologyPolicyEnabled() { return topologyPolicyEnabled; }
        public void setTopologyPolicyEnabled(boolean topologyPolicyEnabled) {
            this.topologyPolicyEnabled = topologyPolicyEnabled;
        }
        public String getTopologyPolicyVersion() { return topologyPolicyVersion; }
        public void setTopologyPolicyVersion(String topologyPolicyVersion) {
            this.topologyPolicyVersion = topologyPolicyVersion == null || topologyPolicyVersion.isBlank()
                    ? com.parkio.parking.externalsource.district.MunicipalDistrictTopologyPolicy
                            .TOPOLOGY_POLICY_VERSION
                    : topologyPolicyVersion;
        }
        public String getNormalizedAssetPath() { return normalizedAssetPath; }
        public void setNormalizedAssetPath(String normalizedAssetPath) {
            this.normalizedAssetPath = normalizedAssetPath == null ? "" : normalizedAssetPath;
        }
        public String getNormalizedAssetSha256() { return normalizedAssetSha256; }
        public void setNormalizedAssetSha256(String normalizedAssetSha256) {
            this.normalizedAssetSha256 = normalizedAssetSha256 == null ? "" : normalizedAssetSha256;
        }
    }

    /**
     * Nearby duplicate-presentation controls (DATA-WP-07 / DATA-WP-12).
     * Canonical default on; production profile pins false until separate approval.
     * Query-time only; never mutates registry state.
     */
    public static class Discovery {
        private boolean duplicatePresentationEnabled = true;
        private double duplicateRadiusMeters = 100.0;
        private int overfetchFactor = 2;
        private int overfetchAbsoluteMax = 200;
        private java.util.List<String> supportedPairs = java.util.List.of("IZUM_OSM", "IZELMAN_OSM");

        public boolean isDuplicatePresentationEnabled() { return duplicatePresentationEnabled; }
        public void setDuplicatePresentationEnabled(boolean duplicatePresentationEnabled) {
            this.duplicatePresentationEnabled = duplicatePresentationEnabled;
        }
        public double getDuplicateRadiusMeters() { return duplicateRadiusMeters; }
        public void setDuplicateRadiusMeters(double duplicateRadiusMeters) {
            this.duplicateRadiusMeters = duplicateRadiusMeters;
        }
        public int getOverfetchFactor() { return overfetchFactor; }
        public void setOverfetchFactor(int overfetchFactor) {
            this.overfetchFactor = Math.max(1, overfetchFactor);
        }
        public int getOverfetchAbsoluteMax() { return overfetchAbsoluteMax; }
        public void setOverfetchAbsoluteMax(int overfetchAbsoluteMax) {
            this.overfetchAbsoluteMax = Math.max(1, overfetchAbsoluteMax);
        }
        public java.util.List<String> getSupportedPairs() { return supportedPairs; }
        public void setSupportedPairs(java.util.List<String> supportedPairs) {
            this.supportedPairs = supportedPairs == null ? java.util.List.of() : supportedPairs;
        }
    }

    /**
     * Operational SLA thresholds (integration health). Distinct from occupancy
     * freshness aging/stale seconds on the source row.
     */
    public static class Sla {
        private int warningConsecutiveFailures = 3;
        private int criticalConsecutiveFailures = 5;
        private long warningSecondsSinceSuccess = 600;
        private long criticalSecondsSinceSuccess = 1800;
        private long staleRunningAfterSeconds = 600;
        private long recoveringWindowSeconds = 900;
        private long failureWindowSeconds = 86400;

        public int getWarningConsecutiveFailures() { return warningConsecutiveFailures; }
        public void setWarningConsecutiveFailures(int warningConsecutiveFailures) {
            this.warningConsecutiveFailures = warningConsecutiveFailures;
        }
        public int getCriticalConsecutiveFailures() { return criticalConsecutiveFailures; }
        public void setCriticalConsecutiveFailures(int criticalConsecutiveFailures) {
            this.criticalConsecutiveFailures = criticalConsecutiveFailures;
        }
        public long getWarningSecondsSinceSuccess() { return warningSecondsSinceSuccess; }
        public void setWarningSecondsSinceSuccess(long warningSecondsSinceSuccess) {
            this.warningSecondsSinceSuccess = warningSecondsSinceSuccess;
        }
        public long getCriticalSecondsSinceSuccess() { return criticalSecondsSinceSuccess; }
        public void setCriticalSecondsSinceSuccess(long criticalSecondsSinceSuccess) {
            this.criticalSecondsSinceSuccess = criticalSecondsSinceSuccess;
        }
        public long getStaleRunningAfterSeconds() { return staleRunningAfterSeconds; }
        public void setStaleRunningAfterSeconds(long staleRunningAfterSeconds) {
            this.staleRunningAfterSeconds = staleRunningAfterSeconds;
        }
        public long getRecoveringWindowSeconds() { return recoveringWindowSeconds; }
        public void setRecoveringWindowSeconds(long recoveringWindowSeconds) {
            this.recoveringWindowSeconds = recoveringWindowSeconds;
        }
        public long getFailureWindowSeconds() { return failureWindowSeconds; }
        public void setFailureWindowSeconds(long failureWindowSeconds) {
            this.failureWindowSeconds = failureWindowSeconds;
        }
    }

    public static class Izum implements HttpFeed {
        private boolean enabled;
        private String baseUrl = "https://openapi.izmir.bel.tr";
        private String path = "/api/ibb/izum/otoparklar";
        /**
         * At least 1 ms, as the HTTP client treats 0 or less as no timeout (#615), and less than 2^31 ms,
         * which it cannot hold in its int of milliseconds (#661).
         */
        private Duration connectTimeout = Duration.ofSeconds(2);
        /**
         * Socket read timeout, which also bounds the wait for the first byte (#523: up to 24.9 s on
         * 2026-11-23, and past the former 27 s for most requests in the slow hours of 2026-12-12).
         * Connect plus read timeout must stay inside {@code maxResponseTime}, and each must
         * be at least 1 ms and less than 2^31 ms; startup refuses values that break this (#615, #661, see
         * {@link MunicipalSourceProperties#validate}).
         */
        private Duration readTimeout = Duration.ofSeconds(45);
        /** One retry: a run whose attempts all time out then still ends inside one polling interval. */
        private int maxRetries = 1;
        /** Response body bound (CL-F23); exceeding it fails the fetch without a retry. */
        private DataSize maxResponseSize = DataSize.ofMegabytes(16);
        /** Whole-response time bound from request start (CL-F23); a slow drip is cut off here. */
        private Duration maxResponseTime = Duration.ofSeconds(50);
        private boolean schedulerEnabled;
        private long fixedDelayMs = 120000;
        private Long staleAfterSeconds;
        private Long agingAfterSeconds;
        /**
         * Operator alert threshold for a feed that repeats its previous run unchanged (CL-F22, owner
         * option C). Zero disables the alert; a negative value is refused at startup. It never changes
         * public freshness or counts.
         */
        private Duration unchangedFeedAlertAfter = Duration.ofHours(4);
        /**
         * Car parks known to be missing from the feed, each {@code externalId:lastSeen:acknowledged} (ISO
         * dates, UTC): they do not count toward the incomplete-snapshot alert until they return or the
         * review is due. An entry that cannot be read covers nothing (see
         * {@link com.parkio.parking.application.KnownFeedAbsences}).
         */
        private List<String> knownAbsences = List.of();
        private String userAgent = "ParkioParkingService/1.0 (+https://parkio.dev)";
        /** Explicit SLA mode; never inferred from schedulerEnabled alone. */
        private MunicipalSourceOperatingMode operatingMode = MunicipalSourceOperatingMode.SCHEDULED;

        @Override
        public String sourceName() { return "IZUM"; }
        public List<String> getKnownAbsences() { return knownAbsences; }
        public void setKnownAbsences(List<String> knownAbsences) {
            this.knownAbsences = knownAbsences == null ? List.of() : List.copyOf(knownAbsences);
        }
        public boolean isEnabled() { return enabled; }
        public void setEnabled(boolean enabled) { this.enabled = enabled; }
        public MunicipalSourceOperatingMode getOperatingMode() { return operatingMode; }
        public void setOperatingMode(MunicipalSourceOperatingMode operatingMode) {
            this.operatingMode = operatingMode == null
                    ? MunicipalSourceOperatingMode.SCHEDULED
                    : operatingMode;
        }
        public String getBaseUrl() { return baseUrl; }
        public void setBaseUrl(String baseUrl) { this.baseUrl = baseUrl; }
        public String getPath() { return path; }
        public void setPath(String path) { this.path = path; }
        public Duration getConnectTimeout() { return connectTimeout; }
        public void setConnectTimeout(Duration connectTimeout) { this.connectTimeout = connectTimeout; }
        public Duration getReadTimeout() { return readTimeout; }
        public void setReadTimeout(Duration readTimeout) { this.readTimeout = readTimeout; }
        public int getMaxRetries() { return maxRetries; }
        public void setMaxRetries(int maxRetries) { this.maxRetries = Math.max(0, maxRetries); }
        public DataSize getMaxResponseSize() { return maxResponseSize; }
        public void setMaxResponseSize(DataSize maxResponseSize) { this.maxResponseSize = maxResponseSize; }
        public Duration getMaxResponseTime() { return maxResponseTime; }
        public void setMaxResponseTime(Duration maxResponseTime) { this.maxResponseTime = maxResponseTime; }
        public boolean isSchedulerEnabled() { return schedulerEnabled; }
        public void setSchedulerEnabled(boolean schedulerEnabled) { this.schedulerEnabled = schedulerEnabled; }
        public long getFixedDelayMs() { return fixedDelayMs; }
        public void setFixedDelayMs(long fixedDelayMs) { this.fixedDelayMs = fixedDelayMs; }
        public Long getStaleAfterSeconds() { return staleAfterSeconds; }
        public void setStaleAfterSeconds(Long staleAfterSeconds) { this.staleAfterSeconds = staleAfterSeconds; }
        public Long getAgingAfterSeconds() { return agingAfterSeconds; }
        public void setAgingAfterSeconds(Long agingAfterSeconds) { this.agingAfterSeconds = agingAfterSeconds; }
        public Duration getUnchangedFeedAlertAfter() { return unchangedFeedAlertAfter; }
        public void setUnchangedFeedAlertAfter(Duration unchangedFeedAlertAfter) {
            this.unchangedFeedAlertAfter = requireUnchangedFeedAlertAfter(
                    "parkio.municipal.izum.unchanged-feed-alert-after", unchangedFeedAlertAfter);
        }
        public String getUserAgent() { return userAgent; }
        public void setUserAgent(String userAgent) { this.userAgent = userAgent; }
    }

    /**
     * İstanbul / İSPARK live inventory + occupancy feed (PROVIDER-ISTANBUL-01).
     * Defaults off; independently controllable from İZUM.
     */
    public static class Ispark implements HttpFeed {
        private boolean enabled;
        private String baseUrl = "https://api.ibb.gov.tr";
        private String path = "/ispark/Park";
        /**
         * Optional HTTP CONNECT proxy for this source only (#523). Empty means a direct connection.
         * There are no proxy credentials: the proxy admits the production host by its address.
         */
        private String proxyHost = "";
        private int proxyPort = 3128;
        private Duration connectTimeout = Duration.ofSeconds(2);
        private Duration readTimeout = Duration.ofSeconds(10);
        private int maxRetries = 1;
        /** Response body bound (CL-F23); exceeding it fails the fetch without a retry. */
        private DataSize maxResponseSize = DataSize.ofMegabytes(16);
        /** Whole-response time bound from request start (CL-F23); a slow drip is cut off here. */
        private Duration maxResponseTime = Duration.ofSeconds(30);
        private boolean schedulerEnabled;
        private long fixedDelayMs = 120000;
        private Long staleAfterSeconds;
        private Long agingAfterSeconds;
        /**
         * Operator alert threshold for a feed that repeats its previous run unchanged (CL-F22, owner
         * option C). Zero disables the alert; a negative value is refused at startup. It never changes
         * public freshness or counts.
         */
        private Duration unchangedFeedAlertAfter = Duration.ofHours(4);
        private String userAgent = "ParkioParkingService/1.0 (+https://parkio.dev)";
        private MunicipalSourceOperatingMode operatingMode = MunicipalSourceOperatingMode.SCHEDULED;

        @Override
        public String sourceName() { return "ISPARK"; }
        public boolean isEnabled() { return enabled; }
        public void setEnabled(boolean enabled) { this.enabled = enabled; }
        public MunicipalSourceOperatingMode getOperatingMode() { return operatingMode; }
        public void setOperatingMode(MunicipalSourceOperatingMode operatingMode) {
            this.operatingMode = operatingMode == null
                    ? MunicipalSourceOperatingMode.SCHEDULED
                    : operatingMode;
        }
        public String getBaseUrl() { return baseUrl; }
        public void setBaseUrl(String baseUrl) { this.baseUrl = baseUrl; }
        public String getPath() { return path; }
        public void setPath(String path) { this.path = path; }
        public String getProxyHost() { return proxyHost; }
        public void setProxyHost(String proxyHost) { this.proxyHost = proxyHost == null ? "" : proxyHost.strip(); }
        public int getProxyPort() { return proxyPort; }
        public void setProxyPort(int proxyPort) { this.proxyPort = proxyPort; }
        public Duration getConnectTimeout() { return connectTimeout; }
        public void setConnectTimeout(Duration connectTimeout) { this.connectTimeout = connectTimeout; }
        public Duration getReadTimeout() { return readTimeout; }
        public void setReadTimeout(Duration readTimeout) { this.readTimeout = readTimeout; }
        public int getMaxRetries() { return maxRetries; }
        public void setMaxRetries(int maxRetries) { this.maxRetries = Math.max(0, maxRetries); }
        public DataSize getMaxResponseSize() { return maxResponseSize; }
        public void setMaxResponseSize(DataSize maxResponseSize) { this.maxResponseSize = maxResponseSize; }
        public Duration getMaxResponseTime() { return maxResponseTime; }
        public void setMaxResponseTime(Duration maxResponseTime) { this.maxResponseTime = maxResponseTime; }
        public boolean isSchedulerEnabled() { return schedulerEnabled; }
        public void setSchedulerEnabled(boolean schedulerEnabled) { this.schedulerEnabled = schedulerEnabled; }
        public long getFixedDelayMs() { return fixedDelayMs; }
        public void setFixedDelayMs(long fixedDelayMs) { this.fixedDelayMs = fixedDelayMs; }
        public Long getStaleAfterSeconds() { return staleAfterSeconds; }
        public void setStaleAfterSeconds(Long staleAfterSeconds) { this.staleAfterSeconds = staleAfterSeconds; }
        public Long getAgingAfterSeconds() { return agingAfterSeconds; }
        public void setAgingAfterSeconds(Long agingAfterSeconds) { this.agingAfterSeconds = agingAfterSeconds; }
        public Duration getUnchangedFeedAlertAfter() { return unchangedFeedAlertAfter; }
        public void setUnchangedFeedAlertAfter(Duration unchangedFeedAlertAfter) {
            this.unchangedFeedAlertAfter = requireUnchangedFeedAlertAfter(
                    "parkio.municipal.ispark.unchanged-feed-alert-after", unchangedFeedAlertAfter);
        }
        public String getUserAgent() { return userAgent; }
        public void setUserAgent(String userAgent) { this.userAgent = userAgent; }
    }

    /**
     * Ankara / ANPARK facility inventory feed (PROVIDER-ANKARA-01).
     * Inventory only — no live occupancy. Defaults off; LEGAL REVIEW REQUIRED for production.
     */
    public static class Anpark implements HttpFeed {
        private boolean enabled;
        private String baseUrl = "https://www.anpark.com.tr";
        private String path = "/wp-json/anpark/v1/parks";
        private Duration connectTimeout = Duration.ofSeconds(2);
        private Duration readTimeout = Duration.ofSeconds(10);
        private int maxRetries = 1;
        /** Response body bound (CL-F23); exceeding it fails the fetch without a retry. */
        private DataSize maxResponseSize = DataSize.ofMegabytes(16);
        /** Whole-response time bound from request start (CL-F23); a slow drip is cut off here. */
        private Duration maxResponseTime = Duration.ofSeconds(30);
        private boolean schedulerEnabled;
        /** 6 hours — inventory-only; no live occupancy cadence. */
        private long fixedDelayMs = 21_600_000L;
        private Long staleAfterSeconds;
        private Long agingAfterSeconds;
        private String userAgent = "ParkioParkingService/1.0 (+https://parkio.dev)";
        private MunicipalSourceOperatingMode operatingMode = MunicipalSourceOperatingMode.SCHEDULED;

        @Override
        public String sourceName() { return "ANPARK"; }
        public boolean isEnabled() { return enabled; }
        public void setEnabled(boolean enabled) { this.enabled = enabled; }
        public MunicipalSourceOperatingMode getOperatingMode() { return operatingMode; }
        public void setOperatingMode(MunicipalSourceOperatingMode operatingMode) {
            this.operatingMode = operatingMode == null
                    ? MunicipalSourceOperatingMode.SCHEDULED
                    : operatingMode;
        }
        public String getBaseUrl() { return baseUrl; }
        public void setBaseUrl(String baseUrl) { this.baseUrl = baseUrl; }
        public String getPath() { return path; }
        public void setPath(String path) { this.path = path; }
        public Duration getConnectTimeout() { return connectTimeout; }
        public void setConnectTimeout(Duration connectTimeout) { this.connectTimeout = connectTimeout; }
        public Duration getReadTimeout() { return readTimeout; }
        public void setReadTimeout(Duration readTimeout) { this.readTimeout = readTimeout; }
        public int getMaxRetries() { return maxRetries; }
        public void setMaxRetries(int maxRetries) { this.maxRetries = Math.max(0, maxRetries); }
        public DataSize getMaxResponseSize() { return maxResponseSize; }
        public void setMaxResponseSize(DataSize maxResponseSize) { this.maxResponseSize = maxResponseSize; }
        public Duration getMaxResponseTime() { return maxResponseTime; }
        public void setMaxResponseTime(Duration maxResponseTime) { this.maxResponseTime = maxResponseTime; }
        public boolean isSchedulerEnabled() { return schedulerEnabled; }
        public void setSchedulerEnabled(boolean schedulerEnabled) { this.schedulerEnabled = schedulerEnabled; }
        public long getFixedDelayMs() { return fixedDelayMs; }
        public void setFixedDelayMs(long fixedDelayMs) { this.fixedDelayMs = fixedDelayMs; }
        public Long getStaleAfterSeconds() { return staleAfterSeconds; }
        public void setStaleAfterSeconds(Long staleAfterSeconds) { this.staleAfterSeconds = staleAfterSeconds; }
        public Long getAgingAfterSeconds() { return agingAfterSeconds; }
        public void setAgingAfterSeconds(Long agingAfterSeconds) { this.agingAfterSeconds = agingAfterSeconds; }
        public String getUserAgent() { return userAgent; }
        public void setUserAgent(String userAgent) { this.userAgent = userAgent; }
    }

    /**
     * Konya / Otopark Bilgileri CKAN inventory feed (PROVIDER-KONYA-01).
     * Inventory only — no live occupancy. Defaults off.
     */
    public static class Konya implements HttpFeed {
        private boolean enabled;
        private String baseUrl = "https://acikveri.konya.bel.tr";
        private String path = "/api/3/action/datastore_search";
        private String resourceId = "707d3cb9-1264-49dc-98a0-b9863766ab39";
        private int pageSize = 100;
        private int maxPages = 10;
        private int maxRecords = 500;
        private Duration connectTimeout = Duration.ofSeconds(5);
        /**
         * Also the wait for the first byte. Connect plus read timeout (25s) must end inside
         * {@code maxResponseTime}; startup refuses values that do not (#637, see
         * {@link MunicipalSourceProperties#validate}).
         */
        private Duration readTimeout = Duration.ofSeconds(20);
        private int maxRetries = 1;
        /** Response body bound (CL-F23); exceeding it fails the fetch without a retry. */
        private DataSize maxResponseSize = DataSize.ofMegabytes(16);
        /** Whole-response time bound from request start (CL-F23); a slow drip is cut off here. */
        private Duration maxResponseTime = Duration.ofSeconds(30);
        private boolean schedulerEnabled;
        /** 24h — static/stale inventory; no live occupancy polling cadence. */
        private long fixedDelayMs = 86_400_000L;
        private Long staleAfterSeconds;
        private Long agingAfterSeconds;
        private String userAgent = "ParkioParkingService/1.0 (+https://parkio.dev)";
        private MunicipalSourceOperatingMode operatingMode = MunicipalSourceOperatingMode.SCHEDULED;

        @Override
        public String sourceName() { return "KONYA"; }
        public boolean isEnabled() { return enabled; }
        public void setEnabled(boolean enabled) { this.enabled = enabled; }
        public MunicipalSourceOperatingMode getOperatingMode() { return operatingMode; }
        public void setOperatingMode(MunicipalSourceOperatingMode operatingMode) {
            this.operatingMode = operatingMode == null
                    ? MunicipalSourceOperatingMode.SCHEDULED
                    : operatingMode;
        }
        public String getBaseUrl() { return baseUrl; }
        public void setBaseUrl(String baseUrl) { this.baseUrl = baseUrl; }
        public String getPath() { return path; }
        public void setPath(String path) { this.path = path; }
        public String getResourceId() { return resourceId; }
        public void setResourceId(String resourceId) { this.resourceId = resourceId; }
        public int getPageSize() { return Math.max(1, pageSize); }
        public void setPageSize(int pageSize) { this.pageSize = pageSize; }
        public int getMaxPages() { return Math.max(1, maxPages); }
        public void setMaxPages(int maxPages) { this.maxPages = maxPages; }
        public int getMaxRecords() { return Math.max(1, maxRecords); }
        public void setMaxRecords(int maxRecords) { this.maxRecords = maxRecords; }
        public Duration getConnectTimeout() { return connectTimeout; }
        public void setConnectTimeout(Duration connectTimeout) { this.connectTimeout = connectTimeout; }
        public Duration getReadTimeout() { return readTimeout; }
        public void setReadTimeout(Duration readTimeout) { this.readTimeout = readTimeout; }
        public int getMaxRetries() { return maxRetries; }
        public void setMaxRetries(int maxRetries) { this.maxRetries = Math.max(0, maxRetries); }
        public DataSize getMaxResponseSize() { return maxResponseSize; }
        public void setMaxResponseSize(DataSize maxResponseSize) { this.maxResponseSize = maxResponseSize; }
        public Duration getMaxResponseTime() { return maxResponseTime; }
        public void setMaxResponseTime(Duration maxResponseTime) { this.maxResponseTime = maxResponseTime; }
        public boolean isSchedulerEnabled() { return schedulerEnabled; }
        public void setSchedulerEnabled(boolean schedulerEnabled) { this.schedulerEnabled = schedulerEnabled; }
        public long getFixedDelayMs() { return fixedDelayMs; }
        public void setFixedDelayMs(long fixedDelayMs) { this.fixedDelayMs = fixedDelayMs; }
        public Long getStaleAfterSeconds() { return staleAfterSeconds; }
        public void setStaleAfterSeconds(Long staleAfterSeconds) { this.staleAfterSeconds = staleAfterSeconds; }
        public Long getAgingAfterSeconds() { return agingAfterSeconds; }
        public void setAgingAfterSeconds(Long agingAfterSeconds) { this.agingAfterSeconds = agingAfterSeconds; }
        public String getUserAgent() { return userAgent; }
        public void setUserAgent(String userAgent) { this.userAgent = userAgent; }
    }

    /**
     * Kayseri / Otoparklar GeoJSON inventory feed (PROVIDER-KAYSERI-01).
     * Inventory only — no live occupancy. Defaults off.
     */
    public static class Kayseri implements HttpFeed {
        private boolean enabled;
        private String baseUrl = "https://acikveri.kayseri.bel.tr";
        private String path = "/uploads/data/2024/10/7/otoparklar-456371.geojson";
        private int maxRecords = 100;
        private Duration connectTimeout = Duration.ofSeconds(5);
        /**
         * Also the wait for the first byte. Connect plus read timeout (25s) must end inside
         * {@code maxResponseTime}; startup refuses values that do not (#637, see
         * {@link MunicipalSourceProperties#validate}).
         */
        private Duration readTimeout = Duration.ofSeconds(20);
        private int maxRetries = 1;
        /** Response body bound (CL-F23); exceeding it fails the fetch without a retry. */
        private DataSize maxResponseSize = DataSize.ofMegabytes(16);
        /** Whole-response time bound from request start (CL-F23); a slow drip is cut off here. */
        private Duration maxResponseTime = Duration.ofSeconds(30);
        private boolean schedulerEnabled;
        /** 24h — static inventory; no live occupancy polling cadence. */
        private long fixedDelayMs = 86_400_000L;
        private Long staleAfterSeconds;
        private Long agingAfterSeconds;
        private String userAgent = "ParkioParkingService/1.0 (+https://parkio.dev)";
        private MunicipalSourceOperatingMode operatingMode = MunicipalSourceOperatingMode.SCHEDULED;

        @Override
        public String sourceName() { return "KAYSERI"; }
        public boolean isEnabled() { return enabled; }
        public void setEnabled(boolean enabled) { this.enabled = enabled; }
        public MunicipalSourceOperatingMode getOperatingMode() { return operatingMode; }
        public void setOperatingMode(MunicipalSourceOperatingMode operatingMode) {
            this.operatingMode = operatingMode == null
                    ? MunicipalSourceOperatingMode.SCHEDULED
                    : operatingMode;
        }
        public String getBaseUrl() { return baseUrl; }
        public void setBaseUrl(String baseUrl) { this.baseUrl = baseUrl; }
        public String getPath() { return path; }
        public void setPath(String path) { this.path = path; }
        public int getMaxRecords() { return Math.max(1, maxRecords); }
        public void setMaxRecords(int maxRecords) { this.maxRecords = maxRecords; }
        public Duration getConnectTimeout() { return connectTimeout; }
        public void setConnectTimeout(Duration connectTimeout) { this.connectTimeout = connectTimeout; }
        public Duration getReadTimeout() { return readTimeout; }
        public void setReadTimeout(Duration readTimeout) { this.readTimeout = readTimeout; }
        public int getMaxRetries() { return maxRetries; }
        public void setMaxRetries(int maxRetries) { this.maxRetries = Math.max(0, maxRetries); }
        public DataSize getMaxResponseSize() { return maxResponseSize; }
        public void setMaxResponseSize(DataSize maxResponseSize) { this.maxResponseSize = maxResponseSize; }
        public Duration getMaxResponseTime() { return maxResponseTime; }
        public void setMaxResponseTime(Duration maxResponseTime) { this.maxResponseTime = maxResponseTime; }
        public boolean isSchedulerEnabled() { return schedulerEnabled; }
        public void setSchedulerEnabled(boolean schedulerEnabled) { this.schedulerEnabled = schedulerEnabled; }
        public long getFixedDelayMs() { return fixedDelayMs; }
        public void setFixedDelayMs(long fixedDelayMs) { this.fixedDelayMs = fixedDelayMs; }
        public Long getStaleAfterSeconds() { return staleAfterSeconds; }
        public void setStaleAfterSeconds(Long staleAfterSeconds) { this.staleAfterSeconds = staleAfterSeconds; }
        public Long getAgingAfterSeconds() { return agingAfterSeconds; }
        public void setAgingAfterSeconds(Long agingAfterSeconds) { this.agingAfterSeconds = agingAfterSeconds; }
        public String getUserAgent() { return userAgent; }
        public void setUserAgent(String userAgent) { this.userAgent = userAgent; }
    }

    public static class Osm {
        private boolean importEnabled;
        private boolean schedulerEnabled;
        private boolean conflationEnabled;
        private boolean autoMatchEnabled;
        private boolean publishRestricted;
        private boolean publicationEnabled;
        private String localInputPath = "";
        private String allowedInputDir = "";
        private long maxInputBytes = 52_428_800L; // 50 MiB interchange cap
        private String clipVersion = "izmir-admin-izbb-2024-10-18-v1";
        /**
         * DATA-WP-13 display-label policy. {@code osm-label-v1} (default) or {@code legacy}
         * technical fallback. Independent of import/publication/linking flags.
         */
        private String labelPolicy = "osm-label-v1";
        /** Operator boundary directory (Windows or hosted-beta Linux). Empty = envelope fallback. */
        private String boundaryDir = "";
        private String boundaryGeojsonFilename = "izmir-admin-boundary.geojson";
        private String boundaryPolyFilename = "izmir-admin-boundary.poly";
        /** Expected SHA-256 of derived admin GeoJSON; empty skips checksum enforcement. */
        private String boundaryGeojsonSha256 = "";
        /** Expected SHA-256 of official source ilceler GeoJSON; empty skips. */
        private String boundarySourceSha256 =
                "6f4f43e4ce8139ddca4606582d903f047cb7c73810f8b876541a1ec3994ffd89";
        /** Explicit SLA mode; never inferred from schedulerEnabled alone. */
        private MunicipalSourceOperatingMode operatingMode =
                MunicipalSourceOperatingMode.OPERATOR_IMPORTED;

        public boolean isImportEnabled() { return importEnabled; }
        public MunicipalSourceOperatingMode getOperatingMode() { return operatingMode; }
        public void setOperatingMode(MunicipalSourceOperatingMode operatingMode) {
            this.operatingMode = operatingMode == null
                    ? MunicipalSourceOperatingMode.OPERATOR_IMPORTED
                    : operatingMode;
        }
        public void setImportEnabled(boolean importEnabled) { this.importEnabled = importEnabled; }
        public boolean isSchedulerEnabled() { return schedulerEnabled; }
        public void setSchedulerEnabled(boolean schedulerEnabled) { this.schedulerEnabled = schedulerEnabled; }
        public boolean isConflationEnabled() { return conflationEnabled; }
        public void setConflationEnabled(boolean conflationEnabled) { this.conflationEnabled = conflationEnabled; }
        public boolean isAutoMatchEnabled() { return autoMatchEnabled; }
        public void setAutoMatchEnabled(boolean autoMatchEnabled) { this.autoMatchEnabled = autoMatchEnabled; }
        public boolean isPublishRestricted() { return publishRestricted; }
        public void setPublishRestricted(boolean publishRestricted) { this.publishRestricted = publishRestricted; }
        public boolean isPublicationEnabled() { return publicationEnabled; }
        public void setPublicationEnabled(boolean publicationEnabled) { this.publicationEnabled = publicationEnabled; }
        public String getLocalInputPath() { return localInputPath; }
        public void setLocalInputPath(String localInputPath) { this.localInputPath = localInputPath; }
        public String getAllowedInputDir() { return allowedInputDir; }
        public void setAllowedInputDir(String allowedInputDir) { this.allowedInputDir = allowedInputDir; }
        public long getMaxInputBytes() { return maxInputBytes; }
        public void setMaxInputBytes(long maxInputBytes) { this.maxInputBytes = maxInputBytes; }
        public String getClipVersion() { return clipVersion; }
        public void setClipVersion(String clipVersion) { this.clipVersion = clipVersion; }
        public String getLabelPolicy() { return labelPolicy; }
        public void setLabelPolicy(String labelPolicy) { this.labelPolicy = labelPolicy; }
        public String getBoundaryDir() { return boundaryDir; }
        public void setBoundaryDir(String boundaryDir) { this.boundaryDir = boundaryDir; }
        public String getBoundaryGeojsonFilename() { return boundaryGeojsonFilename; }
        public void setBoundaryGeojsonFilename(String boundaryGeojsonFilename) {
            this.boundaryGeojsonFilename = boundaryGeojsonFilename;
        }
        public String getBoundaryPolyFilename() { return boundaryPolyFilename; }
        public void setBoundaryPolyFilename(String boundaryPolyFilename) {
            this.boundaryPolyFilename = boundaryPolyFilename;
        }
        public String getBoundaryGeojsonSha256() { return boundaryGeojsonSha256; }
        public void setBoundaryGeojsonSha256(String boundaryGeojsonSha256) {
            this.boundaryGeojsonSha256 = boundaryGeojsonSha256;
        }
        public String getBoundarySourceSha256() { return boundarySourceSha256; }
        public void setBoundarySourceSha256(String boundarySourceSha256) {
            this.boundarySourceSha256 = boundarySourceSha256;
        }
    }
}