package com.parkio.user.domain;

import com.parkio.user.domain.exception.InvalidFieldException;
import java.time.Instant;
import java.util.Objects;
import java.util.UUID;

/**
 * Aggregate root for a user's profile. Owns identity-adjacent profile data
 * (display name, optional phone/city) and account status. References the
 * auth-service account only by {@code authUserId} — no cross-service link
 * (ai-context/03). Pure domain: no framework dependencies.
 */
public final class UserProfile {

    public static final int DISPLAY_NAME_MIN = 2;
    public static final int DISPLAY_NAME_MAX = 50;

    private final UUID id;
    private final UUID authUserId;
    private String email;
    private String displayName;
    private String phoneNumber;
    private String city;
    private UserStatus status;
    private Instant lastStatusEventAt;
    private final Instant createdAt;
    private final Long version;
    private Instant userEditedAt;
    private Instant registrationRestartedAt;

    public UserProfile(UUID id,
                       UUID authUserId,
                       String email,
                       String displayName,
                       String phoneNumber,
                       String city,
                       UserStatus status,
                       Instant lastStatusEventAt,
                       Instant createdAt,
                       Long version) {
        this(id, authUserId, email, displayName, phoneNumber, city, status, lastStatusEventAt, createdAt, version,
                null, null);
    }

    public UserProfile(UUID id,
                       UUID authUserId,
                       String email,
                       String displayName,
                       String phoneNumber,
                       String city,
                       UserStatus status,
                       Instant lastStatusEventAt,
                       Instant createdAt,
                       Long version,
                       Instant userEditedAt,
                       Instant registrationRestartedAt) {
        this.id = Objects.requireNonNull(id, "id");
        this.authUserId = Objects.requireNonNull(authUserId, "authUserId");
        this.email = email;
        // Stored rows load under the length rule they were saved with; the control-character rule applies only
        // where a name enters (create, and an update that sets it), so an older name never locks its user out.
        this.displayName = requireStoredDisplayName(displayName);
        this.phoneNumber = normalize(phoneNumber);
        this.city = normalize(city);
        this.status = Objects.requireNonNull(status, "status");
        this.lastStatusEventAt = lastStatusEventAt;
        this.createdAt = Objects.requireNonNull(createdAt, "createdAt");
        this.version = version;
        this.userEditedAt = userEditedAt;
        this.registrationRestartedAt = registrationRestartedAt;
    }

    /** Creates a new, active profile for the given auth account. */
    public static UserProfile create(UUID authUserId,
                                     String email,
                                     String displayName,
                                     String phoneNumber,
                                     String city,
                                     Instant now) {
        return new UserProfile(
                UUID.randomUUID(),
                authUserId,
                normalize(email),
                requireValidDisplayName(displayName),
                phoneNumber == null ? null : ContactFormat.acceptPhoneNumber(phoneNumber, null),
                city,
                UserStatus.ACTIVE,
                null,
                now,
                null);
    }

    /**
     * Applies a partial profile update; {@code null} fields are left unchanged. A phone number follows
     * {@link ContactFormat}: one equal to the stored value stays as it is, a changed one is normalised or refused.
     */
    public void update(String displayName, String phoneNumber, String city) {
        // Check every field before changing any, so a refused update leaves the profile as it was.
        // A name sent back as stored (a form that sends every field) keeps the stored name, as C15 does for a phone.
        String newDisplayName = displayName == null || displayName.strip().equals(this.displayName.strip())
                ? this.displayName
                : requireValidDisplayName(displayName);
        String newPhoneNumber = phoneNumber == null
                ? this.phoneNumber
                : ContactFormat.acceptPhoneNumber(phoneNumber, this.phoneNumber);
        this.displayName = newDisplayName;
        this.phoneNumber = newPhoneNumber;
        if (city != null) {
            this.city = normalize(TextRules.requireNoNul(city, "city"));
        }
    }

    /**
     * Marks the account suspended (moderator-driven; auth credentials are unaffected).
     * Returns {@code false} when the event is stale (older than the last applied
     * status event) and was ignored.
     */
    public boolean suspend(Instant occurredAt) {
        return applyModerationStatus(UserStatus.SUSPENDED, occurredAt);
    }

    /**
     * Restores a suspended account to active (moderator-driven). Returns
     * {@code false} when the event is stale and was ignored.
     */
    public boolean restore(Instant occurredAt) {
        return applyModerationStatus(UserStatus.ACTIVE, occurredAt);
    }

    /**
     * Ordering guard for at-least-once, possibly out-of-order moderation events:
     * a status event applies only when it is not older than the last applied one
     * ({@code occurredAt >= lastStatusEventAt}), so a stale restore can never
     * override a newer suspension (and vice versa).
     */
    private boolean applyModerationStatus(UserStatus target, Instant occurredAt) {
        Objects.requireNonNull(occurredAt, "occurredAt");
        if (lastStatusEventAt != null && occurredAt.isBefore(lastStatusEventAt)) {
            return false;
        }
        this.status = target;
        this.lastStatusEventAt = occurredAt;
        return true;
    }

    /** A name entering the profile: {@link #isValidDisplayName}, stored stripped. */
    private static String requireValidDisplayName(String displayName) {
        Objects.requireNonNull(displayName, "displayName");
        if (!isValidDisplayName(displayName)) {
            throw new InvalidFieldException("displayName", "displayName must be between " + DISPLAY_NAME_MIN
                    + " and " + DISPLAY_NAME_MAX + " characters and contain no control character");
        }
        return displayName.strip();
    }

    /** A stored name: only the length rule it was saved under, so loading never refuses an older name. */
    private static String requireStoredDisplayName(String displayName) {
        Objects.requireNonNull(displayName, "displayName");
        String trimmed = displayName.trim();
        if (trimmed.length() < DISPLAY_NAME_MIN || trimmed.length() > DISPLAY_NAME_MAX) {
            throw new IllegalArgumentException(
                    "displayName must be between " + DISPLAY_NAME_MIN + " and " + DISPLAY_NAME_MAX + " characters");
        }
        return trimmed;
    }

    /**
     * Whether {@code displayName} may enter a profile, in the order auth-service checks a registration name
     * (C22): a name holding a control character (Unicode category Cc, U+0000 included) is refused as sent, also
     * at an edge; otherwise it must be 2 to 50 characters once stripped.
     */
    public static boolean isValidDisplayName(String displayName) {
        if (displayName == null || TextRules.containsControlCharacter(displayName)) {
            return false;
        }
        int length = displayName.strip().length();
        return length >= DISPLAY_NAME_MIN && length <= DISPLAY_NAME_MAX;
    }

    private static String normalize(String value) {
        if (value == null) {
            return null;
        }
        String trimmed = value.trim();
        return trimmed.isEmpty() ? null : trimmed;
    }

    public UUID id() {
        return id;
    }

    public UUID authUserId() {
        return authUserId;
    }

    public String email() {
        return email;
    }

    public String displayName() {
        return displayName;
    }

    public String phoneNumber() {
        return phoneNumber;
    }

    public String city() {
        return city;
    }

    public UserStatus status() {
        return status;
    }

    /** When the last applied moderation status event occurred; null if none yet. */
    public Instant lastStatusEventAt() {
        return lastStatusEventAt;
    }

    /**
     * #994 review N1: the address of a profile created without one (its {@code UserRegistrationRestarted} came
     * first). An address already stored is never replaced.
     */
    public boolean fillMissingEmail(String address) {
        String normalized = normalize(address);
        if (email != null || normalized == null) {
            return false;
        }
        this.email = normalized;
        return true;
    }

    /** The user set the display name or the language at {@code at}. */
    public void recordUserEdit(Instant at) {
        if (userEditedAt == null || at.isAfter(userEditedAt)) {
            this.userEditedAt = at;
        }
    }

    /** Whether the user set the display name or the language after {@code moment} (#994 review). */
    public boolean editedByUserAfter(Instant moment) {
        return userEditedAt != null && moment != null && userEditedAt.isAfter(moment);
    }

    /**
     * #994 review N3: whether a registration restart that happened at {@code occurredAt} is older than what the
     * profile already shows: the user's own edit, or a restart applied before (events can arrive out of order).
     */
    public boolean restartIsOutdated(Instant occurredAt) {
        return editedByUserAfter(occurredAt)
                || (registrationRestartedAt != null && occurredAt != null && registrationRestartedAt.isAfter(occurredAt));
    }

    /** A registration restart that happened at {@code occurredAt} was applied to the profile. */
    public void recordRegistrationRestart(Instant occurredAt) {
        if (occurredAt != null && (registrationRestartedAt == null || occurredAt.isAfter(registrationRestartedAt))) {
            this.registrationRestartedAt = occurredAt;
        }
    }

    public Instant registrationRestartedAt() {
        return registrationRestartedAt;
    }

    public Instant userEditedAt() {
        return userEditedAt;
    }

    public Instant createdAt() {
        return createdAt;
    }

    public Long version() {
        return version;
    }
}
