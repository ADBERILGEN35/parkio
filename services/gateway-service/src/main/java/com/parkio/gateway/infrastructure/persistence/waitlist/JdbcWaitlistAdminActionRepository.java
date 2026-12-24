package com.parkio.gateway.infrastructure.persistence.waitlist;

import com.parkio.gateway.application.waitlist.WaitlistAdminActionRepository;
import java.sql.Timestamp;
import java.time.Instant;
import java.util.UUID;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.stereotype.Repository;

@Repository
public class JdbcWaitlistAdminActionRepository implements WaitlistAdminActionRepository {

    private final JdbcTemplate jdbcTemplate;

    public JdbcWaitlistAdminActionRepository(JdbcTemplate jdbcTemplate) {
        this.jdbcTemplate = jdbcTemplate;
    }

    @Override
    public void recordWithdrawal(UUID entryId, UUID actorUserId, String correlationId, Instant occurredAt) {
        jdbcTemplate.update("""
                INSERT INTO waitlist_admin_actions (id, action, interest_id, actor_user_id, correlation_id, occurred_at)
                VALUES (?, 'ENTRY_WITHDRAWN', ?, ?, ?, ?)
                """,
                UUID.randomUUID(),
                entryId,
                actorUserId,
                correlationId,
                Timestamp.from(occurredAt));
    }
}
