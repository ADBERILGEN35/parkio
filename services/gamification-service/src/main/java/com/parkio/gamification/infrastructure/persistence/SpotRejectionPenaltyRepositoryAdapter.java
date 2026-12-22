package com.parkio.gamification.infrastructure.persistence;

import com.parkio.gamification.application.port.SpotRejectionPenaltyRepository;
import java.sql.ResultSet;
import java.sql.SQLException;
import java.sql.Timestamp;
import java.time.Instant;
import java.util.UUID;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.stereotype.Component;

/** {@link SpotRejectionPenaltyRepository} on {@code spot_rejection_penalties} (PostgreSQL). */
@Component
public class SpotRejectionPenaltyRepositoryAdapter implements SpotRejectionPenaltyRepository {

    private final JdbcTemplate jdbc;

    public SpotRejectionPenaltyRepositoryAdapter(JdbcTemplate jdbc) {
        this.jdbc = jdbc;
    }

    @Override
    public SpotRejection lockForUpdate(UUID parkingSpotId, Instant now) {
        // A concurrent insert of the same spot waits here until the other transaction ends.
        jdbc.update("""
                INSERT INTO spot_rejection_penalties (parking_spot_id, created_at)
                VALUES (?, ?)
                ON CONFLICT (parking_spot_id) DO NOTHING
                """, parkingSpotId, Timestamp.from(now));
        return jdbc.queryForObject("""
                SELECT parking_spot_id, owner_user_id, moderator_rejected_at, applied_at, applied_event_id,
                       penalised_at
                FROM spot_rejection_penalties
                WHERE parking_spot_id = ?
                FOR UPDATE
                """, (rs, rowNum) -> map(rs), parkingSpotId);
    }

    @Override
    public void save(SpotRejection rejection) {
        jdbc.update("""
                UPDATE spot_rejection_penalties
                SET owner_user_id = ?, moderator_rejected_at = ?, applied_at = ?, applied_event_id = ?,
                    penalised_at = ?
                WHERE parking_spot_id = ?
                """,
                rejection.ownerUserId(), timestamp(rejection.moderatorRejectedAt()),
                timestamp(rejection.appliedAt()), rejection.appliedEventId(), timestamp(rejection.penalisedAt()),
                rejection.parkingSpotId());
    }

    /** Decisions naming an owner, created before {@code createdBefore}, still without an applied rejection. */
    public long countWaitingCreatedBefore(Instant createdBefore) {
        Long count = jdbc.queryForObject("""
                SELECT count(*) FROM spot_rejection_penalties
                WHERE owner_user_id IS NOT NULL AND applied_at IS NULL AND penalised_at IS NULL
                  AND created_at < ?
                """, Long.class, Timestamp.from(createdBefore));
        return count == null ? 0 : count;
    }

    /** Deletes up to {@code limit} rows created before {@code cutoff}, oldest first. */
    public int deleteCreatedBefore(Instant cutoff, int limit) {
        return jdbc.update("""
                DELETE FROM spot_rejection_penalties WHERE parking_spot_id IN (
                    SELECT parking_spot_id FROM spot_rejection_penalties
                    WHERE created_at < ?
                    ORDER BY created_at LIMIT ?
                )
                """, Timestamp.from(cutoff), limit);
    }

    private static SpotRejection map(ResultSet rs) throws SQLException {
        return new SpotRejection(
                rs.getObject("parking_spot_id", UUID.class),
                rs.getObject("owner_user_id", UUID.class),
                instant(rs.getTimestamp("moderator_rejected_at")),
                instant(rs.getTimestamp("applied_at")),
                rs.getObject("applied_event_id", UUID.class),
                instant(rs.getTimestamp("penalised_at")));
    }

    private static Instant instant(Timestamp timestamp) {
        return timestamp == null ? null : timestamp.toInstant();
    }

    private static Timestamp timestamp(Instant instant) {
        return instant == null ? null : Timestamp.from(instant);
    }
}
