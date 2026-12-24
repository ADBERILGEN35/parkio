package com.parkio.gateway.application.waitlist;

import jakarta.validation.Valid;
import jakarta.validation.constraints.Email;
import jakarta.validation.constraints.Min;
import jakarta.validation.constraints.NotBlank;
import jakarta.validation.constraints.NotNull;
import java.time.Duration;
import org.springframework.boot.context.properties.ConfigurationProperties;
import org.springframework.validation.annotation.Validated;

@Validated
@ConfigurationProperties(prefix = "parkio.waitlist")
public class WaitlistProperties {

    /**
     * When false (default), new waitlist registrations and confirmation-email
     * resends are rejected before database mutation or provider dispatch.
     * Confirmation of already-issued tokens and withdrawal remain available.
     * Bound at process start — changing the env var requires a gateway restart.
     */
    private boolean admissionsEnabled = false;

    /**
     * When true, new subscription requests must include a valid {@code fullName}.
     * Default false so the pre-name marketing form on Hostinger remains compatible
     * until the Hostinger upload and this flag flip are coordinated.
     */
    private boolean fullNameRequired = false;

    /**
     * CL-F18. When true (default), a submission must carry {@code consent=true} and a registered
     * {@code consentTextVersion}, otherwise it is refused with a waitlist error code. False is a
     * compatibility mode for the window in which a gateway that records consent versions runs in
     * front of a marketing site that does not send them yet: such submissions are accepted and
     * recorded as {@code unversioned-client}. An explicit {@code consent=false} is refused in both
     * modes.
     */
    private boolean consentRequired = true;

    @NotBlank
    private String hashSecret;

    /**
     * Optional previous HMAC secret kept only for lookups during a rotation.
     * When set, {@link WaitlistHasher#hashCandidates(String)} also accepts digests
     * produced with this value. New writes always use {@link #hashSecret}. Empty
     * means dual-accept is off.
     */
    private String hashSecretPrevious = "";

    /**
     * Dedicated HMAC secret for confirm/unsubscribe token digests (CL-N08 / R-06). When blank,
     * token digests use {@link #hashSecret}. Blank is incompatible with
     * {@link #hashSecretPrevious}: {@link WaitlistKeyRetirementGuard} refuses that configuration
     * so email-key retirement cannot strand outstanding confirm/unsubscribe links.
     */
    private String hashTokenSecret = "";

    /** Optional previous token HMAC secret for dual-accept during token-secret rotation. */
    private String hashTokenSecretPrevious = "";

    @NotBlank
    private String confirmBaseUrl = "https://parkio.dev/waitlist/confirm/";

    @NotBlank
    private String withdrawBaseUrl = "https://parkio.dev/waitlist/unsubscribe/";

    @NotNull
    private Duration tokenTtl = Duration.ofHours(48);

    @Min(1)
    private int maxResends = 5;

    @NotNull
    private Duration resendCooldown = Duration.ofMinutes(5);

    /**
     * How far ahead of gateway UTC a client-asserted consentTimestamp may be.
     * Covers typical browser/NTP skew and request latency without accepting
     * arbitrary future dates.
     */
    @NotNull
    private Duration consentMaxFutureSkew = Duration.ofMinutes(2);

    /**
     * How far in the past a client-asserted consentTimestamp may be relative to
     * gateway UTC. Beyond this, treat as invalid (stale form / replay).
     */
    @NotNull
    private Duration consentMaxPastAge = Duration.ofDays(7);

    /** Sign-ups and resends per client address, which an office, a campus or a mobile carrier shares. */
    @Valid
    @NotNull
    private RateLimit ipRateLimit = RateLimit.of(60, Duration.ofHours(1));

    @Valid
    @NotNull
    private RateLimit emailRateLimit = new RateLimit();

    /**
     * Confirm and unsubscribe attempts per client address, apart from submissions: generous,
     * because many people can share one address (a carrier, an office) and unsubscribing is
     * their right; it only keeps one client from spending the database.
     */
    @Valid
    @NotNull
    private RateLimit tokenRateLimit = RateLimit.of(120, Duration.ofHours(1));

    @Valid
    @NotNull
    private Mail mail = new Mail();

    @Valid
    @NotNull
    private Email email = new Email();

    @Valid
    @NotNull
    private Export export = new Export();

    public boolean isAdmissionsEnabled() {
        return admissionsEnabled;
    }

    public void setAdmissionsEnabled(boolean admissionsEnabled) {
        this.admissionsEnabled = admissionsEnabled;
    }

    public boolean isFullNameRequired() {
        return fullNameRequired;
    }

    public void setFullNameRequired(boolean fullNameRequired) {
        this.fullNameRequired = fullNameRequired;
    }

    public boolean isConsentRequired() {
        return consentRequired;
    }

    public void setConsentRequired(boolean consentRequired) {
        this.consentRequired = consentRequired;
    }

    public String getHashSecret() {
        return hashSecret;
    }

    public void setHashSecret(String hashSecret) {
        this.hashSecret = hashSecret;
    }

    public String getHashSecretPrevious() {
        return hashSecretPrevious;
    }

    public void setHashSecretPrevious(String hashSecretPrevious) {
        this.hashSecretPrevious = hashSecretPrevious;
    }

    public String getHashTokenSecret() {
        return hashTokenSecret;
    }

    public void setHashTokenSecret(String hashTokenSecret) {
        this.hashTokenSecret = hashTokenSecret;
    }

    public String getHashTokenSecretPrevious() {
        return hashTokenSecretPrevious;
    }

    public void setHashTokenSecretPrevious(String hashTokenSecretPrevious) {
        this.hashTokenSecretPrevious = hashTokenSecretPrevious;
    }

    public String getConfirmBaseUrl() {
        return confirmBaseUrl;
    }

    public void setConfirmBaseUrl(String confirmBaseUrl) {
        this.confirmBaseUrl = confirmBaseUrl;
    }

    public String getWithdrawBaseUrl() {
        return withdrawBaseUrl;
    }

    public void setWithdrawBaseUrl(String withdrawBaseUrl) {
        this.withdrawBaseUrl = withdrawBaseUrl;
    }

    public Duration getTokenTtl() {
        return tokenTtl;
    }

    public void setTokenTtl(Duration tokenTtl) {
        this.tokenTtl = tokenTtl;
    }

    public int getMaxResends() {
        return maxResends;
    }

    public void setMaxResends(int maxResends) {
        this.maxResends = maxResends;
    }

    public Duration getResendCooldown() {
        return resendCooldown;
    }

    public void setResendCooldown(Duration resendCooldown) {
        this.resendCooldown = resendCooldown;
    }

    public Duration getConsentMaxFutureSkew() {
        return consentMaxFutureSkew;
    }

    public void setConsentMaxFutureSkew(Duration consentMaxFutureSkew) {
        this.consentMaxFutureSkew = consentMaxFutureSkew;
    }

    public Duration getConsentMaxPastAge() {
        return consentMaxPastAge;
    }

    public void setConsentMaxPastAge(Duration consentMaxPastAge) {
        this.consentMaxPastAge = consentMaxPastAge;
    }

    public RateLimit getIpRateLimit() {
        return ipRateLimit;
    }

    public void setIpRateLimit(RateLimit ipRateLimit) {
        this.ipRateLimit = ipRateLimit;
    }

    public RateLimit getTokenRateLimit() {
        return tokenRateLimit;
    }

    public void setTokenRateLimit(RateLimit tokenRateLimit) {
        this.tokenRateLimit = tokenRateLimit;
    }

    public RateLimit getEmailRateLimit() {
        return emailRateLimit;
    }

    public void setEmailRateLimit(RateLimit emailRateLimit) {
        this.emailRateLimit = emailRateLimit;
    }

    public Mail getMail() {
        return mail;
    }

    public void setMail(Mail mail) {
        this.mail = mail;
    }

    public Email getEmail() {
        return email;
    }

    public void setEmail(Email email) {
        this.email = email;
    }

    public Export getExport() {
        return export;
    }

    public void setExport(Export export) {
        this.export = export;
    }

    /** The waitlist's mails to all addresses together. */
    public static class Mail {

        /**
         * Mails a day (UTC, like the provider's daily quota): confirmations and withdrawal notices. A sign-up above
         * it is stored and gets its mail on a later day. 0 means no limit.
         */
        @Min(0)
        private int dailyLimit = 40;

        public int getDailyLimit() {
            return dailyLimit;
        }

        public void setDailyLimit(int dailyLimit) {
            this.dailyLimit = dailyLimit;
        }
    }

    /** The confirmed CSV export (CL-F34). */
    public static class Export {

        /** At most this many rows per export; a larger match is reported as truncated. */
        @Min(1)
        private int maxRows = 50_000;

        public int getMaxRows() {
            return maxRows;
        }

        public void setMaxRows(int maxRows) {
            this.maxRows = maxRows;
        }
    }

    public static class RateLimit {

        @Min(1)
        private int maxAttempts = 10;

        @NotNull
        private Duration window = Duration.ofHours(1);

        static RateLimit of(int maxAttempts, Duration window) {
            RateLimit limit = new RateLimit();
            limit.setMaxAttempts(maxAttempts);
            limit.setWindow(window);
            return limit;
        }

        public int getMaxAttempts() {
            return maxAttempts;
        }

        public void setMaxAttempts(int maxAttempts) {
            this.maxAttempts = maxAttempts;
        }

        public Duration getWindow() {
            return window;
        }

        public void setWindow(Duration window) {
            this.window = window;
        }
    }

    public static class Email {

        /** logging (default for local/test) or resend */
        @NotBlank
        private String provider = "logging";

        /**
         * When false, provider=logging refuses to start. Production must set
         * PARKIO_WAITLIST_ALLOW_LOGGING_PROVIDER=false and use provider=resend.
         */
        private boolean allowLoggingProvider = true;

        private String from = "";

        private String replyTo = "";

        private String resendApiKey = "";

        /** Override only for isolated mocks; production keeps the Resend API host. */
        private String resendBaseUrl = "https://api.resend.com";

        public String getProvider() {
            return provider;
        }

        public void setProvider(String provider) {
            this.provider = provider;
        }

        public boolean isAllowLoggingProvider() {
            return allowLoggingProvider;
        }

        public void setAllowLoggingProvider(boolean allowLoggingProvider) {
            this.allowLoggingProvider = allowLoggingProvider;
        }

        public String getFrom() {
            return from;
        }

        public void setFrom(String from) {
            this.from = from;
        }

        public String getReplyTo() {
            return replyTo;
        }

        public void setReplyTo(String replyTo) {
            this.replyTo = replyTo;
        }

        public String getResendApiKey() {
            return resendApiKey;
        }

        public void setResendApiKey(String resendApiKey) {
            this.resendApiKey = resendApiKey;
        }

        public String getResendBaseUrl() {
            return resendBaseUrl;
        }

        public void setResendBaseUrl(String resendBaseUrl) {
            this.resendBaseUrl = resendBaseUrl;
        }
    }
}
