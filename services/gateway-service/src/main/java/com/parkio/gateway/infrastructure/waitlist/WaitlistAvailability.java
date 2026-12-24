package com.parkio.gateway.infrastructure.waitlist;

import com.parkio.gateway.application.waitlist.WaitlistKeyRetirementGuard;
import io.micrometer.core.instrument.Gauge;
import io.micrometer.core.instrument.MeterRegistry;
import java.time.Clock;
import java.time.Duration;
import java.time.Instant;
import java.util.HashMap;
import java.util.Map;
import javax.sql.DataSource;
import org.flywaydb.core.Flyway;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.beans.factory.ObjectProvider;
import org.springframework.beans.factory.SmartInitializingSingleton;
import org.springframework.boot.flyway.autoconfigure.FlywayMigrationStrategy;
import org.springframework.core.NestedExceptionUtils;
import org.springframework.dao.DataAccessException;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.scheduling.annotation.EnableScheduling;
import org.springframework.scheduling.annotation.Scheduled;
import org.springframework.stereotype.Component;

/**
 * Whether the waitlist can be served. Only the waitlist uses the gateway's database, so a gateway that starts while
 * that database is away, refuses the password or cannot be migrated serves its routes all the same. The waitlist
 * answers 503 ({@link WaitlistAvailabilityWebFilter}) until one of the tries that follow succeeds. A database that
 * can be read but holds digests of another key still refuses the start ({@link WaitlistKeyRetirementGuard}); one that
 * comes later and holds such digests keeps the waitlist closed.
 *
 * <p>When the database is lost after that, the gauge and the log say so within about a minute. Requests still try it,
 * so the first one after its return is served.
 */
@Component
@EnableScheduling
public class WaitlistAvailability implements FlywayMigrationStrategy, SmartInitializingSingleton {

    private static final Logger log = LoggerFactory.getLogger(WaitlistAvailability.class);
    /** The first line about a reason that lasts is gone once the container's log has rolled over. */
    private static final Duration LOGGED_AGAIN_AFTER = Duration.ofHours(3);

    /** Looked up when it is needed: the guard uses the database, and such beans come after the migration. */
    private final ObjectProvider<WaitlistKeyRetirementGuard> keyGuard;
    private final JdbcTemplate database;
    private final Clock clock;
    private volatile boolean available;
    /** Available, and the database answered the last question. The gauge shows this and asks nothing itself. */
    private volatile boolean served;
    private Flyway unfinishedMigration;
    private final Map<String, Instant> loggedReasons = new HashMap<>();

    public WaitlistAvailability(ObjectProvider<WaitlistKeyRetirementGuard> keyGuard, DataSource database, Clock clock,
            MeterRegistry meterRegistry) {
        this.keyGuard = keyGuard;
        this.database = new JdbcTemplate(database);
        this.clock = clock;
        Gauge.builder("parkio.waitlist.available", this, waitlist -> waitlist.served ? 1 : 0)
                .description("1 while the waitlist is served, 0 while it waits for its database")
                .register(meterRegistry);
    }

    /** Whether requests may use the database: it is migrated and the keys fit. It may be lost again since. */
    public boolean isAvailable() {
        return available;
    }

    /** Spring Boot calls this once at the start, before it creates the beans that use the database. */
    @Override
    public void migrate(Flyway flyway) {
        try {
            flyway.migrate();
        } catch (RuntimeException ex) {
            unfinishedMigration = flyway;
            logUnavailable(ex);
        }
    }

    /** The last step of the start before the server accepts requests. */
    @Override
    public void afterSingletonsInstantiated() {
        if (unfinishedMigration != null) {
            return;
        }
        try {
            openIfTheKeysFit();
            served = true;
        } catch (DataAccessException ex) {
            logUnavailable(ex);
        }
    }

    /** One question after the other, however often the gauge is read: they cannot pile up at a silent database. */
    @Scheduled(fixedDelayString = "PT30S", initialDelayString = "PT30S")
    public synchronized void tryAgain() {
        try {
            if (available) {
                database.execute("SELECT 1");
            } else {
                if (unfinishedMigration != null) {
                    unfinishedMigration.migrate();
                    unfinishedMigration = null;
                }
                openIfTheKeysFit();
            }
        } catch (RuntimeException ex) {
            served = false;
            logUnavailable(ex);
            return;
        }
        if (!served) {
            served = true;
            loggedReasons.clear();
            log.info("The waitlist is available now");
        }
    }

    private void openIfTheKeysFit() {
        keyGuard.getObject().assertEmailKeyRetirementSafe();
        available = true;
    }

    /**
     * Not at every try: each reason once, and again after some hours. The pool puts milliseconds and connections into
     * its reason, so numbers do not make a new one.
     */
    private void logUnavailable(RuntimeException ex) {
        String reason = NestedExceptionUtils.getMostSpecificCause(ex).toString().replaceAll("\\d+", "");
        Instant now = clock.instant();
        Instant logged = loggedReasons.get(reason);
        if (logged == null || !now.isBefore(logged.plus(LOGGED_AGAIN_AFTER))) {
            loggedReasons.put(reason, now);
            log.error("The waitlist is not available and answers 503, the routes are served without it", ex);
        }
    }
}
