package com.parkio.moderation.infrastructure.persistence;

import com.parkio.moderation.application.port.SpotEndingRepository;
import java.time.Instant;
import java.time.OffsetDateTime;
import java.time.ZoneOffset;
import java.util.Collection;
import java.util.List;
import java.util.Map;
import java.util.UUID;
import java.util.function.Function;
import java.util.stream.Collectors;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.jdbc.core.namedparam.NamedParameterJdbcTemplate;
import org.springframework.stereotype.Component;

/** {@link SpotEndingRepository} on {@code spot_endings} (V22). */
@Component
public class SpotEndingRepositoryAdapter implements SpotEndingRepository {

    private static final String RECORD = """
            INSERT INTO spot_endings (parking_spot_id, reason, ended_at, recorded_at) VALUES (?, ?, ?, ?)
            ON CONFLICT (parking_spot_id) DO NOTHING
            """;

    private static final String FORGET_CLAIM =
            "DELETE FROM spot_endings WHERE parking_spot_id = ? AND reason = 'CLAIMED'";

    private static final String FIND = """
            SELECT parking_spot_id, reason, ended_at FROM spot_endings WHERE parking_spot_id IN (:ids)
            """;

    private final JdbcTemplate jdbc;
    private final NamedParameterJdbcTemplate named;

    public SpotEndingRepositoryAdapter(JdbcTemplate jdbc) {
        this.jdbc = jdbc;
        this.named = new NamedParameterJdbcTemplate(jdbc);
    }

    @Override
    public void record(UUID parkingSpotId, String reason, Instant endedAt, Instant recordedAt) {
        jdbc.update(RECORD, parkingSpotId, reason, at(endedAt), at(recordedAt));
    }

    @Override
    public void forgetClaim(UUID parkingSpotId) {
        jdbc.update(FORGET_CLAIM, parkingSpotId);
    }

    @Override
    public Map<UUID, SpotEnding> findBySpotIds(Collection<UUID> parkingSpotIds) {
        if (parkingSpotIds.isEmpty()) {
            return Map.of();
        }
        List<SpotEnding> found = named.query(FIND, Map.of("ids", parkingSpotIds),
                (rs, rowNum) -> new SpotEnding(rs.getObject("parking_spot_id", UUID.class), rs.getString("reason"),
                        rs.getTimestamp("ended_at").toInstant()));
        return found.stream().collect(Collectors.toMap(SpotEnding::parkingSpotId, Function.identity()));
    }

    private static OffsetDateTime at(Instant instant) {
        return OffsetDateTime.ofInstant(instant, ZoneOffset.UTC);
    }
}
