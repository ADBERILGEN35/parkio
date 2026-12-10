package com.parkio.moderation.infrastructure.persistence;

import com.parkio.moderation.application.port.ModerationDecisionRepository;
import com.parkio.moderation.domain.ModerationDecision;
import com.parkio.moderation.infrastructure.persistence.entity.ModerationDecisionEntity;
import com.parkio.moderation.infrastructure.persistence.jpa.ModerationDecisionJpaRepository;
import com.parkio.moderation.infrastructure.persistence.mapper.ModerationPersistenceMapper;
import java.util.Collection;
import java.util.HashMap;
import java.util.Map;
import java.util.UUID;
import org.springframework.stereotype.Component;

/** Adapts the {@link ModerationDecisionRepository} port to Spring Data JPA. */
@Component
public class ModerationDecisionRepositoryAdapter implements ModerationDecisionRepository {

    private final ModerationDecisionJpaRepository jpa;

    public ModerationDecisionRepositoryAdapter(ModerationDecisionJpaRepository jpa) {
        this.jpa = jpa;
    }

    @Override
    public ModerationDecision save(ModerationDecision decision) {
        return ModerationPersistenceMapper.toDomain(jpa.save(ModerationPersistenceMapper.toEntity(decision)));
    }

    @Override
    public Map<UUID, UUID> findDeciders(Collection<UUID> caseIds) {
        if (caseIds.isEmpty()) {
            return Map.of();
        }
        Map<UUID, ModerationDecisionEntity> latest = new HashMap<>();
        for (ModerationDecisionEntity decision : jpa.findByCaseIdIn(caseIds)) {
            latest.merge(decision.getCaseId(), decision, (kept, other) -> isLater(other, kept) ? other : kept);
        }
        Map<UUID, UUID> deciders = new HashMap<>();
        latest.forEach((caseId, decision) -> deciders.put(caseId, decision.getModeratorId()));
        return deciders;
    }

    /** The later of two decisions on a case; the id breaks a tie, so the answer never depends on row order. */
    private static boolean isLater(ModerationDecisionEntity candidate, ModerationDecisionEntity kept) {
        int byTime = candidate.getCreatedAt().compareTo(kept.getCreatedAt());
        return byTime > 0 || (byTime == 0 && candidate.getId().compareTo(kept.getId()) > 0);
    }
}
