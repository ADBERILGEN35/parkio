package com.parkio.gamification.infrastructure.persistence;

import com.parkio.gamification.application.port.ProducerMilestoneRepository;
import java.sql.Timestamp;
import java.time.Instant;
import java.util.List;
import java.util.Optional;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.stereotype.Component;

/** {@link ProducerMilestoneRepository} on {@code event_producer_milestones} (PostgreSQL). */
@Component
public class ProducerMilestoneRepositoryAdapter implements ProducerMilestoneRepository {

    private final JdbcTemplate jdbc;

    public ProducerMilestoneRepositoryAdapter(JdbcTemplate jdbc) {
        this.jdbc = jdbc;
    }

    @Override
    public Optional<Instant> firstSeen(String milestone) {
        List<Timestamp> rows = jdbc.queryForList(
                "SELECT first_occurred_at FROM event_producer_milestones WHERE milestone = ?",
                Timestamp.class, milestone);
        return rows.stream().findFirst().map(Timestamp::toInstant);
    }

    @Override
    public void recordSeen(String milestone, Instant occurredAt, Instant now) {
        // Read first: the upsert locks the row even when it changes nothing.
        if (firstSeen(milestone).filter(first -> !first.isAfter(occurredAt)).isPresent()) {
            return;
        }
        jdbc.update("""
                INSERT INTO event_producer_milestones (milestone, first_occurred_at, recorded_at)
                VALUES (?, ?, ?)
                ON CONFLICT (milestone) DO UPDATE
                SET first_occurred_at = EXCLUDED.first_occurred_at, recorded_at = EXCLUDED.recorded_at
                WHERE event_producer_milestones.first_occurred_at > EXCLUDED.first_occurred_at
                """, milestone, Timestamp.from(occurredAt), Timestamp.from(now));
    }
}
