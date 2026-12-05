package com.parkio.moderation.application;

import com.parkio.moderation.application.port.SpotModerationLock;
import java.time.Instant;
import java.util.ArrayList;
import java.util.Comparator;
import java.util.List;
import java.util.UUID;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.stereotype.Component;

/** Red skeleton (#841): the erasure's closing code moved here unchanged; the rest does nothing yet. */
@Component
public class SpotOwners {

    public static final String REASON_OWNER_ERASED = "OWNER_ERASED";

    static final Comparator<UUID> SPOT_LOCK_ORDER = Comparator
            .comparing(UUID::getMostSignificantBits, Long::compareUnsigned)
            .thenComparing(UUID::getLeastSignificantBits, Long::compareUnsigned);

    private static final String SPOTS_WITH_AN_OPEN_CASE_OF = """
            SELECT target_id, min(opened_at) AS opened_at FROM moderation_cases
            WHERE target_type = 'PARKING_SPOT' AND owner_user_id = ? AND status IN ('OPEN', 'IN_REVIEW')
            GROUP BY target_id
            """;

    private static final String RECORD_SPOT_ENDED = """
            INSERT INTO spot_review_failures (parking_spot_id, reason, failed_at, recorded_at)
            SELECT target_id, ?, max(GREATEST(opened_at, updated_at)), max(GREATEST(opened_at, updated_at))
            FROM moderation_cases
            WHERE target_type = 'PARKING_SPOT' AND target_id = ? AND owner_user_id = ?
              AND status IN ('OPEN', 'IN_REVIEW')
            GROUP BY target_id
            ON CONFLICT (parking_spot_id) DO NOTHING
            """;

    private static final String EXPIRE_OPEN_SPOT_CASES = """
            UPDATE moderation_cases
            SET status = 'EXPIRED',
                expiry_reason = (SELECT f.reason FROM spot_review_failures f WHERE f.parking_spot_id = ?),
                resolved_at = GREATEST(opened_at, updated_at),
                updated_at = GREATEST(opened_at, updated_at),
                version = version + 1
            WHERE target_type = 'PARKING_SPOT' AND target_id = ? AND status IN ('OPEN', 'IN_REVIEW')
              AND EXISTS (SELECT 1 FROM spot_review_failures f WHERE f.parking_spot_id = moderation_cases.target_id)
            """;

    private static final String EXPIRE_OPEN_PHOTO_CASES = """
            UPDATE moderation_cases
            SET status = 'EXPIRED',
                expiry_reason = (SELECT f.reason FROM spot_review_failures f WHERE f.parking_spot_id = ?),
                resolved_at = GREATEST(opened_at, updated_at),
                updated_at = GREATEST(opened_at, updated_at),
                version = version + 1
            WHERE target_type = 'MEDIA' AND status IN ('OPEN', 'IN_REVIEW')
              AND target_id IN (SELECT l.media_id FROM media_spot_links l
                                JOIN spot_review_failures f ON f.parking_spot_id = l.parking_spot_id
                                WHERE l.parking_spot_id = ?)
            """;

    private final JdbcTemplate jdbc;
    private final SpotModerationLock spotLock;

    public SpotOwners(JdbcTemplate jdbc, SpotModerationLock spotLock) {
        this.jdbc = jdbc;
        this.spotLock = spotLock;
    }

    record SpotToClose(UUID spotId, Instant knownAt) {
    }

    public record Closed(int spots, int spotCases, int photoCases) {
    }

    public void recordOwner(UUID parkingSpotId, UUID ownerUserId, Instant createdAt) {
    }

    public Closed closeSpotOfErasedOwner(UUID parkingSpotId, Instant createdAt) {
        return new Closed(0, 0, 0);
    }

    public Closed closeSpotsOfErasedOwner(UUID erasedOwner) {
        List<SpotToClose> spots = new ArrayList<>(jdbc.query(SPOTS_WITH_AN_OPEN_CASE_OF,
                (rs, rowNum) -> new SpotToClose(rs.getObject("target_id", UUID.class),
                        rs.getTimestamp("opened_at").toInstant()),
                erasedOwner));
        if (spots.isEmpty()) {
            return new Closed(0, 0, 0);
        }
        spots.sort(Comparator.comparing(SpotToClose::spotId, SPOT_LOCK_ORDER));
        int spotCases = 0;
        int photoCases = 0;
        for (SpotToClose spot : spots) {
            spotLock.lock(spot.spotId(), spot.knownAt());
            jdbc.update(RECORD_SPOT_ENDED, REASON_OWNER_ERASED, spot.spotId(), erasedOwner);
            spotCases += jdbc.update(EXPIRE_OPEN_SPOT_CASES, spot.spotId(), spot.spotId());
            photoCases += jdbc.update(EXPIRE_OPEN_PHOTO_CASES, spot.spotId(), spot.spotId());
        }
        return new Closed(spots.size(), spotCases, photoCases);
    }
}
