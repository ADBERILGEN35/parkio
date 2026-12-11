package com.parkio.notification.infrastructure.persistence;

import com.parkio.notification.application.port.HeldDecisionFactRepository;
import com.parkio.notification.infrastructure.persistence.entity.HeldDecisionFactEntity;
import com.parkio.notification.infrastructure.persistence.jpa.HeldDecisionFactJpaRepository;
import com.parkio.notification.infrastructure.persistence.mapper.NotificationPersistenceMapper;
import java.time.Instant;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.UUID;
import org.springframework.stereotype.Component;

/** Adapts the {@link HeldDecisionFactRepository} port to Spring Data JPA. */
@Component
public class HeldDecisionFactRepositoryAdapter implements HeldDecisionFactRepository {

    private final HeldDecisionFactJpaRepository jpa;

    public HeldDecisionFactRepositoryAdapter(HeldDecisionFactJpaRepository jpa) {
        this.jpa = jpa;
    }

    @Override
    public void hold(UUID decisionId, UUID userId, Map<String, String> facts, Instant heldAt) {
        jpa.save(new HeldDecisionFactEntity(UUID.randomUUID(), decisionId, userId,
                NotificationPersistenceMapper.writeMetadata(facts), heldAt));
    }

    @Override
    public Map<String, String> release(UUID decisionId, UUID userId) {
        List<HeldDecisionFactEntity> held = jpa.findByDecisionIdOldestFirst(decisionId);
        if (held.isEmpty()) {
            return Map.of();
        }
        Map<String, String> facts = new LinkedHashMap<>();
        held.stream()
                .filter(fact -> fact.getUserId().equals(userId))
                .forEach(fact -> facts.putAll(NotificationPersistenceMapper.readMetadata(fact.getFacts())));
        jpa.deleteByDecisionId(decisionId);
        return facts;
    }
}
