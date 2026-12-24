package com.parkio.gateway.infrastructure.waitlist;

import com.parkio.gateway.application.waitlist.WaitlistKeyRetirementGuard;
import io.micrometer.core.instrument.Gauge;
import io.micrometer.core.instrument.MeterRegistry;
import org.flywaydb.core.Flyway;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.beans.factory.ObjectProvider;
import org.springframework.beans.factory.SmartInitializingSingleton;
import org.springframework.boot.flyway.autoconfigure.FlywayMigrationStrategy;
import org.springframework.core.NestedExceptionUtils;
import org.springframework.dao.DataAccessException;
import org.springframework.scheduling.annotation.EnableScheduling;
import org.springframework.scheduling.annotation.Scheduled;
import org.springframework.stereotype.Component;

/**
 * Whether the waitlist can be served. Only the waitlist uses the gateway's database, so a gateway that starts while
 * that database is away, refuses the password or cannot be migrated serves its routes all the same. The waitlist
 * answers 503 ({@link WaitlistAvailabilityWebFilter}) until one of the tries that follow succeeds. A database that
 * can be read but holds digests of another key still refuses the start ({@link WaitlistKeyRetirementGuard}); one that
 * comes later and holds such digests keeps the waitlist closed.
 */
@Component
@EnableScheduling
public class WaitlistAvailability implements FlywayMigrationStrategy, SmartInitializingSingleton {

    private static final Logger log = LoggerFactory.getLogger(WaitlistAvailability.class);

    /** Looked up when it is needed: the guard uses the database, and such beans come after the migration. */
    private final ObjectProvider<WaitlistKeyRetirementGuard> keyGuard;
    private volatile boolean available;
    private Flyway unfinishedMigration;
    private String loggedReason;

    public WaitlistAvailability(ObjectProvider<WaitlistKeyRetirementGuard> keyGuard, MeterRegistry meterRegistry) {
        this.keyGuard = keyGuard;
        Gauge.builder("parkio.waitlist.available", this, waitlist -> waitlist.available ? 1 : 0)
                .description("1 while the waitlist is served, 0 while it waits for its database")
                .register(meterRegistry);
    }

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
        } catch (DataAccessException ex) {
            logUnavailable(ex);
        }
    }

    @Scheduled(fixedDelayString = "PT30S", initialDelayString = "PT30S")
    public synchronized void tryAgain() {
        if (available) {
            return;
        }
        try {
            if (unfinishedMigration != null) {
                unfinishedMigration.migrate();
                unfinishedMigration = null;
            }
            openIfTheKeysFit();
            log.info("The waitlist is available now");
        } catch (RuntimeException ex) {
            logUnavailable(ex);
        }
    }

    private void openIfTheKeysFit() {
        keyGuard.getObject().assertEmailKeyRetirementSafe();
        available = true;
    }

    /** Once for each reason, not at every try. */
    private void logUnavailable(RuntimeException ex) {
        String reason = NestedExceptionUtils.getMostSpecificCause(ex).toString();
        if (!reason.equals(loggedReason)) {
            loggedReason = reason;
            log.error("The waitlist is not available and answers 503, the routes are served without it", ex);
        }
    }
}
