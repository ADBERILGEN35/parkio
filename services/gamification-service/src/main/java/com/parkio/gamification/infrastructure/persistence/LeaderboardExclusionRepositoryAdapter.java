package com.parkio.gamification.infrastructure.persistence;

import com.parkio.gamification.application.port.LeaderboardExclusionRepository;
import com.parkio.gamification.infrastructure.persistence.entity.LeaderboardExclusionEntity;
import com.parkio.gamification.infrastructure.persistence.jpa.LeaderboardExclusionJpaRepository;
import java.time.Instant;
import java.util.UUID;
import org.springframework.stereotype.Component;

/** Adapts the {@link LeaderboardExclusionRepository} port to Spring Data JPA. */
@Component
public class LeaderboardExclusionRepositoryAdapter implements LeaderboardExclusionRepository {

    private final LeaderboardExclusionJpaRepository jpa;

    public LeaderboardExclusionRepositoryAdapter(LeaderboardExclusionJpaRepository jpa) {
        this.jpa = jpa;
    }

    @Override
    public void record(UUID userId, boolean suspended, Instant changedAt) {
        LeaderboardExclusionEntity entity = jpa.findById(userId).orElse(null);
        if (entity == null) {
            jpa.save(new LeaderboardExclusionEntity(userId, suspended, changedAt));
        } else if (!entity.getChangedAt().isAfter(changedAt)) {
            entity.change(suspended, changedAt);
            jpa.save(entity);
        }
    }
}
