package com.parkio.moderation.infrastructure.persistence;

import com.parkio.moderation.application.AppealSettings;
import com.parkio.moderation.application.port.SpotHolds;
import java.sql.Timestamp;
import java.time.Clock;
import java.util.HashSet;
import java.util.List;
import java.util.Set;
import java.util.UUID;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.stereotype.Component;

/**
 * {@link SpotHolds} on the cases. The same three reasons keep a spot's owner note
 * ({@code SpotNotesRetentionJob}). A closed case holds its spot for the appeal window whatever was decided:
 * which decisions can be appealed is a rule that can change, and a few more weeks cost nothing.
 */
@Component
public class SpotHoldsAdapter implements SpotHolds {

    /** Spot ids, their photo ids, the start of the appeal window. An EXPIRED case has no resolution time. */
    private static final String HELD_SPOTS = """
            WITH asked AS (SELECT spot_id, media_id FROM unnest(?::uuid[], ?::uuid[]) AS a (spot_id, media_id)),
                 targets AS (
                     SELECT spot_id, 'PARKING_SPOT' AS target_type, spot_id AS target_id FROM asked
                     UNION ALL
                     SELECT spot_id, 'MEDIA', media_id FROM asked WHERE media_id IS NOT NULL
                     UNION ALL
                     SELECT a.spot_id, 'MEDIA', l.media_id FROM asked a
                     JOIN media_spot_links l ON l.parking_spot_id = a.spot_id)
            SELECT DISTINCT t.spot_id FROM targets t
            JOIN moderation_cases c ON c.target_type = t.target_type AND c.target_id = t.target_id
            WHERE c.status IN ('OPEN', 'IN_REVIEW') OR COALESCE(c.resolved_at, c.updated_at) >= ?
               OR EXISTS (SELECT 1 FROM appeals p WHERE p.case_id = c.id AND p.status = 'OPEN')
            """;

    private final JdbcTemplate jdbc;
    private final AppealSettings appealSettings;
    private final Clock clock;

    public SpotHoldsAdapter(JdbcTemplate jdbc, AppealSettings appealSettings, Clock clock) {
        this.jdbc = jdbc;
        this.appealSettings = appealSettings;
        this.clock = clock;
    }

    @Override
    public Set<UUID> heldSpots(List<AskedSpot> spots) {
        if (spots.isEmpty()) {
            return Set.of();
        }
        Timestamp windowStart = Timestamp.from(clock.instant().minus(appealSettings.window()));
        UUID[] spotIds = spots.stream().map(AskedSpot::spotId).toArray(UUID[]::new);
        UUID[] mediaIds = spots.stream().map(AskedSpot::mediaId).toArray(UUID[]::new);
        return new HashSet<>(jdbc.query(connection -> {
            var statement = connection.prepareStatement(HELD_SPOTS);
            statement.setArray(1, connection.createArrayOf("uuid", spotIds));
            statement.setArray(2, connection.createArrayOf("uuid", mediaIds));
            statement.setTimestamp(3, windowStart);
            return statement;
        }, (row, index) -> row.getObject(1, UUID.class)));
    }
}
