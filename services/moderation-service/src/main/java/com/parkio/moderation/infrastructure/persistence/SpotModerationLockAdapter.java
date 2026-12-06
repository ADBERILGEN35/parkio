package com.parkio.moderation.infrastructure.persistence;

import com.parkio.moderation.application.port.SpotModerationLock;
import com.parkio.moderation.infrastructure.persistence.jpa.SpotModerationLockJpaRepository;
import java.time.Clock;
import java.time.Instant;
import java.util.UUID;
import org.springframework.stereotype.Component;
import org.springframework.transaction.annotation.Propagation;
import org.springframework.transaction.annotation.Transactional;

/**
 * Adapts the {@link SpotModerationLock} port to a row lock on {@code spot_moderation_locks} (V18):
 * the spot's row is created if it is missing, then locked with {@code SELECT ... FOR UPDATE}. The
 * lock is the caller's: it is held until the caller's transaction ends, so this runs only inside
 * one. A second lock of the same spot in the same transaction returns at once.
 */
@Component
public class SpotModerationLockAdapter implements SpotModerationLock {

    private final SpotModerationLockJpaRepository jpa;
    private final Clock clock;

    public SpotModerationLockAdapter(SpotModerationLockJpaRepository jpa, Clock clock) {
        this.jpa = jpa;
        this.clock = clock;
    }

    @Override
    @Transactional(propagation = Propagation.MANDATORY)
    public void lock(UUID parkingSpotId) {
        lock(parkingSpotId, clock.instant());
    }

    @Override
    @Transactional(propagation = Propagation.MANDATORY)
    public void lock(UUID parkingSpotId, Instant createdAtIfNew) {
        jpa.insertIfAbsent(parkingSpotId, createdAtIfNew);
        jpa.lockRow(parkingSpotId).orElseThrow(() ->
                new IllegalStateException("The spot's moderation lock row is missing spotId=" + parkingSpotId));
    }
}
