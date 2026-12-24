package com.parkio.media.infrastructure.persistence;

import com.parkio.media.application.port.UnattachedMediaStore;
import java.sql.ResultSet;
import java.sql.SQLException;
import java.sql.Timestamp;
import java.time.Instant;
import java.util.List;
import java.util.UUID;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.stereotype.Component;

/** {@link UnattachedMediaStore} on {@code media_files} (V22 and V23 columns and partial indexes). */
@Component
public class UnattachedMediaStoreAdapter implements UnattachedMediaStore {

    private static final String CANDIDATE_FILTER = """
            status = 'READY' AND attached_spot_id IS NULL AND created_at < ?
              AND (released_at IS NULL OR released_at < ?)
            """;
    private static final String CANDIDATES_FIRST = "SELECT id, owner_user_id, created_at FROM media_files WHERE "
            + CANDIDATE_FILTER + " ORDER BY created_at, id LIMIT ?";
    private static final String CANDIDATES_AFTER = "SELECT id, owner_user_id, created_at FROM media_files WHERE "
            + CANDIDATE_FILTER + " AND (created_at > ? OR (created_at = ? AND id > ?)) ORDER BY created_at, id LIMIT ?";
    // The version moves on, so a save made from an older copy of the row fails instead of reviving it.
    private static final String WITHDRAW = """
            UPDATE media_files
            SET status = 'DELETED', deleted_at = ?, updated_at = ?, unattached_expired_at = ?, version = version + 1
            WHERE id = ? AND
            """ + CANDIDATE_FILTER;
    private static final String OF_DELETED_SPOT_FILTER =
            "status = 'READY' AND attached_spot_id IS NULL AND spot_deleted_at IS NOT NULL";
    private static final String OF_DELETED_SPOTS = "SELECT id, owner_user_id, spot_deleted_at FROM media_files WHERE "
            + OF_DELETED_SPOT_FILTER + " AND (spot_deleted_at, id) > (?, ?) ORDER BY spot_deleted_at, id LIMIT ?";
    private static final String WITHDRAW_OF_DELETED_SPOT = """
            UPDATE media_files
            SET status = 'DELETED', deleted_at = ?, updated_at = ?, unattached_expired_at = ?, version = version + 1
            WHERE id = ? AND
            """ + OF_DELETED_SPOT_FILTER;
    private static final String KEEP_AFTER_DELETED_SPOT =
            "UPDATE media_files SET spot_deleted_at = NULL WHERE id = ? AND status = 'READY'";
    private static final String WITHDRAWN_COLUMNS = "SELECT id, owner_user_id, object_key, small_object_key,"
            + " unattached_expired_at, unattached_removal_started_at FROM media_files ";
    private static final String WITHDRAWN_FIRST = WITHDRAWN_COLUMNS
            + "WHERE unattached_expired_at IS NOT NULL AND status = 'DELETED' AND unattached_expired_at < ?"
            + " AND (spot_deleted_at IS NOT NULL OR NOT ?) ORDER BY unattached_expired_at, id LIMIT ?";
    private static final String WITHDRAWN_AFTER = WITHDRAWN_COLUMNS
            + "WHERE unattached_expired_at IS NOT NULL AND status = 'DELETED' AND unattached_expired_at < ?"
            + " AND (spot_deleted_at IS NOT NULL OR NOT ?)"
            + " AND (unattached_expired_at > ? OR (unattached_expired_at = ? AND id > ?))"
            + " ORDER BY unattached_expired_at, id LIMIT ?";
    private static final String MARK_REMOVAL_STARTED = """
            UPDATE media_files SET unattached_removal_started_at = COALESCE(unattached_removal_started_at, ?)
            WHERE id = ? AND status = 'DELETED' AND unattached_expired_at IS NOT NULL
            """;
    private static final String RESTORE = """
            UPDATE media_files
            SET status = 'READY', deleted_at = NULL, updated_at = ?, unattached_expired_at = NULL,
                spot_deleted_at = NULL, version = version + 1
            WHERE id = ? AND status = 'DELETED' AND unattached_expired_at IS NOT NULL
              AND unattached_removal_started_at IS NULL
            """;
    private static final String KEEP_WITHDRAWN = "UPDATE media_files SET unattached_expired_at = NULL"
            + " WHERE id = ? AND unattached_expired_at IS NOT NULL AND unattached_removal_started_at IS NULL";
    private static final String WITHDRAWN_ROW = "SELECT 1 FROM media_files"
            + " WHERE id = ? AND status = 'DELETED' AND unattached_expired_at IS NOT NULL";
    private static final String DELETE_VALIDATIONS =
            "DELETE FROM media_validation_results WHERE media_id = ? AND EXISTS (" + WITHDRAWN_ROW + ")";
    // The row is all that ties the record to the photo, and the record holds the owner's id.
    private static final String FORGET_SMALL_COPY_WRITE = "DELETE FROM media_object_writes"
            + " WHERE (owner_user_id, object_key) IN (SELECT owner_user_id, small_object_key FROM media_files"
            + " WHERE id = ? AND status = 'DELETED' AND unattached_expired_at IS NOT NULL)";
    private static final String DELETE_ROW = "DELETE FROM media_files"
            + " WHERE id = ? AND status = 'DELETED' AND unattached_expired_at IS NOT NULL";

    private final JdbcTemplate jdbc;

    public UnattachedMediaStoreAdapter(JdbcTemplate jdbc) {
        this.jdbc = jdbc;
    }

    @Override
    public List<Candidate> candidates(Instant cutoff, Candidate after, int limit) {
        Timestamp at = Timestamp.from(cutoff);
        if (after == null) {
            return jdbc.query(CANDIDATES_FIRST, UnattachedMediaStoreAdapter::candidate, at, at, limit);
        }
        Timestamp created = Timestamp.from(after.createdAt());
        return jdbc.query(CANDIDATES_AFTER, UnattachedMediaStoreAdapter::candidate, at, at, created, created,
                after.mediaId(), limit);
    }

    @Override
    public boolean withdraw(UUID mediaId, Instant cutoff, Instant now) {
        Timestamp at = Timestamp.from(now);
        Timestamp cut = Timestamp.from(cutoff);
        return jdbc.update(WITHDRAW, at, at, at, mediaId, cut, cut) == 1;
    }

    @Override
    public List<OfDeletedSpot> ofDeletedSpots(OfDeletedSpot after, int limit) {
        Timestamp at = after == null ? new Timestamp(0) : Timestamp.from(after.spotDeletedAt());
        UUID id = after == null ? new UUID(0, 0) : after.mediaId();
        return jdbc.query(OF_DELETED_SPOTS, (rs, row) -> new OfDeletedSpot(rs.getObject("id", UUID.class),
                rs.getObject("owner_user_id", UUID.class), rs.getTimestamp("spot_deleted_at").toInstant()),
                at, id, limit);
    }

    @Override
    public boolean withdrawOfDeletedSpot(UUID mediaId, Instant now) {
        Timestamp at = Timestamp.from(now);
        return jdbc.update(WITHDRAW_OF_DELETED_SPOT, at, at, at, mediaId) == 1;
    }

    @Override
    public void keepAfterDeletedSpot(UUID mediaId) {
        jdbc.update(KEEP_AFTER_DELETED_SPOT, mediaId);
    }

    @Override
    public List<Withdrawn> withdrawn(Instant withdrawnBefore, boolean ofDeletedSpotsOnly, Withdrawn after,
                                     int limit) {
        Timestamp before = Timestamp.from(withdrawnBefore);
        if (after == null) {
            return jdbc.query(WITHDRAWN_FIRST, UnattachedMediaStoreAdapter::withdrawn, before, ofDeletedSpotsOnly,
                    limit);
        }
        Timestamp at = Timestamp.from(after.withdrawnAt());
        return jdbc.query(WITHDRAWN_AFTER, UnattachedMediaStoreAdapter::withdrawn, before, ofDeletedSpotsOnly, at,
                at, after.mediaId(), limit);
    }

    @Override
    public boolean markRemovalStarted(UUID mediaId, Instant now) {
        return jdbc.update(MARK_REMOVAL_STARTED, Timestamp.from(now), mediaId) == 1;
    }

    @Override
    public boolean restore(UUID mediaId, Instant now) {
        return jdbc.update(RESTORE, Timestamp.from(now), mediaId) == 1;
    }

    @Override
    public void keepWithdrawn(UUID mediaId) {
        jdbc.update(KEEP_WITHDRAWN, mediaId);
    }

    @Override
    public boolean removeRow(UUID mediaId) {
        jdbc.update(DELETE_VALIDATIONS, mediaId, mediaId);
        jdbc.update(FORGET_SMALL_COPY_WRITE, mediaId);
        return jdbc.update(DELETE_ROW, mediaId) == 1;
    }

    private static Candidate candidate(ResultSet rs, int row) throws SQLException {
        return new Candidate(rs.getObject("id", UUID.class), rs.getObject("owner_user_id", UUID.class),
                rs.getTimestamp("created_at").toInstant());
    }

    private static Withdrawn withdrawn(ResultSet rs, int row) throws SQLException {
        return new Withdrawn(rs.getObject("id", UUID.class), rs.getObject("owner_user_id", UUID.class),
                rs.getString("object_key"), rs.getString("small_object_key"),
                rs.getTimestamp("unattached_expired_at").toInstant(),
                rs.getTimestamp("unattached_removal_started_at") != null);
    }
}
