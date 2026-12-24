package com.parkio.parking.infrastructure.metrics;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.mockito.Mockito.mock;

import com.parkio.parking.domain.ModerationPolicy;
import com.parkio.parking.domain.ParkingSpotStatus;
import com.parkio.parking.infrastructure.persistence.jpa.ParkingSpotJpaRepository;
import io.micrometer.core.instrument.simple.SimpleMeterRegistry;
import java.sql.Timestamp;
import java.time.Clock;
import java.time.Duration;
import java.time.Instant;
import java.time.ZoneId;
import java.time.ZoneOffset;
import java.util.ArrayList;
import java.util.List;
import java.util.UUID;
import javax.sql.DataSource;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.dao.DataAccessException;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.jdbc.core.RowCallbackHandler;
import org.springframework.jdbc.datasource.DriverManagerDataSource;

/**
 * Every spot status gauge reads one cached {@code GROUP BY}: a scrape of all of them runs one statement
 * over {@code parking_spots} for the statuses, one for the never-published invariant and one for the spots
 * that ended but are still open, at most once a minute, instead of one count per gauge per scrape.
 */
class ParkingSpotStatusCountsTest {

    private static final Instant NOW = Instant.parse("2026-12-11T12:00:00Z");
    private static final ModerationPolicy POLICY = new ModerationPolicy(
            Duration.ofMinutes(10), Duration.ofMinutes(2), Duration.ofMinutes(1), 3,
            Duration.ofMinutes(15), Duration.ofMinutes(30));
    private static final List<String> STATUS_GAUGES = List.of(
            "parkio.parking.active.count",
            "parkio.parking.verified.count",
            "parkio.parking.suspicious.count",
            "parkio.parking.expired.count",
            "parkio.parking.expiry.overdue.count",
            "parkio.parking.moderation.pending.count",
            "parkio.parking.moderation.pending_review.count",
            "parkio.parking.moderation.review_failed.count",
            "parkio.parking.expired_before_approved.total");

    private CountingJdbcTemplate jdbc;
    private MutableClock clock;
    private SimpleMeterRegistry registry;
    /** Held strongly: Micrometer gauges keep only a weak reference to their state object. */
    private final List<Object> held = new ArrayList<>();

    @BeforeEach
    void setUp() {
        DataSource dataSource = new DriverManagerDataSource(
                "jdbc:h2:mem:spot-status-counts;MODE=PostgreSQL;DB_CLOSE_DELAY=-1", "sa", "");
        jdbc = new CountingJdbcTemplate(dataSource);
        jdbc.execute("DROP TABLE IF EXISTS parking_spots");
        jdbc.execute("""
                CREATE TABLE parking_spots (
                    id UUID PRIMARY KEY,
                    status VARCHAR(32) NOT NULL,
                    activated_at TIMESTAMP WITH TIME ZONE,
                    end_reason VARCHAR(32),
                    expires_at TIMESTAMP WITH TIME ZONE
                )
                """);
        clock = new MutableClock(NOW);
        registry = new SimpleMeterRegistry();
        ParkingSpotStatusCounts counts = new ParkingSpotStatusCounts(jdbc, clock);
        held.add(new ParkingSpotMetrics(counts, registry));
        held.add(new ModerationLifecycleMetrics(
                registry, mock(ParkingSpotJpaRepository.class), counts, clock, POLICY));
    }

    @Test
    void aScrapeOfEveryStatusGaugeReadsTheTableThreeTimesAndGivesEachStatusItsCount() {
        insert(ParkingSpotStatus.ACTIVE, 3, true);
        insert(ParkingSpotStatus.VERIFIED, 2, true);
        insert(ParkingSpotStatus.SUSPICIOUS, 1, true);
        insert(ParkingSpotStatus.EXPIRED, 4, true);
        insert(ParkingSpotStatus.PENDING_VALIDATION, 5, false);
        insert(ParkingSpotStatus.PENDING_REVIEW, 6, false);
        insert(ParkingSpotStatus.REVIEW_FAILED, 7, false);
        jdbc.statements.clear();

        assertThat(gauge("parkio.parking.active.count")).isEqualTo(3.0);
        assertThat(gauge("parkio.parking.verified.count")).isEqualTo(2.0);
        assertThat(gauge("parkio.parking.suspicious.count")).isEqualTo(1.0);
        assertThat(gauge("parkio.parking.expired.count")).isEqualTo(4.0);
        assertThat(gauge("parkio.parking.moderation.pending.count")).isEqualTo(11.0);
        assertThat(gauge("parkio.parking.moderation.pending_review.count")).isEqualTo(6.0);
        assertThat(gauge("parkio.parking.moderation.review_failed.count")).isEqualTo(7.0);
        assertThat(gauge("parkio.parking.expired_before_approved.total")).isZero();
        assertThat(gauge("parkio.parking.expiry.overdue.count")).isZero();

        assertThat(jdbc.statements).containsExactlyInAnyOrder(
                ParkingSpotStatusCounts.COUNT_BY_STATUS_SQL, ParkingSpotStatusCounts.EXPIRED_NEVER_ACTIVATED_SQL,
                ParkingSpotStatusCounts.EXPIRY_OVERDUE_SQL);
    }

    /** The expiry job runs every minute: a spot that ended five minutes ago and is still open was missed. */
    @Test
    void anOpenSpotIsOverdueOnceItEndedMoreThanFiveMinutesAgo() {
        for (ParkingSpotStatus status : ParkingSpotStatus.values()) {
            insertEnding(status, NOW.minus(Duration.ofMinutes(5)).minusSeconds(1));
        }
        insertEnding(ParkingSpotStatus.ACTIVE, NOW.minus(Duration.ofMinutes(5)));
        insertEnding(ParkingSpotStatus.ACTIVE, NOW.plusSeconds(60));

        assertThat(gauge("parkio.parking.expiry.overdue.count"))
                .as("one ACTIVE, one VERIFIED and one SUSPICIOUS spot").isEqualTo(3.0);
    }

    @Test
    void theCountsAreReadAgainOnlyAfterAMinute() {
        insert(ParkingSpotStatus.ACTIVE, 1, true);
        scrape();
        insert(ParkingSpotStatus.ACTIVE, 2, true);
        insert(ParkingSpotStatus.EXPIRED, 1, false);
        jdbc.statements.clear();

        clock.advance(Duration.ofSeconds(15));
        scrape();
        clock.advance(Duration.ofSeconds(44));
        scrape();
        assertThat(jdbc.statements).isEmpty();
        assertThat(gauge("parkio.parking.active.count")).isEqualTo(1.0);
        assertThat(gauge("parkio.parking.expired_before_approved.total")).isZero();

        clock.advance(Duration.ofSeconds(1));
        scrape();
        assertThat(jdbc.statements).hasSize(3);
        assertThat(gauge("parkio.parking.active.count")).isEqualTo(3.0);
        assertThat(gauge("parkio.parking.expired_before_approved.total")).isEqualTo(1.0);
    }

    /** A spot its owner withdrew during the review expired as well, but no review used up its lifetime. */
    @Test
    void aSpotWithdrawnDuringItsReviewIsNoSpotThatExpiredBeforeItWasPublished() {
        insert(ParkingSpotStatus.EXPIRED, 2, false);
        jdbc.update("UPDATE parking_spots SET end_reason = 'WITHDRAWN_BY_OWNER'");
        insert(ParkingSpotStatus.EXPIRED, 1, false);

        assertThat(gauge("parkio.parking.expired.count")).isEqualTo(3.0);
        assertThat(gauge("parkio.parking.expired_before_approved.total")).isEqualTo(1.0);
    }

    @Test
    void aFailedReadIsNotCached() {
        insert(ParkingSpotStatus.ACTIVE, 2, true);
        ParkingSpotStatusCounts counts = new ParkingSpotStatusCounts(jdbc, clock);
        jdbc.failNext = true;

        assertThatThrownBy(() -> counts.count(ParkingSpotStatus.ACTIVE)).isInstanceOf(DataAccessException.class);
        assertThat(counts.count(ParkingSpotStatus.ACTIVE)).isEqualTo(2L);
    }

    @Test
    void aStatusThisBuildDoesNotKnowIsLeftOut() {
        insert(ParkingSpotStatus.ACTIVE, 1, true);
        jdbc.update("INSERT INTO parking_spots (id, status) VALUES (?, 'SOME_FUTURE_STATUS')", UUID.randomUUID());

        assertThat(new ParkingSpotStatusCounts(jdbc, clock).count(ParkingSpotStatus.ACTIVE)).isEqualTo(1L);
        assertThat(new ParkingSpotStatusCounts(jdbc, clock).count(ParkingSpotStatus.FILLED)).isZero();
    }

    private void scrape() {
        STATUS_GAUGES.forEach(this::gauge);
    }

    private double gauge(String name) {
        return registry.get(name).gauge().value();
    }

    private void insert(ParkingSpotStatus status, int count, boolean activated) {
        for (int i = 0; i < count; i++) {
            jdbc.update("INSERT INTO parking_spots (id, status, activated_at) VALUES (?, ?, ?)",
                    UUID.randomUUID(), status.name(), activated ? Timestamp.from(NOW.minusSeconds(3600)) : null);
        }
    }

    private void insertEnding(ParkingSpotStatus status, Instant expiresAt) {
        jdbc.update("INSERT INTO parking_spots (id, status, expires_at) VALUES (?, ?, ?)",
                UUID.randomUUID(), status.name(), Timestamp.from(expiresAt));
    }

    /** Records each read statement; can fail the next one. */
    private static final class CountingJdbcTemplate extends JdbcTemplate {
        private final List<String> statements = new ArrayList<>();
        private boolean failNext;

        CountingJdbcTemplate(DataSource dataSource) {
            super(dataSource);
        }

        @Override
        public void query(String sql, RowCallbackHandler handler) throws DataAccessException {
            record(sql);
            super.query(sql, handler);
        }

        @Override
        public <T> T queryForObject(String sql, Class<T> requiredType) throws DataAccessException {
            record(sql);
            return super.queryForObject(sql, requiredType);
        }

        @Override
        public <T> T queryForObject(String sql, Class<T> requiredType, Object... args) throws DataAccessException {
            record(sql);
            return super.queryForObject(sql, requiredType, args);
        }

        private void record(String sql) {
            statements.add(sql);
            if (failNext) {
                failNext = false;
                throw new org.springframework.dao.QueryTimeoutException("injected read failure");
            }
        }
    }

    private static final class MutableClock extends Clock {
        private Instant now;

        MutableClock(Instant now) {
            this.now = now;
        }

        void advance(Duration duration) {
            now = now.plus(duration);
        }

        @Override
        public ZoneId getZone() {
            return ZoneOffset.UTC;
        }

        @Override
        public Clock withZone(ZoneId zone) {
            return this;
        }

        @Override
        public Instant instant() {
            return now;
        }
    }
}
