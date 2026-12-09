package com.parkio.analytics.infrastructure.persistence;

import com.parkio.analytics.application.port.SpotRejectionCountRepository;
import java.sql.Timestamp;
import java.time.Instant;
import java.util.UUID;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.stereotype.Component;

/** {@link SpotRejectionCountRepository} on {@code spot_rejection_counts} (PostgreSQL). */
@Component
public class SpotRejectionCountRepositoryAdapter implements SpotRejectionCountRepository {

    private final JdbcTemplate jdbc;

    public SpotRejectionCountRepositoryAdapter(JdbcTemplate jdbc) {
        this.jdbc = jdbc;
    }

    @Override
    public boolean claim(UUID parkingSpotId, Instant countedAt) {
        return jdbc.update("""
                INSERT INTO spot_rejection_counts (parking_spot_id, counted_at)
                VALUES (?, ?)
                ON CONFLICT (parking_spot_id) DO NOTHING
                """, parkingSpotId, Timestamp.from(countedAt)) > 0;
    }
}
