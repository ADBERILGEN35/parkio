package com.parkio.parking.infrastructure.metrics;

import com.parkio.parking.domain.ParkingSpotStatus;
import com.parkio.platform.metrics.CachedCount;
import java.sql.Timestamp;
import java.time.Clock;
import java.time.Duration;
import java.time.Instant;
import java.util.EnumMap;
import java.util.Map;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.stereotype.Component;

/**
 * The stored spots per status, for every status gauge of {@link ParkingSpotMetrics} and
 * {@link ModerationLifecycleMetrics}: one {@code GROUP BY} read at most once per {@link #CACHE_TTL},
 * however many gauges a scrape reads and however often it is scraped. Each gauge used to run its own
 * count, two of them over nearly every row of a table that is never purged, and each waited in turn
 * for a pooled connection. A failed read is not cached: the gauge reports it like any other gauge,
 * and the next read queries again.
 */
@Component
public class ParkingSpotStatusCounts {

    /** The counts are reused for this long: a status gauge lags the table by at most a minute. */
    static final Duration CACHE_TTL = Duration.ofSeconds(60);

    static final String COUNT_BY_STATUS_SQL = "SELECT status, count(*) FROM parking_spots GROUP BY status";

    /**
     * A spot its owner withdrew before it was published is no such case. Served by the partial index of V53,
     * which holds only those while the invariant holds.
     */
    static final String EXPIRED_NEVER_ACTIVATED_SQL =
            "SELECT count(*) FROM parking_spots WHERE status = 'EXPIRED' AND activated_at IS NULL"
                    + " AND end_reason IS DISTINCT FROM 'WITHDRAWN_BY_OWNER'";

    /** The spots the expiry job looks for, served by {@code idx_parking_spots_status_expires}. */
    static final String EXPIRY_OVERDUE_SQL = "SELECT count(*) FROM parking_spots "
            + "WHERE status IN ('ACTIVE', 'VERIFIED', 'SUSPICIOUS') AND expires_at < ?";

    /**
     * How far past its end an open spot must be before it counts as overdue: five ticks of the expiry job's
     * default 60 s delay, so a spot the job is about to expire never shows up.
     */
    static final Duration EXPIRY_OVERDUE_GRACE = Duration.ofMinutes(5);

    private final JdbcTemplate jdbc;
    private final Clock clock;

    private Instant countedAt;
    private Map<ParkingSpotStatus, Long> counts = Map.of();
    private Instant expiredNeverActivatedCountedAt;
    private long expiredNeverActivated;
    private final CachedCount expiryOverdue;

    public ParkingSpotStatusCounts(JdbcTemplate jdbc, Clock clock) {
        this.jdbc = jdbc;
        this.clock = clock;
        this.expiryOverdue = new CachedCount(clock, CACHE_TTL, this::readExpiryOverdue);
    }

    /** Stored spots in {@code status}; zero for a status no spot has. */
    public synchronized long count(ParkingSpotStatus status) {
        Instant now = clock.instant();
        if (expired(countedAt, now)) {
            Map<ParkingSpotStatus, Long> read = new EnumMap<>(ParkingSpotStatus.class);
            jdbc.query(COUNT_BY_STATUS_SQL, row -> {
                ParkingSpotStatus stored = parse(row.getString(1));
                if (stored != null) {
                    read.put(stored, row.getLong(2));
                }
            });
            counts = read;
            countedAt = now;
        }
        return counts.getOrDefault(status, 0L);
    }

    /** Stored spots that expired without ever being published: must stay zero. */
    public synchronized long expiredNeverActivated() {
        Instant now = clock.instant();
        if (expired(expiredNeverActivatedCountedAt, now)) {
            Long read = jdbc.queryForObject(EXPIRED_NEVER_ACTIVATED_SQL, Long.class);
            expiredNeverActivated = read == null ? 0L : read;
            expiredNeverActivatedCountedAt = now;
        }
        return expiredNeverActivated;
    }

    /**
     * Stored spots that ended more than {@link #EXPIRY_OVERDUE_GRACE} ago and are still open. Read from the
     * table, not from the expiry job, so it also rises when the job is off, stopped or skips a spot.
     */
    public double expiryOverdue() {
        return expiryOverdue.get();
    }

    private long readExpiryOverdue() {
        Long read = jdbc.queryForObject(
                EXPIRY_OVERDUE_SQL, Long.class, Timestamp.from(clock.instant().minus(EXPIRY_OVERDUE_GRACE)));
        return read == null ? 0L : read;
    }

    private static boolean expired(Instant countedAt, Instant now) {
        return countedAt == null || !now.isBefore(countedAt.plus(CACHE_TTL));
    }

    /** A status this build does not know (written by a newer image) is left out, not an error. */
    private static ParkingSpotStatus parse(String status) {
        try {
            return status == null ? null : ParkingSpotStatus.valueOf(status);
        } catch (IllegalArgumentException unknown) {
            return null;
        }
    }
}
