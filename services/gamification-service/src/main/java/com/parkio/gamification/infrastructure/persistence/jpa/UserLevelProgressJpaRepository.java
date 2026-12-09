package com.parkio.gamification.infrastructure.persistence.jpa;

import com.parkio.gamification.infrastructure.persistence.entity.UserLevelProgressEntity;
import java.util.List;
import java.util.UUID;
import org.springframework.data.domain.Pageable;
import org.springframework.data.jpa.repository.JpaRepository;
import org.springframework.data.jpa.repository.Query;

public interface UserLevelProgressJpaRepository extends JpaRepository<UserLevelProgressEntity, UUID> {

    /**
     * The public ranking: suspended accounts are left out, and equal totals are ordered by who
     * reached them first, then by id, so a tie has the same order on every request.
     */
    @Query("""
            SELECT p FROM UserLevelProgressEntity p
            WHERE NOT EXISTS (
                SELECT 1 FROM LeaderboardExclusionEntity e WHERE e.userId = p.userId AND e.suspended = true)
            ORDER BY p.totalPoints DESC, p.updatedAt ASC, p.userId ASC
            """)
    List<UserLevelProgressEntity> findRanking(Pageable pageable);
}
