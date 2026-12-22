package com.parkio.media.infrastructure.persistence;

import com.parkio.media.application.port.MediaAttachments;
import java.sql.Timestamp;
import java.time.Clock;
import java.time.Instant;
import java.util.UUID;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.stereotype.Component;
import org.springframework.transaction.PlatformTransactionManager;
import org.springframework.transaction.support.TransactionTemplate;

/**
 * {@link MediaAttachments} on {@code media_files} and the inbox. Each event is one short transaction:
 * the inbox row (its eventId) and the change commit together, so a redelivery changes nothing. The
 * columns are written only here and by the clean-up, never by an entity save.
 */
@Component
public class MediaAttachmentAdapter implements MediaAttachments {

    static final String ATTACH_TYPE = "ParkingSpotCreated";
    static final String RELEASE_TYPE = "ParkingSpotReviewFailed";
    static final String SPOT_DELETED_TYPE = "ParkingSpotDeleted";

    // An attach older than the row's last attach or release is a late event of an earlier spot.
    private static final String ATTACH = """
            UPDATE media_files SET attached_spot_id = ?, attached_at = ?, spot_deleted_at = NULL
            WHERE id = ?
              AND (attached_at IS NULL OR attached_at <= ?)
              AND (released_at IS NULL OR released_at <= ?)
            """;
    private static final String RELEASE = """
            UPDATE media_files SET attached_spot_id = NULL, released_at = ?
            WHERE id = ? AND attached_spot_id = ?
            """;
    // A photo stored before attachments were recorded, or freed by a failed review, has no spot here. A deleted
    // photo the spot held is one the clean-up withdrew and then kept for it (the owner had stored the file again,
    // and owners cannot delete an attached photo): it counts as withdrawn again, from now on.
    private static final String SPOT_DELETED = """
            UPDATE media_files
            SET unattached_expired_at = CASE WHEN status = 'DELETED' AND attached_spot_id IS NOT NULL
                                             THEN COALESCE(unattached_expired_at, ?) ELSE unattached_expired_at END,
                attached_spot_id = NULL, released_at = ?, spot_deleted_at = ?
            WHERE id = ? AND (attached_spot_id = ? OR attached_spot_id IS NULL)
            """;

    private final JdbcTemplate jdbc;
    private final TransactionTemplate tx;
    private final Clock clock;

    public MediaAttachmentAdapter(JdbcTemplate jdbc, PlatformTransactionManager transactionManager, Clock clock) {
        this.jdbc = jdbc;
        this.tx = new TransactionTemplate(transactionManager);
        this.clock = clock;
    }

    @Override
    public boolean attach(UUID eventId, UUID mediaId, UUID spotId, Instant spotCreatedAt) {
        Timestamp at = Timestamp.from(spotCreatedAt);
        return Boolean.TRUE.equals(tx.execute(status -> {
            if (!firstDelivery(eventId, ATTACH_TYPE)) {
                return false;
            }
            jdbc.update(ATTACH, spotId, at, mediaId, at, at);
            return true;
        }));
    }

    @Override
    public boolean release(UUID eventId, UUID mediaId, UUID spotId, Instant releasedAt) {
        return Boolean.TRUE.equals(tx.execute(status -> {
            if (!firstDelivery(eventId, RELEASE_TYPE)) {
                return false;
            }
            jdbc.update(RELEASE, Timestamp.from(releasedAt), mediaId, spotId);
            return true;
        }));
    }

    @Override
    public boolean spotDeleted(UUID eventId, UUID mediaId, UUID spotId, Instant deletedAt) {
        Timestamp at = Timestamp.from(deletedAt);
        return Boolean.TRUE.equals(tx.execute(status -> {
            if (!firstDelivery(eventId, SPOT_DELETED_TYPE)) {
                return false;
            }
            jdbc.update(SPOT_DELETED, Timestamp.from(clock.instant()), at, at, mediaId, spotId);
            return true;
        }));
    }

    private boolean firstDelivery(UUID eventId, String eventType) {
        return jdbc.update("""
                INSERT INTO inbox_events (id, event_type, processed_at) VALUES (?, ?, ?)
                ON CONFLICT (id) DO NOTHING
                """, eventId, eventType, Timestamp.from(clock.instant())) == 1;
    }
}
