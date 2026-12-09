package com.parkio.gamification.application.port;

import com.parkio.gamification.domain.UserLevelProgress;
import java.util.List;
import java.util.Optional;
import java.util.UUID;

/** Persistence port for {@link UserLevelProgress}. */
public interface UserLevelProgressRepository {

    UserLevelProgress save(UserLevelProgress progress);

    Optional<UserLevelProgress> findByUserId(UUID userId);

    /** The leaderboard: top users by total points, suspended accounts left out, ties in a stable order. */
    List<UserLevelProgress> findTopByPoints(int limit);
}
