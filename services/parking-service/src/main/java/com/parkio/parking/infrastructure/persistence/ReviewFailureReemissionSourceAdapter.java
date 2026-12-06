package com.parkio.parking.infrastructure.persistence;

import com.parkio.parking.application.AccountErasureHandler;
import com.parkio.parking.application.port.ReviewFailureReemissionSource;
import com.parkio.parking.domain.ParkingSpotStatus;
import com.parkio.parking.infrastructure.persistence.jpa.OutboxEventJpaRepository;
import java.sql.Timestamp;
import java.util.Arrays;
import java.util.List;
import java.util.Optional;
import java.util.UUID;
import java.util.stream.Collectors;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.stereotype.Component;

/** {@link ReviewFailureReemissionSource} over parking-service's own tables. */
@Component
public class ReviewFailureReemissionSourceAdapter implements ReviewFailureReemissionSource {

    /** The closed statuses, as a SQL list: an erased owner's spots are all in one of them (#816). */
    private static final String CLOSED_STATUSES = Arrays.stream(ParkingSpotStatus.values())
            .filter(ParkingSpotStatus::isTerminal)
            .map(status -> "'" + status.name() + "'")
            .collect(Collectors.joining(", "));

    private final JdbcTemplate jdbc;
    private final OutboxEventJpaRepository outbox;

    public ReviewFailureReemissionSourceAdapter(JdbcTemplate jdbc, OutboxEventJpaRepository outbox) {
        this.jdbc = jdbc;
        this.outbox = outbox;
    }

    @Override
    public List<UUID> findReviewFailedSpotsAfter(UUID afterId, int limit) {
        if (afterId == null) {
            return jdbc.query(
                    """
                    SELECT id FROM parking_spots
                    WHERE status = 'REVIEW_FAILED' AND owner_user_id <> ?
                    ORDER BY id
                    LIMIT ?
                    """,
                    (rs, rowNum) -> rs.getObject("id", UUID.class),
                    AccountErasureHandler.ERASED_USER_SENTINEL, limit);
        }
        return jdbc.query(
                """
                SELECT id FROM parking_spots
                WHERE status = 'REVIEW_FAILED' AND owner_user_id <> ? AND id > ?
                ORDER BY id
                LIMIT ?
                """,
                (rs, rowNum) -> rs.getObject("id", UUID.class),
                AccountErasureHandler.ERASED_USER_SENTINEL, afterId, limit);
    }

    @Override
    public boolean lockIfStillEligible(UUID spotId) {
        return !jdbc.query(
                """
                SELECT id FROM parking_spots
                WHERE id = ? AND status = 'REVIEW_FAILED' AND owner_user_id <> ?
                FOR UPDATE
                """,
                (rs, rowNum) -> rs.getObject("id", UUID.class),
                spotId, AccountErasureHandler.ERASED_USER_SENTINEL).isEmpty();
    }

    @Override
    public Optional<ReviewFailure> findLatestReviewFailure(UUID spotId) {
        return jdbc.query(
                """
                SELECT previous_status, reason, created_at FROM parking_spot_status_history
                WHERE spot_id = ? AND new_status = 'REVIEW_FAILED'
                ORDER BY created_at DESC, id DESC
                LIMIT 1
                """,
                (rs, rowNum) -> {
                    ParkingSpotStatus previous = statusOrNull(rs.getString("previous_status"));
                    Timestamp failedAt = rs.getTimestamp("created_at");
                    return previous == null
                            ? null
                            : new ReviewFailure(previous, rs.getString("reason"), failedAt.toInstant());
                },
                spotId).stream().filter(failure -> failure != null).findFirst();
    }

    @Override
    public boolean isInOutbox(UUID eventId) {
        return outbox.existsByEventId(eventId);
    }

    @Override
    public long countReviewFailedSpotsOfErasedOwners() {
        Long count = jdbc.queryForObject(
                "SELECT COUNT(*) FROM parking_spots WHERE status = 'REVIEW_FAILED' AND owner_user_id = ?",
                Long.class, AccountErasureHandler.ERASED_USER_SENTINEL);
        return count == null ? 0L : count;
    }

    @Override
    public List<UUID> findErasedOwnerSpotsAfter(UUID afterId, int limit) {
        if (afterId == null) {
            return jdbc.query(
                    "SELECT id FROM parking_spots WHERE owner_user_id = ? AND status IN (" + CLOSED_STATUSES + ") "
                            + "ORDER BY id LIMIT ?",
                    (rs, rowNum) -> rs.getObject("id", UUID.class),
                    AccountErasureHandler.ERASED_USER_SENTINEL, limit);
        }
        return jdbc.query(
                "SELECT id FROM parking_spots WHERE owner_user_id = ? AND status IN (" + CLOSED_STATUSES + ") "
                        + "AND id > ? ORDER BY id LIMIT ?",
                (rs, rowNum) -> rs.getObject("id", UUID.class),
                AccountErasureHandler.ERASED_USER_SENTINEL, afterId, limit);
    }

    @Override
    public boolean lockIfStillErasedOwnerSpot(UUID spotId) {
        return !jdbc.query(
                "SELECT id FROM parking_spots WHERE id = ? AND owner_user_id = ? AND status IN (" + CLOSED_STATUSES
                        + ") FOR UPDATE",
                (rs, rowNum) -> rs.getObject("id", UUID.class),
                spotId, AccountErasureHandler.ERASED_USER_SENTINEL).isEmpty();
    }

    /**
     * The erasure's {@code OWNER_ERASED} row first (it is written one microsecond after the spot's
     * last change, so it is also the latest), otherwise the latest row into the spot's current status.
     */
    @Override
    public Optional<SpotEnd> findErasedOwnerSpotEnd(UUID spotId) {
        return jdbc.query(
                """
                SELECT h.previous_status, h.created_at FROM parking_spot_status_history h
                JOIN parking_spots s ON s.id = h.spot_id
                WHERE h.spot_id = ? AND h.new_status = s.status AND h.previous_status IS NOT NULL
                ORDER BY CASE WHEN h.reason = ? THEN 0 ELSE 1 END, h.created_at DESC, h.id DESC
                LIMIT 1
                """,
                (rs, rowNum) -> {
                    ParkingSpotStatus previous = statusOrNull(rs.getString("previous_status"));
                    return previous == null
                            ? null
                            : new SpotEnd(previous, rs.getTimestamp("created_at").toInstant());
                },
                spotId, AccountErasureHandler.REASON_OWNER_ERASED).stream().filter(end -> end != null).findFirst();
    }

    /** A row without a known previous status cannot fill the event's required field. */
    private static ParkingSpotStatus statusOrNull(String value) {
        if (value == null) {
            return null;
        }
        return Arrays.stream(ParkingSpotStatus.values())
                .filter(status -> status.name().equals(value))
                .findFirst()
                .orElse(null);
    }
}
