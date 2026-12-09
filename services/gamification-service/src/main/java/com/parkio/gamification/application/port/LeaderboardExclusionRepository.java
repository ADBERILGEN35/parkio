package com.parkio.gamification.application.port;

import java.time.Instant;
import java.util.UUID;

/** Persistence port for the accounts hidden from the public leaderboard. */
public interface LeaderboardExclusionRepository {

    /**
     * Records the user's suspension state as of {@code changedAt}; ignored when a newer state is
     * already recorded.
     */
    void record(UUID userId, boolean suspended, Instant changedAt);
}
