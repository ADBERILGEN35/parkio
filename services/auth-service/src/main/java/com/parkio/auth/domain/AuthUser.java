package com.parkio.auth.domain;

import com.parkio.auth.domain.exception.AuthErrorCode;
import com.parkio.auth.domain.exception.AuthException;
import java.time.Instant;
import java.util.Collections;
import java.util.LinkedHashSet;
import java.util.Objects;
import java.util.Set;
import java.util.UUID;

/**
 * Aggregate root for an authentication account. Holds the credentials
 * (as a hash), status and roles. Pure domain — no framework dependencies.
 *
 * <p>Email is the sole login identifier; auth-service holds no profile data
 * (ai-context/03).
 */
public final class AuthUser {

    /**
     * D-D3 amendment (b): the stored hash of an account that has no usable password. It is not a BCrypt hash, so
     * no password matches it, in this image or an older one (which answers "wrong password" for it), and it fits
     * the existing column, so no migration is needed. Only a password reset gives the account a password again.
     */
    public static final String UNUSABLE_PASSWORD_HASH = "!no-password";

    private final UUID id;
    private String email;
    private String passwordHash;
    private AuthUserStatus status;
    private Instant statusChangedAt;
    private boolean emailVerified;
    private Instant emailVerifiedAt;
    private String emailVerificationTokenHash;
    private Instant emailVerificationExpiresAt;
    private Instant emailVerificationSentAt;
    private EmailLocale preferredLocale;
    private long sessionEpoch;
    /** The invite this account registered with (D-D4); null in open registration and for older accounts. */
    private UUID registrationInviteId;
    /**
     * The decision (moderation case id) behind the current suspension (D-A5); null when the account is not
     * suspended or the decision is not known (suspended before it was recorded).
     */
    private UUID suspensionCaseId;
    private final Set<Role> roles;
    private final Instant createdAt;
    private final Long version;

    public AuthUser(UUID id,
                    String email,
                    String passwordHash,
                    AuthUserStatus status,
                    Instant statusChangedAt,
                    boolean emailVerified,
                    Instant emailVerifiedAt,
                    String emailVerificationTokenHash,
                    Instant emailVerificationExpiresAt,
                    Instant emailVerificationSentAt,
                    EmailLocale preferredLocale,
                    long sessionEpoch,
                    Set<Role> roles,
                    Instant createdAt,
                    Long version) {
        this.id = Objects.requireNonNull(id, "id");
        this.email = Objects.requireNonNull(email, "email");
        this.passwordHash = Objects.requireNonNull(passwordHash, "passwordHash");
        this.status = Objects.requireNonNull(status, "status");
        this.statusChangedAt = statusChangedAt;
        this.emailVerified = emailVerified;
        this.emailVerifiedAt = emailVerifiedAt;
        this.emailVerificationTokenHash = emailVerificationTokenHash;
        this.emailVerificationExpiresAt = emailVerificationExpiresAt;
        this.emailVerificationSentAt = emailVerificationSentAt;
        this.preferredLocale = preferredLocale == null ? EmailLocale.TR : preferredLocale;
        this.sessionEpoch = sessionEpoch;
        this.roles = new LinkedHashSet<>(Objects.requireNonNull(roles, "roles"));
        this.createdAt = Objects.requireNonNull(createdAt, "createdAt");
        this.version = version;
    }

    public AuthUser(UUID id,
                    String email,
                    String passwordHash,
                    AuthUserStatus status,
                    Instant statusChangedAt,
                    Set<Role> roles,
                    Instant createdAt,
                    Long version) {
        this(
                id,
                email,
                passwordHash,
                status,
                statusChangedAt,
                status != AuthUserStatus.PENDING_VERIFICATION,
                status != AuthUserStatus.PENDING_VERIFICATION ? createdAt : null,
                null,
                null,
                null,
                EmailLocale.TR,
                0L,
                roles,
                createdAt,
                version);
    }

    /**
     * Registers a new account pending email verification. Email is normalised to
     * lowercase. {@code preferredLocale} is retained for verification (and resend) emails.
     */
    public static AuthUser register(String email,
                                    String passwordHash,
                                    String emailVerificationTokenHash,
                                    Instant emailVerificationExpiresAt,
                                    Instant emailVerificationSentAt,
                                    EmailLocale preferredLocale,
                                    Set<Role> initialRoles,
                                    Instant now) {
        return new AuthUser(
                UUID.randomUUID(),
                normalizeEmail(email),
                passwordHash,
                AuthUserStatus.PENDING_VERIFICATION,
                null,
                false,
                null,
                Objects.requireNonNull(emailVerificationTokenHash, "emailVerificationTokenHash"),
                Objects.requireNonNull(emailVerificationExpiresAt, "emailVerificationExpiresAt"),
                Objects.requireNonNull(emailVerificationSentAt, "emailVerificationSentAt"),
                preferredLocale == null ? EmailLocale.TR : preferredLocale,
                0L,
                initialRoles,
                now,
                null);
    }

    /** Guards authentication: the account must be allowed to authenticate. */
    public void ensureCanAuthenticate() {
        // Told apart from a suspension: the session ended with the deletion request, and sign-in reports it.
        if (status.isErasureLocked()) {
            throw new AuthException(AuthErrorCode.ACCOUNT_ERASURE_IN_PROGRESS);
        }
        if (status == AuthUserStatus.PENDING_VERIFICATION || !emailVerified) {
            throw new AuthException(AuthErrorCode.ACCOUNT_NOT_VERIFIED);
        }
        if (!status.canAuthenticate()) {
            throw new AuthException(AuthErrorCode.USER_NOT_ACTIVE);
        }
    }

    /**
     * The status check of an appeal session (C1), in the order of {@link #ensureCanAuthenticate}: only a suspended
     * account gets one. An account being erased has nothing left to appeal and is refused like a banned one.
     */
    public void ensureCanAppeal() {
        if (status.isErasureLocked()) {
            throw new AuthException(AuthErrorCode.USER_NOT_ACTIVE);
        }
        if (status == AuthUserStatus.PENDING_VERIFICATION || !emailVerified) {
            throw new AuthException(AuthErrorCode.ACCOUNT_NOT_VERIFIED);
        }
        if (status == AuthUserStatus.ACTIVE) {
            throw new AuthException(AuthErrorCode.ACCOUNT_NOT_SUSPENDED);
        }
        if (status != AuthUserStatus.SUSPENDED) {
            throw new AuthException(AuthErrorCode.USER_NOT_ACTIVE);
        }
    }

    public void issueEmailVerificationToken(String tokenHash, Instant expiresAt, Instant sentAt) {
        if (emailVerified) {
            return;
        }
        this.emailVerificationTokenHash = Objects.requireNonNull(tokenHash, "tokenHash");
        this.emailVerificationExpiresAt = Objects.requireNonNull(expiresAt, "expiresAt");
        this.emailVerificationSentAt = Objects.requireNonNull(sentAt, "sentAt");
    }

    public boolean verifyEmail(Instant verifiedAt) {
        Objects.requireNonNull(verifiedAt, "verifiedAt");
        if (emailVerified) {
            return false;
        }
        this.emailVerified = true;
        this.emailVerifiedAt = verifiedAt;
        // A verification link is single use (CL-F35).
        this.emailVerificationTokenHash = null;
        this.emailVerificationExpiresAt = null;
        if (status == AuthUserStatus.PENDING_VERIFICATION) {
            this.status = AuthUserStatus.ACTIVE;
        }
        return true;
    }

    /**
     * D-D3: a registration of the address of an unverified account whose link has expired takes it over: the new
     * registrant's password, language and link replace the old ones; the id stays.
     */
    public void restartRegistration(String passwordHash,
                                    String emailVerificationTokenHash,
                                    Instant emailVerificationExpiresAt,
                                    Instant emailVerificationSentAt,
                                    EmailLocale preferredLocale) {
        if (emailVerified || status != AuthUserStatus.PENDING_VERIFICATION) {
            throw new IllegalStateException("Only an unverified registration can be restarted");
        }
        this.passwordHash = Objects.requireNonNull(passwordHash, "passwordHash");
        this.emailVerificationTokenHash = Objects.requireNonNull(emailVerificationTokenHash, "tokenHash");
        this.emailVerificationExpiresAt = Objects.requireNonNull(emailVerificationExpiresAt, "expiresAt");
        this.emailVerificationSentAt = Objects.requireNonNull(emailVerificationSentAt, "sentAt");
        if (preferredLocale != null) {
            this.preferredLocale = preferredLocale;
        }
    }

    /**
     * D-D3 amendment (b): a registration of this unverified address with another password. The account keeps no
     * usable password and no verification link; its language becomes the registration's. Only the mailbox owner
     * can finish it, through a password reset (which also verifies the address). The id stays.
     */
    public void clearForUnprovenRegistration(EmailLocale preferredLocale) {
        if (emailVerified || status != AuthUserStatus.PENDING_VERIFICATION) {
            throw new IllegalStateException("Only an unverified registration can be cleared");
        }
        this.passwordHash = UNUSABLE_PASSWORD_HASH;
        this.emailVerificationTokenHash = null;
        this.emailVerificationExpiresAt = null;
        if (preferredLocale != null) {
            this.preferredLocale = preferredLocale;
        }
    }

    /** False after {@link #clearForUnprovenRegistration}: no password signs in until a reset sets one. */
    public boolean hasUsablePassword() {
        return hasUsablePassword(passwordHash);
    }

    public static boolean hasUsablePassword(String passwordHash) {
        return passwordHash != null && !passwordHash.isEmpty() && !UNUSABLE_PASSWORD_HASH.equals(passwordHash);
    }

    /** D-D3 amendment (a): the same registrant again; the account takes this registration's language. */
    public void useRegistrationLocale(EmailLocale preferredLocale) {
        if (preferredLocale != null && !emailVerified) {
            this.preferredLocale = preferredLocale;
        }
    }

    /** The link of an unverified account stops working (its invite went to another registration, D-D4). */
    public void withdrawEmailVerificationToken() {
        if (emailVerified) {
            return;
        }
        this.emailVerificationTokenHash = null;
        this.emailVerificationExpiresAt = null;
    }

    public void assignRegistrationInvite(UUID inviteId) {
        this.registrationInviteId = inviteId;
    }

    public UUID registrationInviteId() {
        return registrationInviteId;
    }

    /** Loads the stored suspension decision (persistence only; {@link #suspend} records it). */
    public void assignSuspensionCase(UUID caseId) {
        this.suspensionCaseId = caseId;
    }

    public UUID suspensionCaseId() {
        return suspensionCaseId;
    }

    public boolean emailVerificationTokenExpired(Instant now) {
        return emailVerificationExpiresAt == null || !emailVerificationExpiresAt.isAfter(now);
    }

    public void changePassword(String passwordHash) {
        this.passwordHash = Objects.requireNonNull(passwordHash, "passwordHash");
    }

    /** Grants a role if not already held. Returns {@code true} when the set changed. */
    public boolean grantRole(Role role) {
        Objects.requireNonNull(role, "role");
        return roles.add(role);
    }

    /** Revokes a role if held. Returns {@code true} when the set changed. */
    public boolean revokeRole(RoleName name) {
        Objects.requireNonNull(name, "name");
        return roles.removeIf(role -> role.name() == name);
    }

    public boolean hasRole(RoleName name) {
        Objects.requireNonNull(name, "name");
        return roles.stream().anyMatch(role -> role.name() == name);
    }

    /**
     * Suspends the account (moderation-driven) and records the decision behind it ({@code caseId}; null or the
     * all-zero id when none is known). Returns {@code false} when the event is stale — older than the last
     * applied status event — and was ignored.
     */
    public boolean suspend(Instant occurredAt, UUID caseId) {
        if (!applyModerationStatus(AuthUserStatus.SUSPENDED, occurredAt)) {
            return false;
        }
        this.suspensionCaseId = namesNoCase(caseId) ? null : caseId;
        return true;
    }

    /**
     * Lifts a suspension (moderation-driven) and forgets the decision behind it: the account is active again, or
     * waits for its verification as before when its address was never verified. Returns {@code false} when the
     * event is stale and was ignored.
     */
    public boolean restore(Instant occurredAt) {
        AuthUserStatus restored = emailVerified ? AuthUserStatus.ACTIVE : AuthUserStatus.PENDING_VERIFICATION;
        if (!applyModerationStatus(restored, occurredAt)) {
            return false;
        }
        this.suspensionCaseId = null;
        return true;
    }

    /**
     * D-A5: whether a restore naming {@code caseId} may lift the current suspension. A restore that names no
     * decision (null or the all-zero id: the admin panel) always may; one that names a decision only when it is
     * the decision behind the suspension, so an accepted appeal of an older decision leaves a newer suspension
     * in place. When that decision is not known (a suspension recorded before it was kept), it may.
     */
    public boolean suspensionLiftableBy(UUID caseId) {
        return namesNoCase(caseId) || suspensionCaseId == null || suspensionCaseId.equals(caseId);
    }

    private static boolean namesNoCase(UUID caseId) {
        return caseId == null || (caseId.getMostSignificantBits() == 0 && caseId.getLeastSignificantBits() == 0);
    }

    /**
     * Ordering guard for at-least-once, possibly out-of-order moderation events: a
     * status event applies only when {@code occurredAt >= statusChangedAt}, so a stale
     * restore can never override a newer suspension (and vice versa).
     */
    private boolean applyModerationStatus(AuthUserStatus target, Instant occurredAt) {
        Objects.requireNonNull(occurredAt, "occurredAt");
        // A ban is not a moderation outcome: a later restore or suspension must not quietly lift it.
        if (status.isErasureLocked() || status == AuthUserStatus.BANNED) {
            return false;
        }
        if (statusChangedAt != null && occurredAt.isBefore(statusChangedAt)) {
            return false;
        }
        this.status = target;
        this.statusChangedAt = occurredAt;
        return true;
    }

    /**
     * Locks the account for erasure: no further login or moderation restore.
     * Returns {@code false} when already locked.
     */
    public boolean beginErasure(Instant now) {
        Objects.requireNonNull(now, "now");
        if (status.isErasureLocked()) {
            return false;
        }
        this.status = AuthUserStatus.ERASURE_IN_PROGRESS;
        this.statusChangedAt = now;
        bumpSessionEpoch();
        this.emailVerificationTokenHash = null;
        this.emailVerificationExpiresAt = null;
        this.emailVerificationSentAt = null;
        return true;
    }

    /** Irreversibly replaces login identifiers. Call only after downstream erasure completes. */
    public void finishErasure(String tombstoneEmail, String replacementPasswordHash, Instant now) {
        Objects.requireNonNull(tombstoneEmail, "tombstoneEmail");
        Objects.requireNonNull(replacementPasswordHash, "replacementPasswordHash");
        Objects.requireNonNull(now, "now");
        this.email = normalizeEmail(tombstoneEmail);
        this.passwordHash = replacementPasswordHash;
        this.status = AuthUserStatus.ERASED;
        this.statusChangedAt = now;
        this.emailVerified = false;
        this.emailVerifiedAt = null;
        this.emailVerificationTokenHash = null;
        this.emailVerificationExpiresAt = null;
        this.emailVerificationSentAt = null;
        this.suspensionCaseId = null;
        bumpSessionEpoch();
    }

    /**
     * Advances the session epoch (token version), invalidating every access token the
     * user currently holds. Each issued access token carries the epoch as a claim; the
     * gateway rejects any token whose epoch differs from the user's current value. Bump on
     * security-sensitive session and authorization changes, including role mutation,
     * logout-all, admin revocation, suspension, password changes and refresh-token
     * reuse detection, so an outdated access token stops working within the gateway's cache TTL
     * instead of lingering until its 15-minute expiry. Returns the new epoch.
     */
    public long bumpSessionEpoch() {
        return ++this.sessionEpoch;
    }

    public static String normalizeEmail(String email) {
        // Locale.ROOT: under a Turkish default locale "I" would become a dotless "ı".
        return email.trim().toLowerCase(java.util.Locale.ROOT);
    }

    public UUID id() {
        return id;
    }

    public String email() {
        return email;
    }

    /** The BCrypt hash. Never exposed beyond the persistence boundary. */
    public String passwordHash() {
        return passwordHash;
    }

    public AuthUserStatus status() {
        return status;
    }

    public boolean emailVerified() {
        return emailVerified;
    }

    public Instant emailVerifiedAt() {
        return emailVerifiedAt;
    }

    public String emailVerificationTokenHash() {
        return emailVerificationTokenHash;
    }

    public Instant emailVerificationExpiresAt() {
        return emailVerificationExpiresAt;
    }

    public Instant emailVerificationSentAt() {
        return emailVerificationSentAt;
    }

    /** Locale chosen at registration; drives verification email + verify-page language on resend. */
    public EmailLocale preferredLocale() {
        return preferredLocale;
    }

    /** When the last applied moderation status event occurred; null if none yet. */
    public Instant statusChangedAt() {
        return statusChangedAt;
    }

    /** Current session epoch (token version); carried as a claim in issued access tokens. */
    public long sessionEpoch() {
        return sessionEpoch;
    }

    public Set<Role> roles() {
        return Collections.unmodifiableSet(roles);
    }

    public Instant createdAt() {
        return createdAt;
    }

    public Long version() {
        return version;
    }
}
