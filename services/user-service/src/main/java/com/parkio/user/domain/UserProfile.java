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
    private final String email;
    private String displayName;
    private String phoneNumber;
    private String city;
    private UserStatus status;
    private Instant lastStatusEventAt;
    private final Instant createdAt;
    private final Long version;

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
        this.id = Objects.requireNonNull(id, "id");
        this.authUserId = Objects.requireNonNull(authUserId, "authUserId");
        this.email = email;
        this.displayName = requireValidDisplayName(displayName);
        this.phoneNumber = normalize(phoneNumber);
        this.city = normalize(city);
        this.status = Objects.requireNonNull(status, "status");
        this.lastStatusEventAt = lastStatusEventAt;
        this.createdAt = Objects.requireNonNull(createdAt, "createdAt");
        this.version = version;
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
                displayName,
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
        String newDisplayName = displayName == null ? this.displayName : requireValidDisplayName(displayName);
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

    private static String requireValidDisplayName(String displayName) {
        Objects.requireNonNull(displayName, "displayName");
        if (!isValidDisplayName(displayName)) {
            throw new InvalidFieldException("displayName", "displayName must be between " + DISPLAY_NAME_MIN
                    + " and " + DISPLAY_NAME_MAX + " characters and contain no control character");
        }
        return displayName.trim();
    }

    /**
     * Whether {@code displayName} is a name a profile keeps: no control character (Unicode category Cc, checked
     * before trimming, U+0000 included) and 2 to 50 characters once trimmed.
     */
    public static boolean isValidDisplayName(String displayName) {
        if (displayName == null || TextRules.containsControlCharacter(displayName)) {
            return false;
        }
        int length = displayName.trim().length();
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

    public Instant createdAt() {
        return createdAt;
    }

    public Long version() {
        return version;
    }
}
