package com.parkio.gamification.infrastructure.persistence.jpa;

import com.parkio.gamification.infrastructure.persistence.entity.LeaderboardExclusionEntity;
import java.util.UUID;
import org.springframework.data.jpa.repository.JpaRepository;

public interface LeaderboardExclusionJpaRepository extends JpaRepository<LeaderboardExclusionEntity, UUID> {
}
