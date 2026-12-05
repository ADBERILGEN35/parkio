package com.parkio.moderation.infrastructure.persistence;

import com.parkio.moderation.application.port.SpotModerationLock;
import java.util.UUID;
import org.springframework.stereotype.Component;

/** Adapts the {@link SpotModerationLock} port. Skeleton: the lock comes with the fix. */
@Component
public class SpotModerationLockAdapter implements SpotModerationLock {

    @Override
    public void lock(UUID parkingSpotId) {
        // Not locked yet: the red tests pin the race this lock closes.
    }
}