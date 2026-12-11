package com.parkio.notification.domain;

import java.time.Instant;
import java.util.Objects;
import java.util.UUID;

/**
 * A user's push device token. Unique per (user, token). Deactivated rather than
 * deleted so delivery history remains intact. Pure domain.
 */
public final class DeviceToken {

    private final UUID id;
    private final UUID userId;
    private final String token;
    private final DevicePlatform platform;
    private boolean active;
    private final Instant createdAt;
    private Instant updatedAt;
    private final Long version;
    private UUID sessionId;

    public DeviceToken(UUID id, UUID userId, String token, DevicePlatform platform, boolean active,
                       Instant createdAt, Instant updatedAt, Long version) {
        this(id, userId, token, platform, active, createdAt, updatedAt, version, null);
    }

    public DeviceToken(UUID id, UUID userId, String token, DevicePlatform platform, boolean active,
                       Instant createdAt, Instant updatedAt, Long version, UUID sessionId) {
        this.sessionId = sessionId;
        this.id = Objects.requireNonNull(id, "id");
        this.userId = Objects.requireNonNull(userId, "userId");
        this.token = Objects.requireNonNull(token, "token");
        this.platform = Objects.requireNonNull(platform, "platform");
        this.active = active;
        this.createdAt = Objects.requireNonNull(createdAt, "createdAt");
        this.updatedAt = Objects.requireNonNull(updatedAt, "updatedAt");
        this.version = version;
    }

    public static DeviceToken register(UUID userId, String token, DevicePlatform platform, Instant now) {
        return new DeviceToken(UUID.randomUUID(), userId, token, platform, true, now, now, null);
    }

    public void deactivate(Instant now) {
        if (!active) {
            return;
        }
        this.active = false;
        this.updatedAt = now;
    }

    /**
     * Registers the token again: re-activates it if it was deactivated, and records the registration either way,
     * so {@link #lastRegisteredAt()} tells the device the user still uses from one long gone.
     */
    public void reactivate(Instant now) {
        this.active = true;
        this.updatedAt = now;
    }

    /**
     * Records the sign-in session a registration came from (C23). A registration that names none keeps the session
     * stored, so a client the gateway sends no session for does not erase what an earlier registration recorded.
     */
    public void recordSession(UUID registeringSessionId) {
        if (registeringSessionId != null) {
            this.sessionId = registeringSessionId;
        }
    }

    /**
     * When the token was last registered, while it is active: every registration sets it, and nothing else changes
     * an active token. Once the token is deactivated it is the deactivation time.
     */
    public Instant lastRegisteredAt() {
        return updatedAt;
    }

    public boolean isOwnedBy(UUID candidateUserId) {
        return userId.equals(candidateUserId);
    }

    public UUID id() {
        return id;
    }

    public UUID userId() {
        return userId;
    }

    public String token() {
        return token;
    }

    public DevicePlatform platform() {
        return platform;
    }

    public boolean active() {
        return active;
    }

    public Instant createdAt() {
        return createdAt;
    }

    public Instant updatedAt() {
        return updatedAt;
    }

    public Long version() {
        return version;
    }

    /**
     * The sign-in session the token was last registered from (C23), or null when no registration named one. Ending
     * that session ends the token's pushes.
     */
    public UUID sessionId() {
        return sessionId;
    }
}
