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

    /** On case {@code c}; one parameter, the start of the appeal window. An EXPIRED case has no resolution time. */
    private static final String HOLDS = """
            (c.status IN ('OPEN', 'IN_REVIEW') OR COALESCE(c.resolved_at, c.updated_at) >= ?
             OR EXISTS (SELECT 1 FROM appeals a WHERE a.case_id = c.id AND a.status = 'OPEN'))
            """;

    private static final String HELD_SPOTS = """
            SELECT c.target_id FROM moderation_cases c
            WHERE c.target_type = 'PARKING_SPOT' AND c.target_id = ANY (?) AND %1$s
            UNION
            SELECT l.parking_spot_id FROM media_spot_links l
            JOIN moderation_cases c ON c.target_type = 'MEDIA' AND c.target_id = l.media_id
            WHERE l.parking_spot_id = ANY (?) AND %1$s
            """.formatted(HOLDS);

    private final JdbcTemplate jdbc;
    private final AppealSettings appealSettings;
    private final Clock clock;

    public SpotHoldsAdapter(JdbcTemplate jdbc, AppealSettings appealSettings, Clock clock) {
        this.jdbc = jdbc;
        this.appealSettings = appealSettings;
        this.clock = clock;
    }

    @Override
    public Set<UUID> heldSpots(List<UUID> spotIds) {
        if (spotIds.isEmpty()) {
            return Set.of();
        }
        Timestamp windowStart = Timestamp.from(clock.instant().minus(appealSettings.window()));
        UUID[] ids = spotIds.toArray(UUID[]::new);
        return new HashSet<>(jdbc.query(connection -> {
            var statement = connection.prepareStatement(HELD_SPOTS);
            statement.setArray(1, connection.createArrayOf("uuid", ids));
            statement.setTimestamp(2, windowStart);
            statement.setArray(3, connection.createArrayOf("uuid", ids));
            statement.setTimestamp(4, windowStart);
            return statement;
        }, (row, index) -> row.getObject(1, UUID.class)));
    }
}
