package com.parkio.moderation.infrastructure.persistence;

import com.parkio.moderation.application.port.CaseTargetLock;
import com.parkio.moderation.domain.ModerationTargetType;
import java.util.UUID;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.stereotype.Component;
import org.springframework.transaction.annotation.Propagation;
import org.springframework.transaction.annotation.Transactional;

/**
 * Adapts the {@link CaseTargetLock} port to a PostgreSQL transaction-level advisory lock, keyed by
 * the target. Two targets that share a key only wait for each other; nothing is written.
 */
@Component
public class CaseTargetLockAdapter implements CaseTargetLock {

    private final JdbcTemplate jdbc;

    public CaseTargetLockAdapter(JdbcTemplate jdbc) {
        this.jdbc = jdbc;
    }

    @Override
    @Transactional(propagation = Propagation.MANDATORY)
    public void lock(ModerationTargetType targetType, UUID targetId) {
        jdbc.query("SELECT pg_advisory_xact_lock(hashtextextended(?, 0))",
                rs -> null, "moderation-case-target:" + targetType.name() + ":" + targetId);
    }
}
